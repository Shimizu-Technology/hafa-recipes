"""Precision-first linked recipe site discovery, matching, and gap-filling.

Reuses ``WebsiteService.fetch_public_html`` (and its SSRF, redirect, timeout,
and response-size guards) so linked recipe pages never bypass outbound safety
or fan out into unbounded fetches.
"""

from __future__ import annotations

import ipaddress
import json
import re
from dataclasses import dataclass
from typing import Any, Callable
from urllib.parse import urlparse

from bs4 import BeautifulSoup

from app.recipe_estimates import has_source_quantity
from app.security import _hostname_is_blocked
from app.services.website import WebsiteService

MAX_INSPECTED_URLS = 8
MAX_LINKED_SITE_FETCH_ATTEMPTS = 3
MAX_LINKED_SITE_TEXT_CHARS = 8_000

_SCHEME_URL_RE = re.compile(r"[a-zA-Z][a-zA-Z0-9+.-]*://[^\s<>\"'\[\]]+")
_WWW_URL_RE = re.compile(
    r"(?<![a-zA-Z0-9+.:/@-])www\.[a-zA-Z0-9-]+(?:\.[a-zA-Z0-9-]+)+(?:/[^\s<>\"'\[\]]*)?",
    re.IGNORECASE,
)
_MENTION_RE = re.compile(r"(?<!\w)@[a-zA-Z0-9._-]+")
_PUBLIC_DOMAIN_RE = re.compile(
    r"^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)+$"
)

# Social platforms, link-in-bio aggregators, storefronts, and affiliate hosts
# that must never inject recipe amounts.
_NON_RECIPE_DOMAINS = frozenset(
    {
        # Social / video / audio platforms
        "tiktok.com",
        "instagram.com",
        "instagr.am",
        "youtube.com",
        "youtu.be",
        "facebook.com",
        "fb.com",
        "fb.watch",
        "twitter.com",
        "x.com",
        "threads.net",
        "pinterest.com",
        "pin.it",
        "snapchat.com",
        "reddit.com",
        "twitch.tv",
        "spotify.com",
        "music.apple.com",
        "soundcloud.com",
        "discord.gg",
        "discord.com",
        "t.me",
        "telegram.me",
        "wa.me",
        "whatsapp.com",
        "linkedin.com",
        "bsky.app",
        # Link-in-bio and link aggregators
        "linktr.ee",
        "linktree.com",
        "linktr.io",
        "beacons.ai",
        "bio.site",
        "bio.link",
        "linkin.bio",
        "later.com",
        "hoo.be",
        "stan.store",
        "koji.to",
        "withkoji.com",
        "milkshake.app",
        "campsite.bio",
        "taplink.cc",
        "snipfeed.co",
        "lnk.bio",
        "carrd.co",
        "solo.to",
        "allmylinks.com",
        "msha.ke",
        "znap.link",
        "komi.io",
        "zaap.bio",
        "direct.me",
        "liinks.co",
        "linkr.bio",
        "shor.by",
        "bento.me",
        "flowcode.com",
        "url.bio",
        "my.bio",
        "tap.bio",
        "linkpop.com",
        "myle.link",
        # Shops, marketplaces, affiliates, tip jars
        "amazon.com",
        "amazon.co.uk",
        "amazon.ca",
        "amzn.to",
        "amzn.com",
        "a.co",
        "shopltk.com",
        "liketk.it",
        "ltkt.it",
        "rstyle.me",
        "shopmy.us",
        "go.magik.ly",
        "howl.me",
        "shop-links.co",
        "shop.app",
        "etsy.com",
        "walmart.com",
        "target.com",
        "ebay.com",
        "temu.com",
        "shein.com",
        "aliexpress.com",
        "patreon.com",
        "ko-fi.com",
        "buymeacoffee.com",
        "venmo.com",
        "paypal.com",
        "cash.app",
        "gumroad.com",
        "thriftbooks.com",
        "bookshop.org",
        "mavely.app.link",
    }
)

_NON_RECIPE_PATH_SEGMENTS = frozenset(
    {
        "shop",
        "store",
        "merch",
        "cart",
        "checkout",
        "product",
        "products",
        "dp",
        "gp",
        "affiliate",
        "affiliates",
        "link-in-bio",
        "linkinbio",
        "bio",
        "links",
        "subscribe",
        "newsletter",
        "contact",
        "about",
        "privacy",
        "terms",
        "login",
        "signup",
        "sign-up",
        "account",
    }
)

_NON_RECIPE_SCHEMA_TYPES = frozenset(
    {"Product", "Offer", "Store", "ProfilePage", "CollectionPage", "ItemList", "CheckoutPage"}
)

_PLACEHOLDER_TITLES = frozenset(
    {
        "",
        "recipe",
        "untitled",
        "untitled recipe",
        "recipe title",
        "home",
        "links",
        "shop",
        "store",
        "blog",
        "index",
        "page not found",
        "404",
        "unknown",
    }
)

_TITLE_STOPWORDS = frozenset(
    {
        "a",
        "an",
        "the",
        "and",
        "or",
        "for",
        "with",
        "in",
        "on",
        "of",
        "to",
        "my",
        "our",
        "your",
        "this",
        "that",
        "these",
        "those",
        "how",
        "make",
        "making",
        "made",
        "from",
        "at",
        "by",
        "is",
        "are",
        "it",
        "its",
        "so",
        "super",
        "really",
        "very",
        "just",
        "all",
        "only",
        "recipe",
        "easy",
        "best",
        "quick",
        "simple",
        "homemade",
        "delicious",
        "tasty",
        "yummy",
        "amazing",
        "ultimate",
        "perfect",
        "favorite",
        "favourite",
        "weeknight",
        "dinner",
        "lunch",
        "breakfast",
        "snack",
        "dessert",
        "meal",
        "food",
        "dish",
        "cooking",
        "cook",
        "kitchen",
        "viral",
        "tiktok",
        "reel",
        "instagram",
        "video",
        "link",
        "bio",
        "full",
        "blog",
        "website",
        "page",
        "check",
        "out",
        "here",
        "watch",
        "try",
        "minute",
        "min",
        "one",
        "pan",
        "pot",
        "skillet",
        "sheet",
        "style",
        "inspired",
        "classic",
        "crispy",
        "creamy",
        "spicy",
        "sweet",
        "savory",
        "fresh",
        "healthy",
        "high",
        "protein",
        "low",
        "carb",
        "gluten",
        "free",
        "vegan",
        "vegetarian",
        "dairy",
        "baked",
        "fried",
        "roasted",
        "grilled",
        "steamed",
        "boiled",
        "slow",
        "cooker",
        "air",
        "fryer",
        "instant",
    }
)

_BROAD_SINGLE_FOOD_WORDS = frozenset(
    {
        "chicken",
        "beef",
        "pork",
        "fish",
        "shrimp",
        "salmon",
        "rice",
        "pasta",
        "noodle",
        "salad",
        "soup",
        "cake",
        "bread",
        "cookie",
        "sauce",
        "dip",
        "bowl",
        "taco",
        "egg",
        "potato",
        "cheese",
        "chocolate",
        "steak",
        "tofu",
        "curry",
        "pizza",
        "stew",
        "chili",
    }
)

_PANTRY_STAPLE_INGREDIENTS = frozenset(
    {
        "salt",
        "water",
        "pepper",
        "black pepper",
        "oil",
        "olive oil",
        "vegetable oil",
        "canola oil",
        "cooking oil",
        "neutral oil",
        "butter",
        "sugar",
        "ice",
    }
)

_INGREDIENT_MODIFIER_TOKENS = frozenset(
    {
        "melted",
        "unsalted",
        "salted",
        "cold",
        "warm",
        "hot",
        "softened",
        "chilled",
        "room",
        "temperature",
        "ice",
        "iced",
        "boiling",
        "frozen",
        "thawed",
        "cooked",
        "uncooked",
        "raw",
        "fresh",
        "freshly",
        "ripe",
        "grated",
        "chopped",
        "minced",
        "diced",
        "sliced",
        "crushed",
        "shredded",
        "cubed",
        "mashed",
        "beaten",
        "whisked",
        "peeled",
        "unpeeled",
        "deveined",
        "trimmed",
        "rinsed",
        "drained",
        "toasted",
        "roasted",
        "grilled",
        "baked",
        "dried",
        "dry",
        "canned",
        "ground",
        "cracked",
        "flaked",
        "pitted",
        "seeded",
        "halved",
        "quartered",
        "boneless",
        "skinless",
        "divided",
        "packed",
        "sifted",
        "granulated",
        "unbleached",
        "all",
        "purpose",
        "whole",
        "extra",
        "virgin",
        "pure",
        "organic",
        "plain",
        "kosher",
        "sea",
        "table",
        "coarse",
        "coarsely",
        "fine",
        "finely",
        "thin",
        "thinly",
        "roughly",
        "lightly",
        "large",
        "medium",
        "small",
        "firm",
        "soft",
        "light",
        "dark",
        "low",
        "sodium",
        "reduced",
        "for",
        "garnish",
        "to",
        "taste",
        "optional",
        "of",
        "the",
        "a",
        "an",
    }
)

_SINGULAR_OVERRIDES = {
    "leaves": "leaf",
    "halves": "half",
    "tomatoes": "tomato",
    "potatoes": "potato",
}

_MEASUREMENT_LINE_RE = re.compile(
    r"^(?:[-*•▪▢□]\s*)?(?:\d+(?:[\s./-]\d+)?|[\u00bc\u00bd\u00be\u2153\u2154\u215b])\s*"
    r"(?:cups?|tbsp\.?|tsp\.?|tablespoons?|teaspoons?|ounces?|oz\.?|pounds?|lbs?\.?|"
    r"grams?|g\b|kg\b|ml\b|liters?|l\b|cloves?|cans?|packages?|pkgs?\.?|packets?|"
    r"bunches?|sprigs?|slices?|pieces?|sticks?|pinch(?:es)?|dash(?:es)?|stalks?|heads?|fillets?)\b",
    re.IGNORECASE,
)


@dataclass(frozen=True)
class LinkedSiteCandidate:
    """Validated recipe evidence recovered from a public linked recipe page."""

    url: str
    final_url: str
    domain: str
    title: str
    ingredients: list[dict[str, Any]]
    steps: list[str]
    source_text: str
    has_jsonld: bool


def normalize_public_domain(raw: str | None) -> str | None:
    """Return a clean, bounded public hostname suitable for private review provenance."""

    if not isinstance(raw, str):
        return None
    text = raw.strip()
    if not text:
        return None
    if "://" in text:
        parsed = urlparse(text)
        host = (parsed.hostname or "").strip().lower().rstrip(".")
    else:
        if any(ch in text for ch in "/\\?#@ \t\r\n:"):
            return None
        host = text.lower().rstrip(".")
    if host.startswith("www."):
        host = host[4:]
    if not host or len(host) > 253 or _hostname_is_blocked(host):
        return None
    try:
        ipaddress.ip_address(host)
        return None
    except ValueError:
        pass
    if not _PUBLIC_DOMAIN_RE.fullmatch(host):
        return None
    return host


def _host_matches_domain(host: str, domain: str) -> bool:
    return host == domain or host.endswith(f".{domain}")


def is_non_recipe_url(url: str) -> bool:
    """Return True when a URL points to a social feed, link-in-bio, shop, or bare homepage."""

    parsed = urlparse(url.strip())
    scheme = parsed.scheme.lower()
    if scheme not in {"http", "https"}:
        # Leave non-HTTP schemes for assert_public_http_url so they are explicitly rejected.
        return False
    host = (parsed.hostname or "").strip().lower().rstrip(".")
    if not host:
        return True
    normalized_host = host[4:] if host.startswith("www.") else host
    if normalized_host.startswith("m."):
        normalized_host = normalized_host[2:]
    if any(_host_matches_domain(normalized_host, blocked) for blocked in _NON_RECIPE_DOMAINS):
        return True

    path_segments = [seg.lower() for seg in parsed.path.split("/") if seg]
    if not path_segments and not parsed.query:
        return True
    if any(seg in _NON_RECIPE_PATH_SEGMENTS for seg in path_segments):
        return True
    return False


def _clean_extracted_url(raw: str) -> str:
    cleaned = raw.strip()
    while cleaned and cleaned[-1] in ".,;:!?'\"’”›»…>]}":
        cleaned = cleaned[:-1]
    while cleaned.endswith(")") and cleaned.count(")") > cleaned.count("("):
        cleaned = cleaned[:-1]
    return cleaned


def extract_recipe_link_candidates(
    description: str | None,
    title: str | None = None,
) -> list[str]:
    """Extract a bounded, deduplicated list of candidate recipe URLs from post text."""

    seen: set[str] = set()
    candidates: list[str] = []
    inspected = 0

    for text in (description, title):
        if not isinstance(text, str) or not text.strip():
            continue
        matches: list[tuple[int, str]] = [
            (match.start(), match.group(0)) for match in _SCHEME_URL_RE.finditer(text)
        ]
        for match in _WWW_URL_RE.finditer(text):
            matches.append((match.start(), f"https://{match.group(0)}"))
        matches.sort(key=lambda item: item[0])

        for _, raw in matches:
            if inspected >= MAX_INSPECTED_URLS:
                return candidates
            cleaned = _clean_extracted_url(raw)
            if not cleaned or cleaned in seen:
                continue
            seen.add(cleaned)
            inspected += 1
            if is_non_recipe_url(cleaned):
                continue
            candidates.append(cleaned)
            if len(candidates) >= MAX_LINKED_SITE_FETCH_ATTEMPTS:
                return candidates

    return candidates


def _normalize_text(value: str) -> str:
    return re.sub(r"[^a-z0-9]+", " ", value.lower()).strip()


def _singularize_token(token: str) -> str:
    if token in _SINGULAR_OVERRIDES:
        return _SINGULAR_OVERRIDES[token]
    if len(token) > 4 and token.endswith("ies"):
        return token[:-3] + "y"
    if len(token) > 3 and token.endswith(("ches", "shes", "xes", "zes", "oes")):
        return token[:-2]
    if len(token) > 3 and token.endswith("s") and not token.endswith(("ss", "us", "is")):
        return token[:-1]
    return token


def _strip_urls_and_mentions(text: str | None) -> str:
    if not isinstance(text, str) or not text:
        return ""
    stripped = _SCHEME_URL_RE.sub(" ", text)
    stripped = _WWW_URL_RE.sub(" ", stripped)
    stripped = _MENTION_RE.sub(" ", stripped)
    return stripped


def _dish_tokens(text: str | None) -> set[str]:
    cleaned = _normalize_text(_strip_urls_and_mentions(text))
    tokens: set[str] = set()
    for raw in cleaned.split():
        if raw.isdigit() or len(raw) < 2:
            continue
        singular = _singularize_token(raw)
        if singular in _TITLE_STOPWORDS or raw in _TITLE_STOPWORDS:
            continue
        tokens.add(singular)
    return tokens


def _ingredient_tokens(name: str) -> tuple[str, ...]:
    return tuple(_singularize_token(tok) for tok in _normalize_text(name).split() if tok)


def _core_ingredient_tokens(name: str) -> tuple[str, ...]:
    tokens = _ingredient_tokens(name)
    core = tuple(tok for tok in tokens if tok not in _INGREDIENT_MODIFIER_TOKENS)
    return core or tokens


def _is_pantry_staple(name: str) -> bool:
    core = " ".join(_core_ingredient_tokens(name))
    return core in _PANTRY_STAPLE_INGREDIENTS


def ingredients_match(left: str, right: str) -> bool:
    """Match two ingredient names conservatively without confusing distinct items."""

    left_tokens = _ingredient_tokens(left)
    right_tokens = _ingredient_tokens(right)
    if not left_tokens or not right_tokens:
        return False
    if left_tokens == right_tokens:
        return True

    # Allow modifier-only differences (e.g. "unsalted butter" vs "butter").
    left_width = len(left_tokens)
    right_width = len(right_tokens)
    if right_width <= left_width:
        for idx in range(left_width - right_width + 1):
            if left_tokens[idx : idx + right_width] == right_tokens:
                extra = left_tokens[:idx] + left_tokens[idx + right_width :]
                if all(tok in _INGREDIENT_MODIFIER_TOKENS for tok in extra):
                    return True
    if left_width <= right_width:
        for idx in range(right_width - left_width + 1):
            if right_tokens[idx : idx + left_width] == left_tokens:
                extra = right_tokens[:idx] + right_tokens[idx + left_width :]
                if all(tok in _INGREDIENT_MODIFIER_TOKENS for tok in extra):
                    return True

    # Also match when both have identical non-modifier core tokens
    # (e.g. "fresh minced garlic" vs "garlic, peeled").
    left_core = _core_ingredient_tokens(left)
    right_core = _core_ingredient_tokens(right)
    return bool(left_core and left_core == right_core)


def _has_non_recipe_jsonld_type(html: str) -> bool:
    """Reject pages whose structured data explicitly identifies a shop, product, or profile."""

    try:
        soup = BeautifulSoup(html, "lxml")
    except Exception:
        return False
    saw_non_recipe = False
    for script in soup.find_all("script", type="application/ld+json"):
        if not script.string:
            continue
        try:
            payload = json.loads(script.string)
        except json.JSONDecodeError:
            continue
        stack = [payload]
        while stack:
            item = stack.pop()
            if isinstance(item, list):
                stack.extend(item)
            elif isinstance(item, dict):
                if isinstance(item.get("@graph"), list):
                    stack.extend(item["@graph"])
                raw_type = item.get("@type")
                types = raw_type if isinstance(raw_type, list) else [raw_type]
                for item_type in types:
                    if item_type == "Recipe":
                        return False
                    if item_type in _NON_RECIPE_SCHEMA_TYPES:
                        saw_non_recipe = True
    return saw_non_recipe


def _extract_html_title(html: str, main_content: str) -> str:
    for line in main_content.splitlines():
        if line.startswith("TITLE:"):
            candidate = line.removeprefix("TITLE:").strip()
            if candidate:
                return candidate
    try:
        soup = BeautifulSoup(html, "lxml")
        h1 = soup.find("h1")
        if h1:
            text = h1.get_text(" ", strip=True)
            if text:
                return text
        title_tag = soup.find("title")
        if title_tag:
            text = title_tag.get_text(" ", strip=True)
            # Strip trailing " | Site Name" or " - Site Name".
            text = re.split(r"\s+[|–—-]\s+", text, maxsplit=1)[0].strip()
            if text:
                return text
    except Exception:
        pass
    return ""


def _extract_html_ingredients(html: str, main_content: str) -> list[dict[str, Any]]:
    """Deterministically parse ingredient lines from HTML lists or extracted text."""

    raw_lines: list[str] = []
    try:
        soup = BeautifulSoup(html, "lxml")
        for tag in soup.find_all(["script", "style", "nav", "footer", "header", "aside"]):
            tag.decompose()
        for lst in soup.find_all(["ul", "ol"], class_=re.compile(r"ingredient", re.I)):
            for li in lst.find_all("li"):
                text = " ".join(li.get_text(" ", strip=True).split())
                if text:
                    raw_lines.append(text)
    except Exception:
        pass

    if not raw_lines:
        in_ingredients = False
        for line in main_content.splitlines():
            stripped = line.strip()
            upper = stripped.upper()
            if upper.startswith("INGREDIENTS:"):
                in_ingredients = True
                rest = stripped.split(":", 1)[1].strip()
                if rest:
                    raw_lines.append(rest)
                continue
            if in_ingredients:
                if upper.startswith(("INSTRUCTIONS:", "DIRECTIONS:", "STEPS:", "SERVINGS:", "NOTES:")):
                    in_ingredients = False
                    continue
                if stripped:
                    raw_lines.append(stripped)

    if not raw_lines:
        for line in main_content.splitlines():
            stripped = line.strip()
            if _MEASUREMENT_LINE_RE.match(stripped):
                raw_lines.append(re.sub(r"^[-*•▪▢□]\s*", "", stripped))

    parsed: list[dict[str, Any]] = []
    for line in raw_lines[:80]:
        cleaned = re.sub(r"^[-*•▪▢□]\s*", "", line).strip()
        if not cleaned or len(cleaned) > 200:
            continue
        item = WebsiteService._parse_ingredient_string(cleaned)
        if str(item.get("name") or "").strip():
            parsed.append(item)
    return parsed


def _format_jsonld_source_text(site_recipe: dict[str, Any]) -> str:
    parts: list[str] = []
    title = str(site_recipe.get("title") or "").strip()
    if title:
        parts.append(f"TITLE: {title}")
    if site_recipe.get("servings"):
        parts.append(f"SERVINGS: {site_recipe['servings']}")
    times = site_recipe.get("times") or {}
    time_bits = [f"{k}: {v}" for k, v in times.items() if v]
    if time_bits:
        parts.append("TIMES: " + ", ".join(time_bits))

    components = site_recipe.get("components") or []
    ingredient_lines: list[str] = []
    step_lines: list[str] = []
    for component in components:
        comp_name = str(component.get("name") or "").strip()
        if comp_name and len(components) > 1:
            ingredient_lines.append(f"[{comp_name}]")
        for ing in component.get("ingredients") or []:
            original = str(ing.get("original") or "").strip()
            if original:
                ingredient_lines.append(f"- {original}")
            else:
                pieces = [
                    str(ing.get("quantity") or "").strip(),
                    str(ing.get("unit") or "").strip(),
                    str(ing.get("name") or "").strip(),
                ]
                line = " ".join(piece for piece in pieces if piece)
                if line:
                    ingredient_lines.append(f"- {line}")
        for step in component.get("steps") or []:
            step_text = str(step).strip()
            if step_text:
                step_lines.append(step_text)

    if ingredient_lines:
        parts.append("INGREDIENTS:\n" + "\n".join(ingredient_lines))
    if step_lines:
        numbered = "\n".join(f"{idx}. {step}" for idx, step in enumerate(step_lines, start=1))
        parts.append("INSTRUCTIONS:\n" + numbered)
    return "\n\n".join(parts)[:MAX_LINKED_SITE_TEXT_CHARS]


def parse_linked_site_html(
    html: str,
    *,
    url: str,
    final_url: str,
    has_actionable_evidence: Callable[[str], bool],
) -> LinkedSiteCandidate | None:
    """Parse structured recipe evidence from fetched HTML without making LLM calls."""

    if is_non_recipe_url(final_url):
        return None
    domain = normalize_public_domain(final_url)
    if not domain:
        return None

    jsonld = WebsiteService._extract_jsonld_recipe(html, final_url)
    if jsonld:
        ingredient_groups = WebsiteService._extract_ingredient_groups_from_html(html)
        site_recipe = WebsiteService._convert_jsonld_to_recipe(
            jsonld, final_url, "", "", ingredient_groups
        )
        title = str(site_recipe.get("title") or "").strip()
        ingredients: list[dict[str, Any]] = []
        for component in site_recipe.get("components") or []:
            ingredients.extend(
                ing
                for ing in (component.get("ingredients") or [])
                if isinstance(ing, dict) and str(ing.get("name") or "").strip()
            )
        if not ingredients:
            ingredients = [
                ing
                for ing in (site_recipe.get("ingredients") or [])
                if isinstance(ing, dict) and str(ing.get("name") or "").strip()
            ]
        steps = [str(step).strip() for step in (site_recipe.get("steps") or []) if str(step).strip()]
        has_any_amount = any(has_source_quantity(ing) for ing in ingredients)
        if title.lower() not in _PLACEHOLDER_TITLES and ingredients and has_any_amount and (steps or len(ingredients) >= 2):
            return LinkedSiteCandidate(
                url=url,
                final_url=final_url,
                domain=domain,
                title=title,
                ingredients=ingredients,
                steps=steps,
                source_text=_format_jsonld_source_text(site_recipe),
                has_jsonld=True,
            )

    if _has_non_recipe_jsonld_type(html):
        return None

    main_content = WebsiteService._extract_main_content(html)
    if not main_content or len(main_content.strip()) < 100:
        return None
    if not has_actionable_evidence(main_content):
        return None

    title = _extract_html_title(html, main_content)
    if title.lower() in _PLACEHOLDER_TITLES:
        return None
    ingredients = _extract_html_ingredients(html, main_content)
    if len(ingredients) < 2 or not any(has_source_quantity(ing) for ing in ingredients):
        return None

    return LinkedSiteCandidate(
        url=url,
        final_url=final_url,
        domain=domain,
        title=title,
        ingredients=ingredients,
        steps=[],
        source_text=main_content[:MAX_LINKED_SITE_TEXT_CHARS],
        has_jsonld=False,
    )


def _draft_ingredient_names(draft_recipe: dict[str, Any] | None) -> list[str]:
    if not isinstance(draft_recipe, dict):
        return []
    names: list[str] = []
    for component in draft_recipe.get("components") or []:
        if not isinstance(component, dict):
            continue
        for ing in component.get("ingredients") or []:
            if isinstance(ing, dict):
                name = str(ing.get("name") or "").strip()
                if name:
                    names.append(name)
    return names


def linked_site_matches_post(
    candidate: LinkedSiteCandidate,
    *,
    post_title: str | None = None,
    post_description: str | None = None,
    post_transcript: str | None = None,
    draft_recipe: dict[str, Any] | None = None,
) -> bool:
    """Conservatively verify that a linked page plausibly describes this post's recipe."""

    if candidate.title.strip().lower() in _PLACEHOLDER_TITLES:
        return False

    draft_title = str((draft_recipe or {}).get("title") or "").strip()
    description_clean = _strip_urls_and_mentions(post_description)
    first_desc_line = next(
        (line.strip() for line in description_clean.splitlines() if line.strip()),
        "",
    )

    post_title_tokens = (
        _dish_tokens(post_title) | _dish_tokens(draft_title) | _dish_tokens(first_desc_line)
    )
    post_text_tokens = (
        post_title_tokens | _dish_tokens(description_clean) | _dish_tokens(post_transcript)
    )
    post_all_words = {
        _singularize_token(tok)
        for tok in _normalize_text(
            " ".join(
                part
                for part in (
                    _strip_urls_and_mentions(post_title),
                    description_clean,
                    post_transcript or "",
                    draft_title,
                )
                if part
            )
        ).split()
    }

    site_title_tokens = _dish_tokens(candidate.title)
    site_ingredient_names = [
        str(ing.get("name") or "").strip()
        for ing in candidate.ingredients
        if str(ing.get("name") or "").strip()
    ]

    # Check A: Recipe title overlap (strip URLs first so a URL slug never self-matches).
    title_match = False
    if len(site_title_tokens) >= 2:
        shared_title = site_title_tokens & post_text_tokens
        if len(shared_title) >= 2 and (len(shared_title) / len(site_title_tokens)) >= 0.5:
            title_match = True
    elif len(site_title_tokens) == 1:
        sole = next(iter(site_title_tokens))
        if len(sole) >= 5 and sole not in _BROAD_SINGLE_FOOD_WORDS:
            if sole in post_title_tokens:
                title_match = True
            elif sole in post_text_tokens:
                # Require at least one non-staple ingredient confirmation when only in body text.
                for name in site_ingredient_names:
                    if _is_pantry_staple(name):
                        continue
                    core = _core_ingredient_tokens(name)
                    if core and all(tok in post_all_words for tok in core):
                        title_match = True
                        break

    if title_match:
        return True

    # Check B: Ingredient-name overlap (non-staple ingredients must carry the match).
    draft_names = _draft_ingredient_names(draft_recipe)
    if draft_names and site_ingredient_names:
        matched_total = 0
        matched_non_staple = 0
        for draft_name in draft_names:
            if any(ingredients_match(draft_name, site_name) for site_name in site_ingredient_names):
                matched_total += 1
                if not _is_pantry_staple(draft_name):
                    matched_non_staple += 1
        if matched_non_staple >= 2 and (
            matched_total >= 3 or (matched_total / len(draft_names)) >= 0.5
        ):
            return True

    # Fallback ingredient overlap against caption/transcript words when no draft exists yet.
    non_staple_site_names = [name for name in site_ingredient_names if not _is_pantry_staple(name)]
    if non_staple_site_names and post_all_words:
        matched_in_post = sum(
            1
            for name in non_staple_site_names
            if (core := _core_ingredient_tokens(name))
            and all(tok in post_all_words for tok in core)
        )
        if matched_in_post >= 3 and (matched_in_post / len(non_staple_site_names)) >= 0.4:
            return True

    return False


def fill_missing_amounts_from_site(
    recipe: dict[str, Any],
    site_ingredients: list[dict[str, Any]],
) -> int:
    """Fill ONLY missing source amounts on ``recipe`` from matched site ingredients.

    Caption-stated and spoken amounts (including explicit flexible quantities
    such as ``to taste``) are never overwritten.
    """

    usable_site = [
        ing
        for ing in site_ingredients
        if isinstance(ing, dict)
        and str(ing.get("name") or "").strip()
        and has_source_quantity(ing)
    ]
    if not usable_site or not isinstance(recipe, dict):
        return 0

    def _find_unique_site_amount(target_name: str) -> tuple[str, str | None] | None:
        target_norm = _normalize_text(target_name)
        exact = [
            ing
            for ing in usable_site
            if _normalize_text(str(ing.get("name") or "")) == target_norm
        ]
        matches = exact or [
            ing
            for ing in usable_site
            if ingredients_match(target_name, str(ing.get("name") or ""))
        ]
        if not matches:
            return None

        resolved: list[tuple[str, str | None]] = []
        for item in matches:
            qty = str(item.get("quantity") or "").strip()
            unit_raw = str(item.get("unit") or "").strip()
            unit = unit_raw or None
            if not qty:
                # Flexible wording may live in name/notes (e.g. "salt to taste").
                combined = " ".join(
                    str(item.get(key) or "") for key in ("name", "unit", "notes")
                ).lower()
                for phrase in ("to taste", "as needed", "as desired", "for garnish", "optional"):
                    if phrase in combined:
                        qty = phrase
                        unit = None
                        break
            if qty:
                resolved.append((qty, unit))
        if not resolved:
            return None

        normalized_set = {(qty.lower(), (unit or "").lower()) for qty, unit in resolved}
        if len(normalized_set) != 1:
            # Ambiguous site entries with conflicting amounts: precision first, skip.
            return None
        return resolved[0]

    filled = 0
    for component in recipe.get("components") or []:
        if not isinstance(component, dict):
            continue
        for ing in component.get("ingredients") or []:
            if not isinstance(ing, dict):
                continue
            name = str(ing.get("name") or "").strip()
            if not name or has_source_quantity(ing):
                continue
            site_amount = _find_unique_site_amount(name)
            if site_amount is None:
                continue
            qty, unit = site_amount
            ing["quantity"] = qty
            ing["unit"] = unit
            if "quantityEstimate" in ing:
                ing["quantityEstimate"] = None
            filled += 1

    # Keep legacy flat ingredients list aligned when present.
    if filled and isinstance(recipe.get("ingredients"), list):
        for ing in recipe["ingredients"]:
            if not isinstance(ing, dict):
                continue
            name = str(ing.get("name") or "").strip()
            if not name or has_source_quantity(ing):
                continue
            site_amount = _find_unique_site_amount(name)
            if site_amount is None:
                continue
            ing["quantity"], ing["unit"] = site_amount
            if "quantityEstimate" in ing:
                ing["quantityEstimate"] = None

    return filled


async def recover_linked_recipe_site(
    *,
    candidates: list[str],
    has_actionable_evidence: Callable[[str], bool],
    post_title: str | None = None,
    post_description: str | None = None,
    post_transcript: str | None = None,
    draft_recipe: dict[str, Any] | None = None,
) -> LinkedSiteCandidate | None:
    """Fetch at most ``MAX_LINKED_SITE_FETCH_ATTEMPTS`` links and return the first safe match."""

    for candidate_url in candidates[:MAX_LINKED_SITE_FETCH_ATTEMPTS]:
        html, final_url, error = await WebsiteService.fetch_public_html(candidate_url)
        if not html or not final_url or error:
            continue
        parsed = parse_linked_site_html(
            html,
            url=candidate_url,
            final_url=final_url,
            has_actionable_evidence=has_actionable_evidence,
        )
        if parsed is None:
            continue
        if linked_site_matches_post(
            parsed,
            post_title=post_title,
            post_description=post_description,
            post_transcript=post_transcript,
            draft_recipe=draft_recipe,
        ):
            return parsed
    return None
