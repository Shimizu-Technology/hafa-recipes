"""Offer amounts from a recipe page linked in a post, without ever applying them.

A page that is a different dish (pilaf for a risotto post, a glaze for a
marinade) can still share ingredient names, so nothing here writes a source
amount. Matches become ``siteSuggestion`` entries the user may tap to use.
"""

from __future__ import annotations

import asyncio
import logging
import re
from collections import Counter
from urllib.parse import urlparse

from pydantic import ValidationError

from app.recipe_estimates import SiteSuggestion, drop_site_suggestions, has_source_quantity
from app.services.website import WebsiteService

logger = logging.getLogger(__name__)

LINKED_SITE_TIMEOUT_SECONDS = 8.0
MAX_INSPECTED_URLS = 8
MAX_PAGE_INGREDIENT_LINES = 200
MAX_PAGE_LINE_CHARS = 300

_URL_RE = re.compile(r"https?://[^\s<>\"'\[\]]+", re.I)
_WWW_RE = re.compile(r"(?<![\w.:/@-])www\.[a-z0-9-]+(?:\.[a-z0-9-]+)+(?:/[^\s<>\"'\[\]]*)?", re.I)
_NOTES_SECTION = re.compile(r"(?:\n\n|\A)ADDITIONAL NOTES FROM USER:", re.S)
_SPOKEN_SECTION = re.compile(r"SPOKEN CONTENT \(.*?(?=\n\nADDITIONAL NOTES FROM USER:|\Z)", re.S)

# Social feeds, link-in-bio pages, shops and tip jars never hold the recipe.
_NON_RECIPE_DOMAINS = frozenset({
    "tiktok.com", "instagram.com", "instagr.am", "youtube.com", "youtu.be", "facebook.com",
    "fb.com", "fb.watch", "twitter.com", "x.com", "threads.net", "pinterest.com", "pin.it",
    "snapchat.com", "reddit.com", "twitch.tv", "spotify.com", "music.apple.com", "discord.gg",
    "t.me", "wa.me", "linkedin.com", "bsky.app", "linktr.ee", "linktree.com", "beacons.ai",
    "bio.site", "bio.link", "linkin.bio", "later.com", "stan.store", "taplink.cc", "lnk.bio",
    "carrd.co", "solo.to", "allmylinks.com", "msha.ke", "komi.io", "bento.me", "amazon.com",
    "amazon.co.uk", "amazon.ca", "amzn.to", "a.co", "shopltk.com", "liketk.it", "rstyle.me",
    "shopmy.us", "etsy.com", "walmart.com", "target.com", "ebay.com", "temu.com",
    "patreon.com", "ko-fi.com", "buymeacoffee.com", "venmo.com", "paypal.com", "cash.app",
    "gumroad.com",
})
_NON_RECIPE_PATH_SEGMENTS = frozenset({
    "shop", "store", "merch", "cart", "checkout", "product", "products", "dp", "affiliate",
    "link-in-bio", "linkinbio", "bio", "links", "subscribe", "newsletter", "about", "login",
})

# Words that describe preparation, not which ingredient it is.
_DESCRIPTORS = frozenset({
    "a", "an", "the", "of", "fresh", "freshly", "chopped", "minced", "diced", "sliced", "finely",
    "roughly", "thinly", "coarsely", "large", "small", "medium", "peeled", "crushed", "grated",
    "shredded", "softened", "melted", "divided", "optional", "about",
})
_GENERIC_COMPONENTS = frozenset({
    frozenset(), frozenset({"main"}), frozenset({"main", "dish"}), frozenset({"ingredient"}),
    frozenset({"recipe"}),
})
# Words that change what an amount measures: a cup of cooked rice is not a cup of rice.
_FORM_WORDS = frozenset({"cooked", "uncooked", "raw", "dry", "dried"})


def _site_domain(url: str) -> str | None:
    try:
        host = (urlparse(url).hostname or "").lower().rstrip(".")
    except ValueError:
        return None
    host = host.removeprefix("www.").removeprefix("m.")
    return host or None


def _is_non_recipe_url(url: str) -> bool:
    try:
        parsed = urlparse(url)
    except ValueError:
        return True
    host = _site_domain(url)
    if not host or any(host == d or host.endswith(f".{d}") for d in _NON_RECIPE_DOMAINS):
        return True
    segments = [segment.lower() for segment in parsed.path.split("/") if segment]
    # A bare homepage is a creator's site, not this recipe.
    return not segments or any(segment in _NON_RECIPE_PATH_SEGMENTS for segment in segments)


def recipe_link(post_text: str | None) -> str | None:
    """Return the first link in the caption that could be a recipe page.

    Spoken audio and the user's additional notes never trigger a fetch.
    """
    if not post_text:
        return None
    # The user's own notes come last, so a link there is theirs, not the post's.
    notes = _NOTES_SECTION.search(post_text)
    text = _SPOKEN_SECTION.sub("", post_text[: notes.start()] if notes else post_text)
    found = [(m.start(), m.group(0)) for m in _URL_RE.finditer(text)]
    found += [(m.start(), f"https://{m.group(0)}") for m in _WWW_RE.finditer(text)]
    for _, raw in sorted(found)[:MAX_INSPECTED_URLS]:
        url = raw.rstrip(".,;:!?'\"’”)]}>…")
        if not _is_non_recipe_url(url):
            return url
    return None


def _singular(token: str) -> str:
    if len(token) <= 3 or token.endswith("ss"):
        return token
    if token.endswith("ies"):
        return token[:-3] + "y"
    if token.endswith(("oes", "ches", "shes", "xes")):
        return token[:-2]
    return token[:-1] if token.endswith("s") else token


def _ingredient_key(name: str, context: str = "") -> tuple[frozenset[str], frozenset[str]]:
    """Return (identity words, measurement-form words) for conservative comparison."""
    # `\([^)]*\)` backtracks badly on a long run of "(". The page-line cap in
    # `page_components` keeps every name short, which is what makes it safe.
    head = re.sub(r"\([^)]*\)", " ", name.lower()).split(",")[0]
    words = {_singular(word) for word in re.findall(r"[a-z]+", head)}
    forms = frozenset(re.findall(r"[a-z]+", f"{name} {context}".lower())) & _FORM_WORDS
    return frozenset(words - _DESCRIPTORS - _FORM_WORDS), forms


def _component_key(name: object) -> frozenset[str]:
    words = re.findall(r"[a-z]+", str(name or "").lower())
    return frozenset(_singular(word) for word in words if word not in {"for", "the", "a", "an"})


def _component_pairs(ours: list[dict], page: list[dict]) -> list[tuple[dict, dict]]:
    """Pair components by name; unpaired components get no suggestions.

    Two lone components pair only when one of them is unnamed or generic, so a
    lone "Glaze" never borrows amounts from a lone "Marinade".
    """
    if len(ours) == 1 and len(page) == 1 and (
        _component_key(ours[0].get("name")) in _GENERIC_COMPONENTS
        or _component_key(page[0].get("name")) in _GENERIC_COMPONENTS
    ):
        return [(ours[0], page[0])]
    by_name: dict[frozenset[str], list[dict]] = {}
    for component in page:
        by_name.setdefault(_component_key(component.get("name")), []).append(component)
    ours_by_name = Counter(_component_key(component.get("name")) for component in ours)
    pairs = []
    for component in ours:
        key = _component_key(component.get("name"))
        if key in _GENERIC_COMPONENTS or ours_by_name[key] != 1:
            continue
        matches = by_name.get(key, [])
        if len(matches) == 1:
            pairs.append((component, matches[0]))
    return pairs


def page_components(html: str, url: str) -> list[dict]:
    """Read ingredient lines from recipe markup only; no AI call reads the page.

    CPU-bound on large pages: callers run it off the event loop. Line length is
    capped, and a page with more lines than the cap, or any line longer than
    it, offers nothing: truncating could drop a word like "cooked" or hide a
    duplicate that makes a name ambiguous, and no single recipe lists that many
    ingredients or writes one that long.
    """
    groups = WebsiteService._extract_ingredient_groups_from_html(html)
    if groups:
        lines_by_group = [(group.get("name") or "", group.get("ingredients") or []) for group in groups]
    else:
        jsonld = WebsiteService._extract_jsonld_recipe(html, url) or {}
        lines = jsonld.get("recipeIngredient")
        lines_by_group = [("", lines if isinstance(lines, list) else [])]
    groups_lines = [
        (name, [line for line in lines if isinstance(line, str) and line.strip()])
        for name, lines in lines_by_group
    ]
    if sum(len(lines) for _, lines in groups_lines) > MAX_PAGE_INGREDIENT_LINES:
        return []
    if any(len(line) > MAX_PAGE_LINE_CHARS for _, lines in groups_lines for line in lines):
        return []
    return [
        {
            "name": str(name)[:MAX_PAGE_LINE_CHARS],
            "ingredients": [
                WebsiteService._parse_ingredient_string(line) for line in lines
            ],
        }
        for name, lines in groups_lines
    ]


def offer_site_suggestions(recipe: dict, components: list[dict], site: str) -> int:
    """Attach page amounts to blank ingredients with one unambiguous same-name match.

    Every suggestion is computed first and applied together, so a failure
    partway through leaves the recipe untouched.
    """
    planned: list[tuple[dict, dict]] = []
    ours = [c for c in recipe.get("components") or [] if isinstance(c, dict)]
    for component, page_component in _component_pairs(ours, components):
        page_index: dict[tuple, list[dict]] = {}
        for line in page_component.get("ingredients") or []:
            key = _ingredient_key(str(line.get("name") or ""), str(line.get("original") or ""))
            if key[0]:
                page_index.setdefault(key, []).append(line)
        ingredients = [i for i in component.get("ingredients") or [] if isinstance(i, dict)]
        keys = [
            _ingredient_key(str(i.get("name") or ""), str(i.get("notes") or "")) for i in ingredients
        ]
        repeats = Counter(keys)
        for ingredient, key in zip(ingredients, keys):
            if has_source_quantity(ingredient) or not key[0] or repeats[key] != 1:
                continue
            matches = page_index.get(key, [])
            if len(matches) != 1:
                continue
            try:
                suggestion = SiteSuggestion(
                    quantity=str(matches[0].get("quantity") or ""),
                    unit=str(matches[0].get("unit") or "").strip() or None,
                    site=site,
                )
            except ValidationError:
                continue  # A range or "to taste" on the page is not one amount.
            planned.append((ingredient, suggestion.model_dump()))
    for ingredient, suggestion in planned:
        ingredient["siteSuggestion"] = suggestion
    if planned:
        # Released clients read the flat list; keep both views identical.
        recipe["ingredients"] = [i for c in ours for i in c.get("ingredients") or []]
    return len(planned)


async def _read_linked_page(url: str) -> tuple[str, list[dict]] | None:
    html, final_url = await WebsiteService.fetch_linked_page(url)
    site = _site_domain(final_url)
    if not site or _is_non_recipe_url(final_url):
        return None
    # Parse in a worker thread so the deadline can fire during a slow parse.
    return site, await asyncio.to_thread(page_components, html, final_url)


async def add_linked_site_suggestions(recipe: dict | None, post_text: str | None) -> int:
    """Read the one recipe page the post links to and offer its amounts for blanks."""
    if not recipe:
        return 0
    drop_site_suggestions(recipe)  # Only a fetched page may supply one.
    blanks = [
        ingredient
        for component in recipe.get("components") or []
        if isinstance(component, dict)
        for ingredient in component.get("ingredients") or []
        if isinstance(ingredient, dict) and str(ingredient.get("name") or "").strip()
        and not has_source_quantity(ingredient)
    ]
    url = recipe_link(post_text) if blanks else None
    if not url:
        return 0
    try:
        page = await asyncio.wait_for(_read_linked_page(url), timeout=LINKED_SITE_TIMEOUT_SECONDS)
        return offer_site_suggestions(recipe, page[1], page[0]) if page else 0
    except Exception as exc:  # A linked page is optional; the import never fails on it.
        logger.info("Linked recipe page skipped: %s", type(exc).__name__)
        return 0
