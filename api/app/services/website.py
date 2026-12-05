"""
Website recipe extraction service.

Extracts recipes from recipe blog/website URLs using:
1. JSON-LD structured data (Schema.org Recipe) - preferred, very reliable
2. AI extraction from main content - fallback for sites without structured data
"""

import asyncio
import json
import re
import time
from contextlib import contextmanager
from contextvars import ContextVar
from dataclasses import dataclass
from typing import Any, Iterator, Optional
from urllib.parse import urljoin, urlparse

import httpx
import sentry_sdk
from bs4 import BeautifulSoup
from curl_cffi.const import CurlECode
from curl_cffi.requests.exceptions import RequestException as CurlRequestError
from curl_cffi.requests.exceptions import Timeout as CurlTimeout
from fastapi import HTTPException

from app.http_limits import MAX_HTML_BYTES, ResponseTooLarge, get_limited
from app.security import (
    PublicCurlSession,
    PublicHTTPTransport,
    _parse_public_url,
    assert_public_http_url,
)

try:
    import extruct
except ImportError:
    extruct = None

try:
    import trafilatura
except ImportError:
    trafilatura = None


@dataclass
class WebsiteExtractionResult:
    """Result of website recipe extraction."""
    success: bool
    recipe: Optional[dict] = None
    raw_text: Optional[str] = None
    thumbnail_url: Optional[str] = None
    extraction_method: str = "website"
    extraction_quality: str = "good"
    has_audio_transcript: bool = False  # Always False for websites (no audio)
    error: Optional[str] = None
    error_type: Optional[str] = None  # For Sentry categorization
    low_confidence: bool = False  # Website extractions are typically high confidence
    confidence_warning: Optional[str] = None

    @property
    def friendly_error(self) -> Optional[str]:
        """The user-facing failure message (``error`` already holds it)."""
        return self.error

    @property
    def error_code(self) -> Optional[str]:
        """Job error code; only timeouts are worth an automatic retry."""
        if self.success:
            return None
        return ERROR_CODES.get(self.error_type or "", "EXTRACTION_FAILED")


# User-friendly error messages
ERROR_MESSAGES = {
    "fetch_too_large": "This page is too large to import. Try a direct link to the recipe page.",
    "fetch_failed": "We couldn't reach this website. Try again later, or copy the recipe and use Paste text.",
    "fetch_403": "This website doesn't allow apps to read its recipes. Copy the ingredients and steps and use Paste text, or import a screenshot.",
    "fetch_404": "This page doesn't exist or has been moved.",
    "fetch_timeout": "The website took too long to respond. Please try again later.",
    "no_content": "We couldn't find a recipe on this page. Check that the link opens the recipe itself, or copy it and use Paste text.",
    "ai_failed": "We couldn't extract the recipe from this page. The format may be unusual - we've been notified.",
    "parse_error": "Something went wrong while processing this recipe. We've been notified.",
    "invalid_url": "This URL is not supported.",
}


# Job error codes the extraction worker understands. TIMEOUT is retryable;
# the rest are final so a blocked or missing page fails once, clearly.
ERROR_CODES = {
    "fetch_too_large": "WEBSITE_TOO_LARGE",
    "fetch_failed": "WEBSITE_UNAVAILABLE",
    "fetch_403": "WEBSITE_BLOCKED",
    "fetch_404": "WEBSITE_NOT_FOUND",
    "fetch_timeout": "TIMEOUT",
    "no_content": "NO_RECIPE_FOUND",
    "ai_failed": "WEBSITE_EXTRACTION_FAILED",
    "parse_error": "WEBSITE_EXTRACTION_FAILED",
    "invalid_url": "INVALID_URL",
}

# Bot walls (Cloudflare and similar) reject httpx's TLS fingerprint even from
# a home connection. A browser-impersonating fetch gets through for most
# recipe publishers; Safari works where Chrome is challenged.
IMPERSONATION_TARGETS = ("safari", "safari_ios", "chrome")
BLOCKED_STATUSES = {403, 429, 503}
REDIRECT_STATUSES = {301, 302, 303, 307, 308}
# One budget for every fingerprint and hop, enforced by libcurl, so a slow or
# trickling host can't hold a worker thread (to_thread can't be cancelled).
IMPERSONATION_DEADLINE_SECONDS = 45


class FetchDeadlineExceeded(Exception):
    """The browser-fingerprint fetch ran out of its total time budget."""


_fetch_deadline_var: ContextVar[Optional[float]] = ContextVar("website_fetch_deadline", default=None)


def _impersonated_get_with_final_url(
    url: str, impersonate: str, deadline: float
) -> tuple[int, str, str]:
    """GET through a pinned public connection with a browser TLS fingerprint.

    Each hop is validated and pinned by ``PublicCurlSession``; the body is
    capped at ``MAX_HTML_BYTES`` exactly like the httpx path. Error pages
    return their status without reading the body, which is never used.
    Returns ``(status_code, html_text, final_url)``.
    """
    headers = {
        "Accept": "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8",
        "Accept-Language": "en-US,en;q=0.9",
    }
    current = url
    for _ in range(6):
        remaining = deadline - time.monotonic()
        if remaining <= 0:
            raise FetchDeadlineExceeded(url)
        session = PublicCurlSession(current, total_timeout=remaining)
        try:
            response = session.request(
                "GET", headers=headers, data=None, timeout=min(30, remaining), impersonate=impersonate
            )
            location = response.headers.get("Location") or response.headers.get("location")
            if response.status_code in REDIRECT_STATUSES and location:
                current = urljoin(current, location)
                continue
            if response.status_code >= 400:
                return response.status_code, "", current
            body = bytearray()
            for chunk in response.iter_content():
                body.extend(chunk)
                if len(body) > MAX_HTML_BYTES:
                    raise ResponseTooLarge(MAX_HTML_BYTES)
            charset = response.charset_encoding or "utf-8"
            try:
                text = body.decode(charset, errors="replace")
            except LookupError:
                text = body.decode("utf-8", errors="replace")
            return response.status_code, text, current
        finally:
            session.close()
    raise httpx.TooManyRedirects(f"Too many redirects fetching {url}")


def _impersonated_get(url: str, impersonate: str, deadline: float) -> tuple[int, str]:
    """Backwards-compatible wrapper returning ``(status_code, html_text)``."""
    status, text, _ = _impersonated_get_with_final_url(url, impersonate, deadline)
    return status, text


_DEFAULT_IMPERSONATED_GET = _impersonated_get


def _get_domain(url: str) -> str:
    """Extract domain from URL for logging."""
    try:
        parsed = urlparse(url)
        return parsed.netloc.lower().replace("www.", "")
    except Exception:
        return "unknown"


def _log_extraction_failure(
    url: str,
    error_type: str,
    error_detail: str,
    extraction_method: str = "unknown",
    extra_context: dict = None,
):
    """Log extraction failure to Sentry with rich context."""
    domain = _get_domain(url)
    
    sentry_sdk.capture_message(
        f"Website extraction failed: {error_type}",
        level="warning",
        extras={
            "url": url,
            "domain": domain,
            "error_type": error_type,
            "error_detail": error_detail,
            "extraction_method": extraction_method,
            **(extra_context or {}),
        },
        tags={
            "feature": "website_extraction",
            "error_type": error_type,
            "domain": domain,
        }
    )
    print(f"📡 Logged to Sentry: {error_type} for {domain}")


class WebsiteService:
    """Service for extracting recipes from websites."""
    
    # Common recipe site domains that we know have good structured data
    KNOWN_RECIPE_SITES = [
        "allrecipes.com",
        "foodnetwork.com",
        "epicurious.com",
        "bonappetit.com",
        "seriouseats.com",
        "tasty.co",
        "delish.com",
        "simplyrecipes.com",
        "cookinglight.com",
        "myrecipes.com",
        "food52.com",
        "thekitchn.com",
        "eatingwell.com",
        "tasteofhome.com",
        "bettycrocker.com",
        "pillsbury.com",
        "kingarthurbaking.com",
        "sallysbakingaddiction.com",
        "budgetbytes.com",
        "minimalistbaker.com",
        "pinchofyum.com",
        "halfbakedharvest.com",
        "damndelicious.net",
        "skinnytaste.com",
    ]
    
    # Browser-like headers to avoid being blocked
    HEADERS = {
        "User-Agent": "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36",
        "Accept": "text/html,application/xhtml+xml,application/xml;q=0.9,image/avif,image/webp,image/apng,*/*;q=0.8",
        "Accept-Language": "en-US,en;q=0.9",
        # Don't set Accept-Encoding manually - let httpx handle it with its defaults
        # Setting "br" (Brotli) can cause issues if the brotli package isn't installed
        "Cache-Control": "no-cache",
        "Pragma": "no-cache",
        "Sec-Ch-Ua": '"Not_A Brand";v="8", "Chromium";v="120", "Google Chrome";v="120"',
        "Sec-Ch-Ua-Mobile": "?0",
        "Sec-Ch-Ua-Platform": '"macOS"',
        "Sec-Fetch-Dest": "document",
        "Sec-Fetch-Mode": "navigate",
        "Sec-Fetch-Site": "none",
        "Sec-Fetch-User": "?1",
        "Upgrade-Insecure-Requests": "1",
    }
    
    @classmethod
    async def extract(
        cls,
        url: str,
        location: str = "",
        notes: str = "",
    ) -> WebsiteExtractionResult:
        """
        Extract recipe from a website URL.
        
        Strategy:
        1. Fetch HTML content
        2. Try to extract JSON-LD Recipe schema (most reliable)
        3. If no JSON-LD, use AI to extract from page content
        """
        domain = _get_domain(url)
        
        try:
            await assert_public_http_url(url)

            # Fetch the HTML
            html, fetch_error = await cls._fetch_html_with_error(url)
            if not html:
                error_type = fetch_error or "fetch_failed"
                user_message = ERROR_MESSAGES.get(error_type, ERROR_MESSAGES["fetch_failed"])
                
                _log_extraction_failure(
                    url=url,
                    error_type=error_type,
                    error_detail=f"Failed to fetch HTML from {domain}",
                    extraction_method="fetch",
                )
                
                return WebsiteExtractionResult(
                    success=False,
                    error=user_message,
                    error_type=error_type,
                )
            
            # Try JSON-LD first (most reliable)
            jsonld_recipe = cls._extract_jsonld_recipe(html, url)
            if jsonld_recipe:
                print("✅ Found JSON-LD recipe schema")
                # Also extract ingredient sections from HTML (JSON-LD often flattens them)
                ingredient_groups = cls._extract_ingredient_groups_from_html(html)
                recipe = cls._convert_jsonld_to_recipe(jsonld_recipe, url, location, notes, ingredient_groups)
                
                # Check if JSON-LD actually has ingredients/steps - if not, fall back to AI
                has_ingredients = len(recipe.get('ingredients', [])) > 0
                has_steps = len(recipe.get('steps', [])) > 0
                
                if has_ingredients and has_steps:
                    thumbnail = cls._extract_thumbnail(html, jsonld_recipe)
                    return WebsiteExtractionResult(
                        success=True,
                        recipe=recipe,
                        raw_text=json.dumps(jsonld_recipe, indent=2),
                        thumbnail_url=thumbnail,
                        extraction_method="website-jsonld",
                        extraction_quality="high",
                    )
                else:
                    print("⚠️ JSON-LD missing ingredients/steps, falling back to AI")
                    # Keep the thumbnail from JSON-LD for later
                    jsonld_thumbnail = cls._extract_thumbnail(html, jsonld_recipe)
            else:
                print("⚠️ No JSON-LD recipe found, using AI extraction")
            
            # Fallback: Extract main content and use AI
            print("📄 Extracting main content for AI...")
            main_content = cls._extract_main_content(html)
            if not main_content or len(main_content) < 100:
                _log_extraction_failure(
                    url=url,
                    error_type="no_content",
                    error_detail=f"Could not extract recipe content (only {len(main_content) if main_content else 0} chars)",
                    extraction_method="content_extraction",
                    extra_context={"content_length": len(main_content) if main_content else 0},
                )
                return WebsiteExtractionResult(
                    success=False,
                    error=ERROR_MESSAGES["no_content"],
                    error_type="no_content",
                )
            
            # Use AI to extract recipe
            recipe = await cls._ai_extract_recipe(main_content, url, location, notes)
            
            if not recipe:
                _log_extraction_failure(
                    url=url,
                    error_type="ai_failed",
                    error_detail="AI could not extract recipe from page content",
                    extraction_method="website-ai",
                    extra_context={"content_length": len(main_content)},
                )
                return WebsiteExtractionResult(
                    success=False,
                    error=ERROR_MESSAGES["ai_failed"],
                    error_type="ai_failed",
                )
            
            # Use thumbnail from JSON-LD if we had incomplete JSON-LD, otherwise extract from HTML
            try:
                thumbnail = jsonld_thumbnail
            except NameError:
                thumbnail = cls._extract_thumbnail(html, None)
            
            print(f"✅ Successfully extracted recipe via AI from {domain}")
            return WebsiteExtractionResult(
                success=True,
                recipe=recipe,
                raw_text=main_content[:5000],  # Truncate for storage
                thumbnail_url=thumbnail,
                extraction_method="website-ai",
                extraction_quality="good",
                low_confidence=recipe.get("lowConfidence") is True,
                confidence_warning=recipe.get("confidenceWarning"),
            )
            
        except HTTPException as e:
            return WebsiteExtractionResult(
                success=False,
                error=str(e.detail) if e.detail else ERROR_MESSAGES["invalid_url"],
                error_type="invalid_url",
            )

        except Exception as e:
            print(f"❌ Website extraction error: {e}")
            
            # Log unexpected errors to Sentry with full context
            sentry_sdk.capture_exception(e)
            _log_extraction_failure(
                url=url,
                error_type="parse_error",
                error_detail=str(e),
                extraction_method="unknown",
                extra_context={"exception_type": type(e).__name__},
            )
            
            return WebsiteExtractionResult(
                success=False,
                error=ERROR_MESSAGES["parse_error"],
                error_type="parse_error",
            )
    
    @classmethod
    @contextmanager
    def fetch_deadline(cls, deadline: Optional[float]) -> Iterator[None]:
        """Bind a shared monotonic deadline across normal fetch, redirects, and browser retry."""
        token = _fetch_deadline_var.set(deadline)
        try:
            yield
        finally:
            _fetch_deadline_var.reset(token)

    @classmethod
    async def _get_with_safe_redirects(
        cls,
        client: httpx.AsyncClient,
        url: str,
        headers: dict[str, str],
        max_redirects: int = 5,
        deadline: Optional[float] = None,
    ) -> httpx.Response:
        """GET a URL while validating each redirect target against SSRF rules."""
        current_url = url

        for _ in range(max_redirects + 1):
            remaining: Optional[float] = None
            if deadline is not None:
                remaining = deadline - time.monotonic()
                if remaining <= 0:
                    raise httpx.TimeoutException(f"Fetch deadline exceeded fetching {url}")
            _parse_public_url(current_url)
            fetch_coro = get_limited(
                client,
                current_url,
                headers=headers,
                max_bytes=MAX_HTML_BYTES,
                max_redirects=0,
            )
            if remaining is not None:
                try:
                    response = await asyncio.wait_for(fetch_coro, timeout=remaining)
                except asyncio.TimeoutError as exc:
                    raise httpx.TimeoutException(f"Fetch deadline exceeded fetching {url}") from exc
            else:
                response = await fetch_coro

            if not response.is_redirect:
                return response

            location = response.headers.get("location")
            if not location:
                return response

            current_url = urljoin(current_url, location)

        raise httpx.TooManyRedirects(f"Too many redirects fetching {url}")

    @classmethod
    async def _fetch_html_with_final_url(
        cls,
        url: str,
        *,
        deadline: Optional[float] = None,
    ) -> tuple[Optional[str], Optional[str], Optional[str]]:
        """
        Fetch HTML content from URL, returning (html, final_url, error_type).

        Reuses the bounded PublicHTTPTransport / PublicCurlSession fetch path so
        every redirect hop, timeout, and byte limit is enforced identically.
        """
        effective_deadline = deadline if deadline is not None else _fetch_deadline_var.get()
        try:
            client_timeout = 30.0
            if effective_deadline is not None:
                remaining = effective_deadline - time.monotonic()
                if remaining <= 0:
                    return None, None, "fetch_timeout"
                client_timeout = min(30.0, remaining)

            # Add referer header based on domain
            parsed = urlparse(url)
            headers = cls.HEADERS.copy()
            headers["Referer"] = f"{parsed.scheme}://{parsed.netloc}/"
            headers["Origin"] = f"{parsed.scheme}://{parsed.netloc}"

            async with httpx.AsyncClient(
                timeout=client_timeout,
                transport=PublicHTTPTransport(),
            ) as client:
                response = await cls._get_with_safe_redirects(
                    client, url, headers, deadline=effective_deadline
                )
                response.raise_for_status()
                return response.text, str(response.url), None

        except httpx.HTTPStatusError as e:
            status = e.response.status_code

            if status in BLOCKED_STATUSES:
                try:
                    retry_url = str(e.response.url) if e.response is not None else url
                except RuntimeError:
                    retry_url = url
                return await cls._fetch_impersonated_with_final_url(
                    retry_url, status, deadline=effective_deadline
                )

            if status == 404:
                print(f"❌ Page not found: {url}")
                return None, None, "fetch_404"

            print(f"❌ Failed to fetch {url}: HTTP {status}")
            return None, None, "fetch_failed"

        except HTTPException as e:
            print(f"❌ Blocked unsupported URL while fetching {url}: {e.detail}")
            return None, None, "invalid_url"

        except httpx.TimeoutException:
            print(f"❌ Timeout fetching {url}")
            return None, None, "fetch_timeout"

        except ResponseTooLarge:
            print(f"❌ Page exceeded {MAX_HTML_BYTES} bytes: {url}")
            return None, None, "fetch_too_large"

        except Exception as e:
            print(f"❌ Failed to fetch {url}: {e}")
            return None, None, "fetch_failed"

    @classmethod
    async def _fetch_html_with_error(cls, url: str) -> tuple[Optional[str], Optional[str]]:
        """
        Fetch HTML content from URL with error type.

        Returns: (html_content, error_type)
        - If successful: (html, None)
        - If failed: (None, error_type)
        """
        html, _, error = await cls._fetch_html_with_final_url(url)
        return html, error

    @classmethod
    async def fetch_public_html(
        cls,
        url: str,
        *,
        deadline: Optional[float] = None,
    ) -> tuple[Optional[str], Optional[str], Optional[str]]:
        """Validate a public HTTP(S) URL and fetch bounded HTML with SSRF checks on every hop."""
        effective_deadline = deadline if deadline is not None else _fetch_deadline_var.get()
        try:
            if effective_deadline is not None:
                remaining = effective_deadline - time.monotonic()
                if remaining <= 0:
                    return None, None, "fetch_timeout"
                await asyncio.wait_for(assert_public_http_url(url), timeout=remaining)
            else:
                await assert_public_http_url(url)
        except asyncio.TimeoutError:
            return None, None, "fetch_timeout"
        except HTTPException:
            return None, None, "invalid_url"
        return await cls._fetch_html_with_final_url(url, deadline=effective_deadline)

    @classmethod
    async def _fetch_impersonated_with_final_url(
        cls,
        url: str,
        status: int,
        *,
        deadline: Optional[float] = None,
    ) -> tuple[Optional[str], Optional[str], Optional[str]]:
        """Retry a bot-walled page with browser fingerprints; returns (html, final_url, error)."""
        default_deadline = time.monotonic() + IMPERSONATION_DEADLINE_SECONDS
        effective_deadline = (
            min(default_deadline, deadline) if deadline is not None else default_deadline
        )
        getter = (
            _impersonated_get_with_final_url
            if _impersonated_get is _DEFAULT_IMPERSONATED_GET
            else _impersonated_get
        )
        answered = timed_out = False
        for target in IMPERSONATION_TARGETS:
            remaining = effective_deadline - time.monotonic()
            if remaining <= 0:
                timed_out = True
                break
            try:
                result = await asyncio.wait_for(
                    asyncio.to_thread(getter, url, target, effective_deadline),
                    timeout=remaining,
                )
            except asyncio.TimeoutError:
                timed_out = True
                break
            except HTTPException as e:
                print(f"❌ Blocked unsupported URL while fetching {url}: {e.detail}")
                return None, None, "invalid_url"
            except ResponseTooLarge:
                print(f"❌ Page exceeded {MAX_HTML_BYTES} bytes: {url}")
                return None, None, "fetch_too_large"
            except FetchDeadlineExceeded:
                timed_out = True
                break
            except CurlTimeout:
                timed_out = True
                continue
            except CurlRequestError as e:
                if e.code == CurlECode.OPERATION_TIMEDOUT:
                    timed_out = True
                    continue
                print(f"⚠️ Browser-fingerprint fetch ({target}) failed: {type(e).__name__}")
                continue
            except (httpx.TooManyRedirects, ValueError) as e:
                print(f"⚠️ Browser-fingerprint fetch ({target}) failed: {type(e).__name__}")
                continue
            except Exception as e:  # never let the fallback turn into parse_error
                print(f"❌ Browser-fingerprint fetch ({target}) failed unexpectedly: {type(e).__name__}")
                return None, None, "fetch_failed"
            if len(result) == 3:
                attempt, html, final_url = result
            else:
                attempt, html = result
                final_url = url
            answered, status = True, attempt
            if status < 400:
                print(f"✅ Fetched {_get_domain(final_url)} with {target} fingerprint")
                return html, final_url, None
            if status == 404:
                return None, None, "fetch_404"
            print(f"⚠️ Browser-fingerprint fetch ({target}) got HTTP {status}")
        if timed_out and not answered:
            return None, None, "fetch_timeout"  # retryable, like a plain timeout
        # Only a refusal means "blocked"; a 429/503 that persists is a site
        # that is down or overloaded, so say so instead.
        return None, None, "fetch_403" if status == 403 else "fetch_failed"

    @classmethod
    async def _fetch_impersonated(
        cls, url: str, status: int
    ) -> tuple[Optional[str], Optional[str]]:
        """Retry a bot-walled page with browser fingerprints; see IMPERSONATION_TARGETS."""
        html, _, error = await cls._fetch_impersonated_with_final_url(url, status)
        return html, error

    @classmethod
    async def _fetch_html(cls, url: str) -> Optional[str]:
        """Fetch HTML content from URL (legacy method)."""
        html, _ = await cls._fetch_html_with_error(url)
        return html
    
    @classmethod
    def _extract_jsonld_recipe(cls, html: str, url: str) -> Optional[dict]:
        """Extract JSON-LD Recipe schema from HTML."""
        try:
            # Method 1: Use extruct library (preferred)
            if extruct:
                data = extruct.extract(html, base_url=url, syntaxes=['json-ld'])
                jsonld_items = data.get('json-ld', [])
                
                for item in jsonld_items:
                    # Handle @graph format (common in some sites)
                    if isinstance(item, dict) and isinstance(item.get('@graph'), list):
                        for graph_item in item['@graph']:
                            if cls._is_recipe_schema(graph_item):
                                return graph_item
                    # Direct Recipe type
                    if cls._is_recipe_schema(item):
                        return item
            
            # Method 2: Manual parsing fallback
            soup = BeautifulSoup(html, 'lxml')
            scripts = soup.find_all('script', type='application/ld+json')
            
            for script in scripts:
                if not script.string:
                    continue
                try:
                    data = json.loads(script.string)
                    
                    # Handle array format
                    if isinstance(data, list):
                        for item in data:
                            if cls._is_recipe_schema(item):
                                return item
                    # Handle @graph format
                    elif isinstance(data, dict) and isinstance(data.get('@graph'), list):
                        for item in data['@graph']:
                            if cls._is_recipe_schema(item):
                                return item
                    # Direct Recipe
                    elif cls._is_recipe_schema(data):
                        return data
                except (json.JSONDecodeError, TypeError):
                    continue
            
            return None
            
        except Exception as e:
            print(f"❌ JSON-LD extraction error: {e}")
            return None
    
    @staticmethod
    def _is_recipe_schema(item: Any) -> bool:
        """Check if an item is a Recipe schema."""
        if not isinstance(item, dict):
            return False
        item_type = item.get('@type', '')
        # Handle both string and list types
        if isinstance(item_type, list):
            return 'Recipe' in item_type
        return item_type == 'Recipe'
    
    @classmethod
    def _extract_ingredient_groups_from_html(cls, html: str) -> list:
        """
        Extract ingredient section groups from HTML.
        Returns list of dicts: [{"name": "Sauce", "ingredients": ["1 cup tomatoes", ...]}, ...]
        Many sites have sections (like "For the sauce:", "For the pasta:") that JSON-LD flattens.
        """
        try:
            soup = BeautifulSoup(html, 'lxml')
            groups = []
            
            # Look for common ingredient group patterns
            # Pattern 1: WPRM plugin (Budget Bytes, many WordPress sites)
            wprm_groups = soup.find_all(class_='wprm-recipe-ingredient-group')
            if wprm_groups:
                for group in wprm_groups:
                    name_elem = group.find(class_='wprm-recipe-group-name')
                    name = name_elem.get_text(strip=True) if name_elem else ""
                    
                    ingredients = []
                    for li in group.find_all('li', class_=lambda x: x and 'ingredient' in str(x).lower()):
                        ing_text = li.get_text(separator=' ', strip=True)
                        if ing_text:
                            ingredients.append(ing_text)
                    
                    if ingredients:
                        groups.append({"name": name, "ingredients": ingredients})
                
                if groups:
                    print(f"📋 Found {len(groups)} ingredient groups from WPRM")
                    return groups
            
            # Pattern 2: Tasty Recipes plugin
            tasty_container = soup.find(class_='tasty-recipes-ingredients')
            if tasty_container:
                # Look for h4/h5 section headers that are NOT inside list items
                # (strong tags are often used for ingredient highlighting, not sections)
                for header in tasty_container.find_all(['h4', 'h5'], recursive=True):
                    # Skip if this header is inside a list item (it's just formatting)
                    if header.find_parent('li'):
                        continue
                    
                    name = header.get_text(strip=True)
                    # Skip if it's the main "Ingredients" header
                    if name.lower() in ['ingredients', 'ingredient']:
                        continue
                        
                    next_ul = header.find_next_sibling('ul') or header.find_next('ul')
                    if next_ul:
                        ingredients = [li.get_text(separator=' ', strip=True) for li in next_ul.find_all('li') if li.get_text(strip=True)]
                        if ingredients:
                            groups.append({"name": name, "ingredients": ingredients})
                
                if groups:
                    print(f"📋 Found {len(groups)} ingredient groups from Tasty Recipes")
                    return groups
            
            # Pattern 3: Hearst Media (Delish, Good Housekeeping, etc.) - ingredients-body with section divs
            hearst_container = soup.find(class_=lambda x: x and 'ingredients-body' in str(x).lower())
            if hearst_container:
                # Each direct div child is a section with h3 header + ul.ingredient-lists
                for section in hearst_container.find_all('div', recursive=False):
                    h3 = section.find('h3')
                    name = h3.get_text(strip=True) if h3 else ""
                    
                    # Skip if header is just "Ingredients"
                    if name.lower() in ['ingredients', 'ingredient']:
                        continue
                    
                    # Find ingredient list
                    ul = section.find('ul', class_=lambda x: x and 'ingredient' in str(x).lower())
                    if ul:
                        ingredients = []
                        for li in ul.find_all('li'):
                            ing_text = li.get_text(separator=' ', strip=True)
                            ing_text = ' '.join(ing_text.split())  # Clean whitespace
                            if ing_text:
                                ingredients.append(ing_text)
                        
                        if ingredients:
                            groups.append({"name": name, "ingredients": ingredients})
                
                if len(groups) > 1:  # Only return if we found actual sections
                    print(f"📋 Found {len(groups)} ingredient groups from Hearst Media")
                    return groups
            
            # Pattern 4: Generic - look for ingredient container with headers
            ing_container = soup.find(class_=lambda x: x and 'ingredient' in str(x).lower() and 'container' in str(x).lower())
            if ing_container:
                current_group = {"name": "", "ingredients": []}
                for elem in ing_container.descendants:
                    if elem.name in ['h3', 'h4', 'h5']:
                        # New section header
                        if current_group["ingredients"]:
                            groups.append(current_group)
                        current_group = {"name": elem.get_text(strip=True), "ingredients": []}
                    elif elem.name == 'li' and 'ingredient' in str(elem.get('class', [])).lower():
                        ing_text = elem.get_text(separator=' ', strip=True)
                        if ing_text:
                            current_group["ingredients"].append(ing_text)
                
                if current_group["ingredients"]:
                    groups.append(current_group)
                
                if groups:
                    print(f"📋 Found {len(groups)} ingredient groups from generic parsing")
                    return groups
            
            return []
            
        except Exception as e:
            print(f"⚠️ Could not extract ingredient groups: {e}")
            return []
    
    @classmethod
    def _convert_jsonld_to_recipe(
        cls,
        jsonld: dict,
        url: str,
        location: str = "",
        notes: str = "",
        ingredient_groups: list = None,
        *,
        preserve_state_parentheticals: bool = False,
    ) -> dict:
        """Convert JSON-LD Recipe schema to our recipe format."""
        # Parse ingredients from JSON-LD (defensive against null / non-list values)
        ingredients = []
        raw_ingredients = jsonld.get('recipeIngredient')
        if isinstance(raw_ingredients, str):
            raw_ingredients = [raw_ingredients]
        elif not isinstance(raw_ingredients, list):
            raw_ingredients = []
        for ing in raw_ingredients:
            if isinstance(ing, str) and ing.strip():
                parsed = cls._parse_ingredient_string(
                    ing,
                    preserve_state_parentheticals=preserve_state_parentheticals,
                )
                ingredients.append(parsed)
        
        # Parse instructions/steps - normalize to plain strings (defensive against null / odd types)
        steps: list[str] = []

        def _collect_steps(node: Any) -> None:
            if isinstance(node, str):
                cleaned = node.strip()
                if cleaned:
                    steps.append(cleaned)
            elif isinstance(node, dict):
                # HowToSection may wrap nested HowToStep items in itemListElement.
                if isinstance(node.get('itemListElement'), list):
                    for sub in node['itemListElement']:
                        _collect_steps(sub)
                else:
                    text = node.get('text')
                    if not isinstance(text, str) or not text.strip():
                        text = node.get('name')
                    if isinstance(text, str) and text.strip():
                        steps.append(text.strip())
            elif isinstance(node, list):
                for sub in node:
                    _collect_steps(sub)

        _collect_steps(jsonld.get('recipeInstructions'))
        
        # If we only have 1-2 steps but they contain numbered patterns, split them
        # This handles sites like Half Baked Harvest that combine all steps into one
        if len(steps) <= 2:
            combined_text = ' '.join(steps)
            split_performed = False
            
            # Pattern 1: Check if text contains numbered steps like "1. Do this 2. Do that"
            if re.search(r'\d+\.\s+\w', combined_text):
                # Split by numbered pattern - handle cases with/without space before number
                # Pattern matches: start of string, whitespace, or period/punctuation before a number
                split_steps = re.split(r'(?:^|(?<=\s)|(?<=[.!?]))(\d+)\.\s+', combined_text)
                new_steps = []
                i = 1  # Start at 1 to skip any text before "1."
                while i < len(split_steps):
                    if split_steps[i].isdigit() and i + 1 < len(split_steps):
                        step_text = split_steps[i + 1].strip()
                        if step_text:
                            new_steps.append(step_text)
                        i += 2
                    else:
                        i += 1
                
                if len(new_steps) > len(steps):
                    print(f"📋 Split {len(steps)} combined step(s) into {len(new_steps)} numbered steps")
                    steps = new_steps
                    split_performed = True
            
            # Pattern 2: Check for title-based steps like "Marinate the Chicken: instructions here. Sear the Chicken: more instructions."
            # This handles sites like cookingwithgenius.com that use section headers within steps
            if not split_performed:
                # Pattern: "Title Word(s): " where title is 2-6 capitalized words followed by colon
                # Examples: "Marinate the Chicken:", "Build the Base:", "Start the Sauce:"
                title_pattern = r'([A-Z][a-z]+(?:\s+(?:the\s+)?[A-Za-z&]+){0,5}):\s+'
                
                # Check if we have at least 2 title-style sections
                title_matches = list(re.finditer(title_pattern, combined_text))
                if len(title_matches) >= 2:
                    new_steps = []
                    for i, match in enumerate(title_matches):
                        title = match.group(1).strip()
                        start = match.end()
                        # End is either the start of the next title or end of text
                        if i + 1 < len(title_matches):
                            end = title_matches[i + 1].start()
                        else:
                            end = len(combined_text)
                        
                        instruction_text = combined_text[start:end].strip()
                        if instruction_text:
                            # Format as "Title: instruction text"
                            new_steps.append(f"{title}: {instruction_text}")
                    
                    if len(new_steps) > len(steps):
                        print(f"📋 Split {len(steps)} combined step(s) into {len(new_steps)} title-based steps")
                        steps = new_steps
        
        # Parse times
        times = {}
        if isinstance(jsonld.get('prepTime'), str) and jsonld['prepTime']:
            times['prep'] = cls._parse_iso_duration(jsonld['prepTime'])
        if isinstance(jsonld.get('cookTime'), str) and jsonld['cookTime']:
            times['cook'] = cls._parse_iso_duration(jsonld['cookTime'])
        if isinstance(jsonld.get('totalTime'), str) and jsonld['totalTime']:
            times['total'] = cls._parse_iso_duration(jsonld['totalTime'])
        
        # Preserve publisher nutrition, including decimal macros and unit conversions.
        nutrition = {}
        raw_nutrition = jsonld.get("nutrition")
        if isinstance(raw_nutrition, dict):
            per_serving = {}
            source_fields = {"calories": "calories", "proteinContent": "protein",
                             "carbohydrateContent": "carbs", "fatContent": "fat",
                             "fiberContent": "fiber", "sugarContent": "sugar", "sodiumContent": "sodium"}
            for source_key, key in source_fields.items():
                raw = raw_nutrition.get(source_key)
                if raw is None or isinstance(raw, bool):
                    continue
                text_value = str(raw).strip().replace(",", "")
                number = re.match(r"^(\d+(?:\.\d+)?|\.\d+)\s*([a-zA-Z]*)", text_value)
                if not number:
                    continue
                value = float(number.group(1))
                unit = number.group(2).lower()
                if key == "calories":
                    if unit == "kj":
                        value /= 4.184
                    elif unit not in ("", "kcal", "cal", "calories", "calorie"):
                        continue
                    value = round(value)
                elif key == "sodium":
                    if unit == "g":
                        value *= 1000
                    elif unit not in ("", "mg", "milligrams"):
                        continue
                elif unit == "mg":
                    value /= 1000
                elif unit not in ("", "g", "grams"):
                    continue
                if 0 <= value <= 1_000_000:
                    per_serving[key] = value if key == "calories" else round(value, 2)
            if per_serving:
                nutrition = {"perServing": per_serving, "total": {}, "servingBasis": "source"}
                if isinstance(raw_nutrition.get("servingSize"), str):
                    nutrition["sourceServingSize"] = raw_nutrition["servingSize"][:200]

        # A batch yield such as "24 cookies" is not a stated serving count.
        servings = None
        yields = jsonld.get("recipeYield")
        for yield_value in yields if isinstance(yields, list) else [yields]:
            if yield_value is None:
                continue
            text_yield = str(yield_value).strip()
            # Match one stated count, including common label-first forms. A
            # full match avoids interpreting the upper endpoint of a range or
            # a batch-unit yield as a precise number of recipe servings.
            match = re.fullmatch(
                r"(?:(?:serves?|servings?)\s*:?\s*)?(\d+)"
                r"(?:\s*(?:servings?|people|portions?))?",
                text_yield,
                re.I,
            )
            if match and 1 <= int(match.group(1)) <= 1_000:
                servings = int(match.group(1))
                break

        # Parse tags/keywords - handle various separators (comma, semicolon, double semicolon)
        tags = []
        if jsonld.get('keywords'):
            keywords = jsonld['keywords']
            if isinstance(keywords, str):
                # Replace common separators with comma, then split
                normalized = keywords.replace(';;', ',').replace(';', ',')
                tags = [k.strip().lower() for k in normalized.split(',') if k.strip()]
            elif isinstance(keywords, list):
                tags = [k.strip().lower() for k in keywords if isinstance(k, str)]
        
        # Parse category for meal types
        meal_types = []
        if jsonld.get('recipeCategory'):
            categories = jsonld['recipeCategory']
            if isinstance(categories, str):
                categories = [categories]
            if isinstance(categories, list):
                for cat in categories:
                    if not isinstance(cat, str):
                        continue
                    cat_lower = cat.lower()
                    if 'breakfast' in cat_lower:
                        meal_types.append('breakfast')
                    elif 'lunch' in cat_lower:
                        meal_types.append('lunch')
                    elif 'dinner' in cat_lower or 'main' in cat_lower:
                        meal_types.append('dinner')
                    elif 'dessert' in cat_lower:
                        meal_types.append('dessert')
                    elif 'snack' in cat_lower or 'appetizer' in cat_lower:
                        meal_types.append('snack')
        
        # Build components - use ingredient groups if available
        components = []
        if ingredient_groups and len(ingredient_groups) > 1:
            # Multiple sections found - create a component for each
            for group in ingredient_groups:
                group_ingredients = []
                for ing_text in group.get("ingredients", []):
                    parsed = cls._parse_ingredient_string(
                        ing_text,
                        preserve_state_parentheticals=preserve_state_parentheticals,
                    )
                    group_ingredients.append(parsed)
                
                components.append({
                    "name": group.get("name", ""),
                    "ingredients": group_ingredients,
                    "steps": [],  # Steps usually aren't grouped the same way
                })
            
            # Add all steps to the FIRST component (the main recipe)
            # Secondary components like "For Rolling" or "For Topping" are just extra ingredients
            if components:
                components[0]["steps"] = steps
            
            print(f"📋 Created {len(components)} recipe components from HTML sections")
        else:
            # Single component (default behavior)
            components = [{
                "name": "",
                "ingredients": ingredients,
                "steps": steps,
            }]
        
        raw_name = jsonld.get('name')
        if isinstance(raw_name, str) and raw_name.strip():
            recipe_title = raw_name.strip()
        elif isinstance(raw_name, list):
            recipe_title = next(
                (item.strip() for item in raw_name if isinstance(item, str) and item.strip()),
                'Untitled Recipe',
            )
        else:
            recipe_title = 'Untitled Recipe'

        raw_description = jsonld.get('description')
        recipe_description = raw_description if isinstance(raw_description, str) else ''

        # Build recipe object matching the expected schema
        recipe = {
            "title": recipe_title,
            "description": recipe_description,
            "servings": servings,
            "times": times if times else {},
            "ingredients": ingredients,  # Keep flat list for backwards compatibility
            "steps": steps,
            "components": components,
            "tags": tags[:10],  # Limit to 10 tags
            "mealTypes": list(set(meal_types)),
            "nutrition": nutrition if nutrition else {"perServing": {}, "total": {}},  # Schema requires both
            "notes": notes or recipe_description,
            "location": location,
            "sourceUrl": url,  # Required by RecipeExtracted schema
            "media": {
                "sourceUrl": url,
            }
        }
        
        # Get author
        if jsonld.get('author'):
            author = jsonld['author']
            if isinstance(author, dict):
                author_name = author.get('name')
                recipe['author'] = author_name if isinstance(author_name, str) else ''
            elif isinstance(author, str):
                recipe['author'] = author
            elif isinstance(author, list) and author:
                first_author = author[0]
                if isinstance(first_author, dict):
                    author_name = first_author.get('name')
                    recipe['author'] = author_name if isinstance(author_name, str) else ''
                elif isinstance(first_author, str):
                    recipe['author'] = first_author
        
        return recipe
    
    _MEASUREMENT_STATE_WORDS = frozenset({"cooked", "uncooked", "raw", "dry", "dried"})

    @staticmethod
    def _parse_ingredient_string(
        ing_str: str,
        *,
        preserve_state_parentheticals: bool = False,
    ) -> dict:
        """Parse an ingredient string into structured format."""
        # Simple parsing - AI extraction does better for complex cases
        # Format: "2 cups all-purpose flour, sifted"
        ing_str = ing_str.strip()
        
        # Clean up common artifacts from HTML
        ing_str = ing_str.replace('▢', '').replace('□', '').strip()
        # Remove price info like ($0.20)
        ing_str = re.sub(r'\s*\(\$[\d.]+\)\s*$', '', ing_str)
        
        # Try to extract quantity and unit
        fractions = {'¼': '1/4', '½': '1/2', '¾': '3/4', '⅐': '1/7',
                     '⅑': '1/9', '⅒': '1/10', '⅓': '1/3', '⅔': '2/3',
                     '⅕': '1/5', '⅖': '2/5', '⅗': '3/5', '⅘': '4/5',
                     '⅙': '1/6', '⅚': '5/6', '⅛': '1/8', '⅜': '3/8',
                     '⅝': '5/8', '⅞': '7/8'}
        quantity_chars = r'\d\s\.\-\/' + ''.join(fractions)
        quantity_pattern = rf'^([{quantity_chars}]+(?:\s*to\s*[{quantity_chars}]+)?)\s*'
        unit_pattern = r'(cup|cups|tablespoon|tablespoons|tbsp|teaspoon|teaspoons|tsp|pound|pounds|lb|lbs|ounce|ounces|oz|gram|grams|g|kg|ml|liter|liters|l|piece|pieces|clove|cloves|can|cans|package|packages|bunch|bunches|pinch|dash|handful|stick|sticks)s?\s+'
        
        quantity = ""
        unit = ""
        name = ing_str
        
        # Extract quantity
        qty_match = re.match(quantity_pattern, ing_str, re.IGNORECASE)
        if qty_match:
            quantity = qty_match.group(1).strip()
            # Preserve explicit source amounts. Without this, “¼ cup” becomes
            # an ingredient name and incorrectly asks the user to supply it.
            quantity = re.sub(r'(?<=\d)(?=[' + ''.join(fractions) + r'])', ' ', quantity)
            quantity = ''.join(fractions.get(char, char) for char in quantity)
            remaining = ing_str[qty_match.end():].strip()
            
            # Extract unit
            unit_match = re.match(unit_pattern, remaining, re.IGNORECASE)
            if unit_match:
                unit = unit_match.group(1).strip()
                name = remaining[unit_match.end():].strip()
            else:
                name = remaining
        
        # Clean up name - remove trailing commas and notes in parentheses for name
        stripped_parens = re.findall(r'\(([^)]*)\)', name)
        name_clean = re.sub(r'\s*\([^)]*\)\s*$', '', name)
        name_clean = name_clean.rstrip(',').strip()
        if preserve_state_parentheticals and stripped_parens and name_clean:
            existing_words = set(re.findall(r'[a-z]+', name_clean.lower()))
            preserved_states: list[str] = []
            for group in stripped_parens:
                for word in re.findall(r'[a-z]+', group.lower()):
                    if (
                        word in WebsiteService._MEASUREMENT_STATE_WORDS
                        and word not in existing_words
                        and word not in preserved_states
                    ):
                        preserved_states.append(word)
            if preserved_states:
                name_clean = f"{name_clean} ({' '.join(preserved_states)})"
        
        return {
            "name": name_clean or ing_str,
            "quantity": quantity,
            "unit": unit,
            "notes": "",
            "original": ing_str,
        }
    
    @staticmethod
    def _parse_iso_duration(duration: Any) -> str:
        """Parse ISO 8601 duration (PT30M) to human readable (30 min)."""
        if not isinstance(duration, str) or not duration:
            return ""
        
        # Already human readable
        if not duration.startswith('P'):
            return duration
        
        try:
            # Parse ISO 8601 duration
            pattern = r'P(?:(\d+)D)?T?(?:(\d+)H)?(?:(\d+)M)?(?:(\d+)S)?'
            match = re.match(pattern, duration)
            if not match:
                return duration
            
            days, hours, minutes, seconds = match.groups()
            parts = []
            
            if days:
                parts.append(f"{days} day{'s' if int(days) > 1 else ''}")
            if hours:
                parts.append(f"{hours} hour{'s' if int(hours) > 1 else ''}")
            if minutes:
                parts.append(f"{minutes} min")
            if seconds and not minutes:  # Only show seconds if no minutes
                parts.append(f"{seconds} sec")
            
            return ' '.join(parts) if parts else duration
        except Exception:
            return duration
    
    @classmethod
    def _extract_main_content(cls, html: str) -> Optional[str]:
        """Extract main text content from HTML, prioritizing recipe content."""
        try:
            soup = BeautifulSoup(html, 'lxml')
            
            # Remove unwanted elements
            for tag in soup.find_all(['script', 'style', 'nav', 'footer', 'header', 'aside', 'iframe', 'noscript']):
                tag.decompose()
            
            # First, try to find recipe-specific content areas
            content_parts = []
            
            # Look for ingredients - prioritize lists with ingredient-related classes
            ingredients_list = soup.find(['ul', 'ol'], class_=re.compile(r'ingredient', re.I))
            if ingredients_list:
                content_parts.append("INGREDIENTS:\n" + ingredients_list.get_text(separator='\n', strip=True))
            else:
                # Fallback: find any element with ingredient class
                ingredients_section = soup.find(class_=re.compile(r'ingredient', re.I)) or \
                                      soup.find(id=re.compile(r'ingredient', re.I))
                if ingredients_section:
                    content_parts.append("INGREDIENTS:\n" + ingredients_section.get_text(separator='\n', strip=True))
            
            # Look for instructions/steps - prioritize ordered lists with step-related classes
            steps_list = soup.find('ol', class_=re.compile(r'prep|step|instruction|direction|method', re.I))
            if steps_list:
                content_parts.append("INSTRUCTIONS:\n" + steps_list.get_text(separator='\n', strip=True))
            else:
                # Fallback: find any element with instruction/step class
                directions_section = soup.find(class_=re.compile(r'direction|instruction|preparation', re.I)) or \
                                     soup.find(id=re.compile(r'direction|instruction|step', re.I))
                if directions_section:
                    content_parts.append("INSTRUCTIONS:\n" + directions_section.get_text(separator='\n', strip=True))
            
            # Also look for recipe title and description
            title = soup.find('h1')
            if title:
                content_parts.insert(0, f"TITLE: {title.get_text(strip=True)}")
            
            # Look for servings/yield
            servings = soup.find(string=re.compile(r'(serves?|yields?|makes?)\s*:?\s*\d+', re.I))
            if servings:
                content_parts.append(f"SERVINGS: {servings.strip()}")
            
            # If we found specific sections, use them
            if len(content_parts) >= 2:  # At least title + one section
                combined = '\n\n'.join(content_parts)
                if len(combined) > 300:  # Lower threshold since we're being more targeted
                    print(f"📄 Extracted recipe sections: {len(combined)} characters")
                    return combined
            
            # Fallback: Try to find main content area
            main = soup.find('main') or soup.find('article') or \
                   soup.find(class_=re.compile(r'recipe|content|post', re.I))
            if main:
                text = main.get_text(separator='\n', strip=True)
                if len(text) > 500:
                    print(f"📄 Extracted main content: {len(text)} characters")
                    return text
            
            # Try trafilatura as another option
            if trafilatura:
                traf_content = trafilatura.extract(
                    html,
                    include_comments=False,
                    include_tables=True,
                    no_fallback=False,
                )
                if traf_content and len(traf_content) > 500:
                    print(f"📄 Extracted via trafilatura: {len(traf_content)} characters")
                    return traf_content
            
            # Final fallback: body text
            body = soup.find('body')
            if body:
                text = body.get_text(separator='\n', strip=True)
                print(f"📄 Extracted body text: {len(text)} characters")
                return text
            
            return soup.get_text(separator='\n', strip=True)
            
        except Exception as e:
            print(f"❌ Content extraction error: {e}")
            return None
    
    @classmethod
    def _extract_thumbnail(cls, html: str, jsonld: Optional[dict]) -> Optional[str]:
        """Extract thumbnail/image URL from page."""
        # Try JSON-LD first
        if jsonld:
            image = jsonld.get('image')
            if image:
                if isinstance(image, str):
                    return image
                elif isinstance(image, list) and image:
                    first_img = image[0]
                    if isinstance(first_img, str):
                        return first_img
                    elif isinstance(first_img, dict):
                        return first_img.get('url')
                elif isinstance(image, dict):
                    return image.get('url')
        
        # Try Open Graph image
        soup = BeautifulSoup(html, 'lxml')
        og_image = soup.find('meta', property='og:image')
        if og_image and og_image.get('content'):
            return og_image['content']
        
        # Try Twitter image
        twitter_image = soup.find('meta', attrs={'name': 'twitter:image'})
        if twitter_image and twitter_image.get('content'):
            return twitter_image['content']
        
        return None
    
    @classmethod
    async def _ai_extract_recipe(
        cls,
        content: str,
        url: str,
        location: str = "",
        notes: str = "",
    ) -> Optional[dict]:
        """Use the strict evidence-preserving extractor for webpage text fallback."""
        from app.services.llm_client import llm_service

        try:
            source_parts = [f"WEBPAGE CONTENT:\n{content[:8000]}"]
            if notes:
                source_parts.append(f"ADDITIONAL NOTES FROM USER:\n{notes[:2000]}")
            extraction = await llm_service.extract_recipe(
                source_url=url,
                content="\n\n".join(source_parts),
                location=location or "Guam",
            )
            if not extraction.success or not extraction.recipe:
                return None

            recipe = extraction.recipe
            title = str(recipe.get("title") or "").lower().strip()
            placeholder_titles = {
                "recipe title",
                "untitled",
                "recipe",
                "title",
                "no title",
                "unknown",
            }
            if title in placeholder_titles:
                print(f"⚠️ AI returned placeholder title: '{recipe.get('title')}' - rejecting")
                return None

            print(
                f"✅ AI extracted {len(recipe.get('components') or [])} component(s) "
                f"with {len(recipe.get('ingredients') or [])} ingredients and "
                f"{len(recipe.get('steps') or [])} steps"
            )
            return recipe
        except Exception as e:
            print(f"❌ AI extraction error: {e}")
            return None


# Singleton instance
website_service = WebsiteService()
