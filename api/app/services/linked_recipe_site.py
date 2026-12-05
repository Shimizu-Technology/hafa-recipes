"""Precision-first linked recipe site discovery, matching, and gap-filling.

Reuses ``WebsiteService.fetch_public_html`` (and its SSRF, redirect, timeout,
and response-size guards) so linked recipe pages never bypass outbound safety
or fan out into unbounded fetches.
"""

from __future__ import annotations

import asyncio
import ipaddress
import json
import logging
import re
import time
from dataclasses import dataclass
from typing import Any, Callable, Sequence
from urllib.parse import urlparse

from bs4 import BeautifulSoup

from app.recipe_estimates import has_source_quantity
from app.security import _hostname_is_blocked
from app.services.website import WebsiteService

logger = logging.getLogger(__name__)

MAX_INSPECTED_URLS = 8
MAX_LINKED_SITE_FETCH_ATTEMPTS = 1
LINKED_SITE_DEADLINE_SECONDS = 12.0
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
        "white pepper",
        "oil",
        "olive oil",
        "vegetable oil",
        "canola oil",
        "cooking oil",
        "neutral oil",
        "avocado oil",
        "sunflower oil",
        "grapeseed oil",
        "butter",
        "sugar",
        "brown sugar",
        "white sugar",
        "powdered sugar",
        "confectioners sugar",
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

# Measurement-altering state tokens intentionally kept OUT of
# ``_INGREDIENT_MODIFIER_TOKENS`` so amounts never transfer across forms whose
# yield/density differ (e.g., cooked vs uncooked/raw/dry rice, dried vs fresh herbs).
_MEASUREMENT_FORM_TOKENS = frozenset({"cooked", "uncooked", "raw", "dry", "dried"})

_UNIT_CANONICAL: dict[str, str] = {
    "tbsp": "tbsp",
    "tbs": "tbsp",
    "tablespoon": "tbsp",
    "tablespoons": "tbsp",
    "tsp": "tsp",
    "teaspoon": "tsp",
    "teaspoons": "tsp",
    "cup": "cup",
    "cups": "cup",
    "lb": "lb",
    "lbs": "lb",
    "pound": "lb",
    "pounds": "lb",
    "oz": "oz",
    "ounce": "oz",
    "ounces": "oz",
    "fl oz": "fl oz",
    "fluid ounce": "fl oz",
    "fluid ounces": "fl oz",
    "g": "g",
    "gram": "g",
    "grams": "g",
    "kg": "kg",
    "kilogram": "kg",
    "kilograms": "kg",
    "ml": "ml",
    "milliliter": "ml",
    "milliliters": "ml",
    "millilitre": "ml",
    "millilitres": "ml",
    "l": "l",
    "liter": "l",
    "liters": "l",
    "litre": "l",
    "litres": "l",
    "pt": "pt",
    "pint": "pt",
    "pints": "pt",
    "qt": "qt",
    "quart": "qt",
    "quarts": "qt",
    "gal": "gal",
    "gallon": "gal",
    "gallons": "gal",
    "clove": "clove",
    "cloves": "clove",
    "can": "can",
    "cans": "can",
    "pkg": "package",
    "package": "package",
    "packages": "package",
    "packet": "package",
    "packets": "package",
    "slice": "slice",
    "slices": "slice",
    "piece": "piece",
    "pieces": "piece",
    "stick": "stick",
    "sticks": "stick",
    "pinch": "pinch",
    "pinches": "pinch",
    "dash": "dash",
    "dashes": "dash",
    "sprig": "sprig",
    "sprigs": "sprig",
    "bunch": "bunch",
    "bunches": "bunch",
    "stalk": "stalk",
    "stalks": "stalk",
    "head": "head",
    "heads": "head",
    "fillet": "fillet",
    "fillets": "fillet",
    "handful": "handful",
    "handfuls": "handful",
}

_SINGULAR_OVERRIDES = {
    "leaves": "leaf",
    "halves": "half",
    "tomatoes": "tomato",
    "potatoes": "potato",
}

_PROTEIN_CANONICAL: dict[str, str] = {
    "chicken": "chicken",
    "poultry": "chicken",
    "turkey": "turkey",
    "duck": "duck",
    "beef": "beef",
    "steak": "beef",
    "sirloin": "beef",
    "ribeye": "beef",
    "brisket": "beef",
    "chuck": "beef",
    "flank": "beef",
    "filet": "beef",
    "tenderloin": "beef",
    "veal": "beef",
    "pork": "pork",
    "ham": "pork",
    "carnitas": "pork",
    "pancetta": "pork",
    "prosciutto": "pork",
    "bacon": "pork",
    "sausage": "sausage",
    "chorizo": "sausage",
    "kielbasa": "sausage",
    "andouille": "sausage",
    "lamb": "lamb",
    "mutton": "lamb",
    "salmon": "salmon",
    "tuna": "tuna",
    "cod": "cod",
    "tilapia": "tilapia",
    "halibut": "halibut",
    "trout": "trout",
    "mahi": "mahi",
    "snapper": "snapper",
    "catfish": "catfish",
    "sardine": "sardine",
    "anchovy": "anchovy",
    "fish": "fish",
    "seafood": "fish",
    "shrimp": "shrimp",
    "prawn": "shrimp",
    "crab": "crab",
    "lobster": "lobster",
    "scallop": "scallop",
    "clam": "clam",
    "mussel": "mussel",
    "oyster": "oyster",
    "squid": "squid",
    "calamari": "squid",
    "octopus": "octopus",
    "tofu": "tofu",
    "tempeh": "tempeh",
    "seitan": "seitan",
    "paneer": "paneer",
    "chickpea": "chickpea",
    "garbanzo": "chickpea",
    "lentil": "lentil",
    "egg": "egg",
}

_FISH_PROTEINS = frozenset(
    {
        "salmon",
        "tuna",
        "cod",
        "tilapia",
        "halibut",
        "trout",
        "mahi",
        "snapper",
        "catfish",
        "sardine",
        "anchovy",
    }
)

_DISH_TYPE_PHRASES: tuple[tuple[tuple[str, ...], str], ...] = (
    (("stir", "fry"), "stir-fry"),
    (("ice", "cream"), "ice-cream"),
    (("mac", "and", "cheese"), "pasta"),
    (("mac", "cheese"), "pasta"),
    (("rice", "noodle"), "noodle"),
    (("lo", "mein"), "noodle"),
    (("chow", "mein"), "noodle"),
    (("pad", "thai"), "noodle"),
    (("french", "toast"), "toast"),
    (("grilled", "cheese"), "sandwich"),
)

_DISH_TYPE_CANONICAL: dict[str, str] = {
    "soup": "soup",
    "chowder": "soup",
    "bisque": "soup",
    "gumbo": "soup",
    "pho": "soup",
    "stew": "stew",
    "chili": "stew",
    "goulash": "stew",
    "tagine": "stew",
    "pasta": "pasta",
    "spaghetti": "pasta",
    "penne": "pasta",
    "fettuccine": "pasta",
    "linguine": "pasta",
    "rigatoni": "pasta",
    "macaroni": "pasta",
    "lasagna": "pasta",
    "ravioli": "pasta",
    "gnocchi": "pasta",
    "orzo": "pasta",
    "tortellini": "pasta",
    "tagliatelle": "pasta",
    "pappardelle": "pasta",
    "ziti": "pasta",
    "noodle": "noodle",
    "ramen": "noodle",
    "udon": "noodle",
    "soba": "noodle",
    "vermicelli": "noodle",
    "salad": "salad",
    "slaw": "salad",
    "coleslaw": "salad",
    "skewer": "skewer",
    "kabob": "skewer",
    "kebab": "skewer",
    "satay": "skewer",
    "taco": "taco",
    "burrito": "burrito",
    "enchilada": "enchilada",
    "quesadilla": "quesadilla",
    "fajita": "fajita",
    "tostada": "tostada",
    "nacho": "nacho",
    "curry": "curry",
    "stirfry": "stir-fry",
    "bowl": "bowl",
    "sandwich": "sandwich",
    "panini": "sandwich",
    "burger": "burger",
    "slider": "burger",
    "wrap": "wrap",
    "pizza": "pizza",
    "flatbread": "flatbread",
    "calzone": "calzone",
    "cake": "cake",
    "cupcake": "cupcake",
    "cheesecake": "cheesecake",
    "brownie": "brownie",
    "blondie": "blondie",
    "muffin": "muffin",
    "scone": "scone",
    "donut": "donut",
    "doughnut": "donut",
    "pancake": "pancake",
    "waffle": "waffle",
    "crepe": "crepe",
    "cookie": "cookie",
    "biscuit": "biscuit",
    "bread": "bread",
    "focaccia": "bread",
    "brioche": "bread",
    "bagel": "bagel",
    "pie": "pie",
    "tart": "tart",
    "galette": "tart",
    "cobbler": "cobbler",
    "crumble": "crumble",
    "quiche": "quiche",
    "rice": "rice",
    "risotto": "rice",
    "pilaf": "rice",
    "biryani": "rice",
    "paella": "rice",
    "congee": "rice",
    "casserole": "casserole",
    "gratin": "casserole",
    "frittata": "frittata",
    "omelette": "omelette",
    "omelet": "omelette",
    "dip": "dip",
    "hummus": "dip",
    "guacamole": "dip",
    "salsa": "salsa",
    "smoothie": "smoothie",
    "oatmeal": "oatmeal",
    "dumpling": "dumpling",
    "gyoza": "dumpling",
    "meatball": "meatball",
    "wing": "wing",
    "nugget": "nugget",
    "tender": "tender",
    "patty": "patty",
    "fritter": "fritter",
    "toast": "toast",
}

_NON_DISH_TYPE_FOLLOWERS = frozenset(
    {
        "vinegar",
        "wine",
        "flour",
        "crumb",
        "powder",
        "paste",
        "seasoning",
        "oil",
        "sauce",
        "dressing",
        "crisp",
        "flake",
        "mix",
        "base",
        "paper",
        "water",
        "broth",
        "stock",
    }
)

_NON_MAIN_INGREDIENT_QUALIFIERS = frozenset(
    {
        "broth",
        "stock",
        "bouillon",
        "bullion",
        "sauce",
        "paste",
        "oil",
        "powder",
        "seasoning",
        "extract",
        "glaze",
        "dressing",
        "marinade",
        "fat",
        "grease",
        "dripping",
        "flavor",
    }
)

_EGG_NON_PROTEIN_FOLLOWERS = frozenset({"noodle", "pasta", "wash", "roll"})

_UNICODE_FRACTIONS = {
    "¼": "1/4",
    "½": "1/2",
    "¾": "3/4",
    "⅓": "1/3",
    "⅔": "2/3",
    "⅛": "1/8",
    "⅜": "3/8",
    "⅝": "5/8",
    "⅞": "7/8",
}

_NUMBER_WORDS: dict[str, float] = {
    "quarter": 0.25,
    "third": 1.0 / 3.0,
    "half": 0.5,
    "one": 1.0,
    "two": 2.0,
    "three": 3.0,
    "four": 4.0,
    "five": 5.0,
    "six": 6.0,
    "seven": 7.0,
    "eight": 8.0,
    "nine": 9.0,
    "ten": 10.0,
    "eleven": 11.0,
    "twelve": 12.0,
}

_FLEXIBLE_QUANTITY_PHRASES = (
    "to taste",
    "as needed",
    "as desired",
    "for garnish",
    "optional",
)

_DURATION_OR_TEMP_RE = re.compile(
    r"\b\d+(?:\.\d+)?\s*(?:-|to\s+)?\s*(?:seconds?|secs?|minutes?|mins?|hours?|hrs?|degrees?|°\s*[cf]?)\b",
    re.IGNORECASE,
)

_AMOUNT_TOKEN_RE = re.compile(
    r"(?:\d+\s+\d+/\d+|\d+/\d+|\d+(?:\.\d+)?)"
)

_MEASUREMENT_LINE_RE = re.compile(
    r"^(?:[-*•▪▢□]\s*)?(?:\d+(?:[\s./-]\d+)?|[\u00bc\u00bd\u00be\u2153\u2154\u215b])\s*"
    r"(?:cups?|tbsp\.?|tsp\.?|tablespoons?|teaspoons?|ounces?|oz\.?|pounds?|lbs?\.?|"
    r"grams?|g\b|kg\b|ml\b|liters?|l\b|cloves?|cans?|packages?|pkgs?\.?|packets?|"
    r"bunches?|sprigs?|slices?|pieces?|sticks?|pinch(?:es)?|dash(?:es)?|stalks?|heads?|fillets?)\b",
    re.IGNORECASE,
)


@dataclass(frozen=True)
class SiteFilledAmount:
    """An ingredient amount verified to have been supplied by a linked recipe site."""

    name: str
    quantity: str
    unit: str | None = None
    component: str | None = None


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
        try:
            parsed = urlparse(text)
            host = (parsed.hostname or "").strip().lower().rstrip(".")
        except ValueError:
            return None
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

    try:
        parsed = urlparse(url.strip())
    except ValueError:
        return True
    scheme = parsed.scheme.lower()
    if scheme not in {"http", "https"}:
        # Leave non-HTTP schemes for assert_public_http_url so they are explicitly rejected.
        return False
    try:
        host = (parsed.hostname or "").strip().lower().rstrip(".")
        _ = parsed.port
    except ValueError:
        return True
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

    try:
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
                try:
                    non_recipe = is_non_recipe_url(cleaned)
                except Exception as exc:
                    logger.warning("Skipping malformed linked-site URL candidate %r: %s", cleaned, exc)
                    continue
                if non_recipe:
                    continue
                candidates.append(cleaned)
                if len(candidates) >= MAX_LINKED_SITE_FETCH_ATTEMPTS:
                    return candidates
    except Exception as exc:
        logger.warning("Linked recipe site candidate extraction failed: %s", exc)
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


def _ingredient_identity_name(ing: dict[str, Any]) -> str:
    """Return ingredient name preserving measurement-state words from parentheses."""

    name = str(ing.get("name") or "").strip()
    if not name:
        return ""
    existing = set(_ingredient_tokens(name))
    preserved: list[str] = []
    for field in ("original", "notes"):
        raw = str(ing.get(field) or "")
        if not raw or "(" not in raw:
            continue
        for group in re.findall(r"\(([^)]*)\)", raw):
            for word in _normalize_text(group).split():
                if (
                    word in _MEASUREMENT_FORM_TOKENS
                    and word not in existing
                    and word not in preserved
                ):
                    preserved.append(word)
    if preserved:
        return f"{name} ({' '.join(preserved)})"
    return name


def _split_core_and_forms(name: str) -> tuple[frozenset[str], tuple[str, ...]]:
    core = _core_ingredient_tokens(name)
    forms = frozenset(tok for tok in core if tok in _MEASUREMENT_FORM_TOKENS)
    base = tuple(tok for tok in core if tok not in _MEASUREMENT_FORM_TOKENS)
    return forms, base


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

    # Match when non-modifier base tokens AND measurement-altering form tokens agree
    # (e.g. "rice (cooked)" == "cooked rice", never "uncooked rice" or plain "rice").
    left_forms, left_base = _split_core_and_forms(left)
    right_forms, right_base = _split_core_and_forms(right)
    return bool(left_base and left_base == right_base and left_forms == right_forms)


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
                    if not isinstance(item_type, str):
                        continue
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
        item = WebsiteService._parse_ingredient_string(
            cleaned, preserve_state_parentheticals=True
        )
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
    times = site_recipe.get("times")
    if isinstance(times, dict):
        time_bits = [f"{k}: {v}" for k, v in times.items() if v]
        if time_bits:
            parts.append("TIMES: " + ", ".join(time_bits))

    raw_components = site_recipe.get("components")
    components = raw_components if isinstance(raw_components, list) else []
    ingredient_lines: list[str] = []
    step_lines: list[str] = []
    for component in components:
        if not isinstance(component, dict):
            continue
        comp_name = str(component.get("name") or "").strip()
        if comp_name and len(components) > 1:
            ingredient_lines.append(f"[{comp_name}]")
        for ing in component.get("ingredients") or []:
            if not isinstance(ing, dict):
                continue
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
            if not isinstance(step, str):
                continue
            step_text = step.strip()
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

    if not isinstance(html, str) or not html.strip():
        return None
    if is_non_recipe_url(final_url):
        return None
    domain = normalize_public_domain(final_url)
    if not domain:
        return None

    try:
        jsonld = WebsiteService._extract_jsonld_recipe(html, final_url)
        if isinstance(jsonld, dict):
            ingredient_groups = WebsiteService._extract_ingredient_groups_from_html(html)
            site_recipe = WebsiteService._convert_jsonld_to_recipe(
                jsonld,
                final_url,
                "",
                "",
                ingredient_groups,
                preserve_state_parentheticals=True,
            )
            title = str(site_recipe.get("title") or "").strip()
            ingredients: list[dict[str, Any]] = []
            for component in site_recipe.get("components") or []:
                if not isinstance(component, dict):
                    continue
                comp_name = str(component.get("name") or "").strip()
                for ing in component.get("ingredients") or []:
                    if not isinstance(ing, dict) or not str(ing.get("name") or "").strip():
                        continue
                    ing_copy = dict(ing)
                    if comp_name:
                        ing_copy["component"] = comp_name
                    ingredients.append(ing_copy)
            if not ingredients:
                ingredients = [
                    ing
                    for ing in (site_recipe.get("ingredients") or [])
                    if isinstance(ing, dict) and str(ing.get("name") or "").strip()
                ]
            steps = [
                step.strip()
                for step in (site_recipe.get("steps") or [])
                if isinstance(step, str) and step.strip()
            ]
            has_any_amount = any(has_source_quantity(ing) for ing in ingredients)
            if (
                title.lower() not in _PLACEHOLDER_TITLES
                and ingredients
                and has_any_amount
                and (steps or len(ingredients) >= 2)
            ):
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
    except Exception as exc:
        logger.warning("Linked recipe site JSON-LD parsing failed for %s: %s", domain, exc)

    try:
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
    except Exception as exc:
        logger.warning("Linked recipe site HTML parsing failed for %s: %s", domain, exc)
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
                name = _ingredient_identity_name(ing)
                if name:
                    names.append(name)
    return names


def _extract_dish_types(text: str | None) -> set[str]:
    """Extract canonical dish-type words from a closed list while ignoring ingredient compounds."""

    cleaned = _normalize_text(_strip_urls_and_mentions(text))
    if not cleaned:
        return set()
    tokens = [_singularize_token(tok) for tok in cleaned.split() if tok]
    dish_types: set[str] = set()
    consumed: set[int] = set()

    for idx in range(len(tokens)):
        if idx in consumed:
            continue
        matched_phrase = False
        for phrase, canonical in _DISH_TYPE_PHRASES:
            width = len(phrase)
            if tokens[idx : idx + width] == list(phrase):
                next_tok = tokens[idx + width] if idx + width < len(tokens) else ""
                if next_tok not in _NON_DISH_TYPE_FOLLOWERS:
                    dish_types.add(canonical)
                consumed.update(range(idx, idx + width))
                matched_phrase = True
                break
        if matched_phrase:
            continue
        tok = tokens[idx]
        if tok in _DISH_TYPE_CANONICAL:
            next_tok = tokens[idx + 1] if idx + 1 < len(tokens) else ""
            if next_tok in _NON_DISH_TYPE_FOLLOWERS:
                continue
            dish_types.add(_DISH_TYPE_CANONICAL[tok])
    return dish_types


def _extract_proteins(
    text: str | None,
    *,
    is_ingredient: bool = False,
    allow_title_egg: bool = False,
) -> set[str]:
    """Extract canonical main proteins while ignoring broths, sauces, and non-main binders."""

    cleaned = _normalize_text(_strip_urls_and_mentions(text))
    if not cleaned:
        return set()
    tokens = [_singularize_token(tok) for tok in cleaned.split() if tok]
    if is_ingredient and any(tok in _NON_MAIN_INGREDIENT_QUALIFIERS for tok in tokens):
        return set()

    proteins: set[str] = set()
    for idx, tok in enumerate(tokens):
        next_tok = tokens[idx + 1] if idx + 1 < len(tokens) else ""
        if tok in _PROTEIN_CANONICAL:
            if tok == "egg":
                if not allow_title_egg or next_tok in _EGG_NON_PROTEIN_FOLLOWERS:
                    continue
            if next_tok in _NON_MAIN_INGREDIENT_QUALIFIERS:
                continue
            proteins.add(_PROTEIN_CANONICAL[tok])
    return proteins


def _anchor_sets_agree(left: set[str], right: set[str]) -> bool:
    if not left or not right:
        return False
    if left & right:
        return True
    if "fish" in left and (right & _FISH_PROTEINS):
        return True
    if "fish" in right and (left & _FISH_PROTEINS):
        return True
    return False


def _protein_sets_agree(left: set[str], right: set[str]) -> bool:
    """Return True iff both sides agree symmetrically on main proteins."""

    if not left and not right:
        return True
    if not left or not right:
        return False
    return all(_anchor_sets_agree({p}, right) for p in left) and all(
        _anchor_sets_agree({p}, left) for p in right
    )


def _ingredients_overlap_for_matching(left: str, right: str) -> bool:
    """Match two ingredients for page-level dish agreement (never loosening amount transfer)."""

    if ingredients_match(left, right):
        return True
    left_proteins = _extract_proteins(left, is_ingredient=True)
    right_proteins = _extract_proteins(right, is_ingredient=True)
    return bool(left_proteins and right_proteins and _anchor_sets_agree(left_proteins, right_proteins))


def linked_site_matches_post(
    candidate: LinkedSiteCandidate,
    *,
    post_title: str | None = None,
    post_description: str | None = None,
    post_transcript: str | None = None,
    draft_recipe: dict[str, Any] | None = None,
) -> bool:
    """Strict, precision-first verification that a linked page describes this exact dish.

    Adopt a page ONLY if ALL of these hold:
    1. Dish type agrees when both post (title/caption) and page title name a dish type.
    2. Main protein agrees across titles and ingredient lists/drafts.
    3. Strong non-staple ingredient coverage (>=70% of draft non-staples on the page;
       or strong title + non-staple overlap when no draft exists yet).
    """

    if candidate.title.strip().lower() in _PLACEHOLDER_TITLES:
        return False

    draft_title = str((draft_recipe or {}).get("title") or "").strip()
    description_clean = _strip_urls_and_mentions(post_description)
    first_desc_line = next(
        (line.strip() for line in description_clean.splitlines() if line.strip()),
        "",
    )

    site_ingredient_names = [
        _ingredient_identity_name(ing)
        for ing in candidate.ingredients
        if isinstance(ing, dict) and _ingredient_identity_name(ing)
    ]
    if not site_ingredient_names:
        return False

    # Rule 1: Dish type agrees (closed list).
    post_dish_types: set[str] = set()
    for part in (post_title, draft_title, first_desc_line):
        post_dish_types |= _extract_dish_types(part)
    if not post_dish_types:
        post_dish_types = _extract_dish_types(description_clean)
    site_dish_types = _extract_dish_types(candidate.title)
    if post_dish_types and site_dish_types and post_dish_types != site_dish_types:
        return False

    # Rule 2: Main protein agrees across titles AND ingredient lists / draft.
    draft_names = _draft_ingredient_names(draft_recipe)
    post_proteins: set[str] = set()
    for part in (post_title, draft_title, first_desc_line):
        post_proteins |= _extract_proteins(part, allow_title_egg=True)
    for name in draft_names:
        post_proteins |= _extract_proteins(name, is_ingredient=True)
    for line in description_clean.splitlines():
        post_proteins |= _extract_proteins(line, is_ingredient=False)
    if not post_proteins and post_transcript:
        post_proteins |= _extract_proteins(post_transcript, is_ingredient=False)

    site_proteins: set[str] = _extract_proteins(candidate.title, allow_title_egg=True)
    for name in site_ingredient_names:
        site_proteins |= _extract_proteins(name, is_ingredient=True)

    if not _protein_sets_agree(post_proteins, site_proteins):
        return False

    # Rule 3: Strong non-staple ingredient coverage.
    if draft_names:
        unique_draft_non_staples: list[str] = []
        seen_cores: set[tuple[str, ...]] = set()
        for name in draft_names:
            if _is_pantry_staple(name):
                continue
            core = _core_ingredient_tokens(name)
            if core in seen_cores:
                continue
            seen_cores.add(core)
            unique_draft_non_staples.append(name)

        if not unique_draft_non_staples:
            return False

        matched_non_staple = sum(
            1
            for draft_name in unique_draft_non_staples
            if any(
                _ingredients_overlap_for_matching(draft_name, site_name)
                for site_name in site_ingredient_names
            )
        )
        return matched_non_staple > 0 and (
            matched_non_staple * 10 >= 7 * len(unique_draft_non_staples)
        )

    # No draft recipe yet (e.g. music-only post): require strong title match AND
    # meaningful non-staple ingredient overlap with post text.
    post_title_tokens = (
        _dish_tokens(post_title) | _dish_tokens(draft_title) | _dish_tokens(first_desc_line)
    )
    post_text_tokens = (
        post_title_tokens | _dish_tokens(description_clean) | _dish_tokens(post_transcript)
    )
    site_title_tokens = _dish_tokens(candidate.title)
    title_match = False
    if len(site_title_tokens) >= 2:
        shared_title = site_title_tokens & post_text_tokens
        if len(shared_title) >= 2 and (len(shared_title) * 10 >= 7 * len(site_title_tokens)):
            title_match = True
    elif len(site_title_tokens) == 1:
        sole = next(iter(site_title_tokens))
        if len(sole) >= 5 and sole not in _BROAD_SINGLE_FOOD_WORDS and sole in post_text_tokens:
            title_match = True
    if not title_match:
        return False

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
    non_staple_site_names = [name for name in site_ingredient_names if not _is_pantry_staple(name)]
    if not non_staple_site_names or not post_all_words:
        return False

    matched_in_post = 0
    for name in non_staple_site_names:
        _, base = _split_core_and_forms(name)
        core = base or _core_ingredient_tokens(name)
        if core and all(tok in post_all_words for tok in core):
            matched_in_post += 1
            continue
        ing_proteins = _extract_proteins(name, is_ingredient=True)
        if ing_proteins and _anchor_sets_agree(ing_proteins, post_proteins):
            matched_in_post += 1
    return matched_in_post >= 2 or (len(non_staple_site_names) == 1 and matched_in_post == 1)


def fill_missing_amounts_from_site(
    recipe: dict[str, Any],
    site_ingredients: list[dict[str, Any]],
    *,
    filled_out: list[SiteFilledAmount] | None = None,
) -> int:
    """Fill ONLY missing source amounts on ``recipe`` from matched site ingredients.

    Caption-stated and spoken amounts (including explicit flexible quantities
    such as ``to taste``) are never overwritten.
    """

    usable_site = [
        ing
        for ing in site_ingredients
        if isinstance(ing, dict)
        and _ingredient_identity_name(ing)
        and has_source_quantity(ing)
    ]
    if not usable_site or not isinstance(recipe, dict):
        return 0

    def _find_unique_site_amount(
        target_name: str,
        *,
        component_name: str = "",
    ) -> tuple[str, str | None] | None:
        pool = usable_site
        comp_norm = _normalize_text(component_name)
        if comp_norm:
            comp_pool = [
                ing
                for ing in usable_site
                if _normalize_text(str(ing.get("component") or "")) == comp_norm
            ]
            if comp_pool:
                pool = comp_pool

        target_norm = _normalize_text(target_name)
        exact = [
            ing
            for ing in pool
            if _normalize_text(_ingredient_identity_name(ing)) == target_norm
        ]
        matches = exact or [
            ing
            for ing in pool
            if ingredients_match(target_name, _ingredient_identity_name(ing))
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
        comp_name = str(component.get("name") or "").strip()
        for ing in component.get("ingredients") or []:
            if not isinstance(ing, dict):
                continue
            name = _ingredient_identity_name(ing)
            if not name or has_source_quantity(ing):
                continue
            site_amount = _find_unique_site_amount(name, component_name=comp_name)
            if site_amount is None:
                continue
            qty, unit = site_amount
            ing["quantity"] = qty
            ing["unit"] = unit
            if "quantityEstimate" in ing:
                ing["quantityEstimate"] = None
            if filled_out is not None:
                filled_out.append(
                    SiteFilledAmount(
                        name=str(ing.get("name") or "").strip(),
                        quantity=qty,
                        unit=unit,
                        component=comp_name,
                    )
                )
            filled += 1

    # Keep legacy flat ingredients list aligned when present.
    if filled and isinstance(recipe.get("ingredients"), list):
        for ing in recipe["ingredients"]:
            if not isinstance(ing, dict):
                continue
            name = _ingredient_identity_name(ing)
            if not name or has_source_quantity(ing):
                continue
            site_amount = _find_unique_site_amount(name)
            if site_amount is None:
                continue
            ing["quantity"], ing["unit"] = site_amount
            if "quantityEstimate" in ing:
                ing["quantityEstimate"] = None

    return filled


def _parse_numeric_values(text: str) -> list[float]:
    """Extract numeric quantity values (digits, fractions, unicode fractions, number words)."""

    normalized = text
    for char, ascii_frac in _UNICODE_FRACTIONS.items():
        normalized = re.sub(rf"(?<=\d){re.escape(char)}", f" {ascii_frac}", normalized)
        normalized = normalized.replace(char, f" {ascii_frac} ")

    values: list[float] = []
    for match in _AMOUNT_TOKEN_RE.finditer(normalized):
        token = match.group(0).strip()
        try:
            if " " in token and "/" in token:
                whole_s, frac_s = token.split(None, 1)
                num_s, den_s = frac_s.split("/", 1)
                if float(den_s) != 0:
                    values.append(float(whole_s) + float(num_s) / float(den_s))
            elif "/" in token:
                num_s, den_s = token.split("/", 1)
                if float(den_s) != 0:
                    values.append(float(num_s) / float(den_s))
            else:
                values.append(float(token))
        except ValueError:
            continue

    words = _normalize_text(normalized).split()
    idx = 0
    while idx < len(words):
        word = words[idx]
        if word in _NUMBER_WORDS:
            val = _NUMBER_WORDS[word]
            # Handle "one half", "one quarter", "one third".
            if word == "one" and idx + 1 < len(words) and words[idx + 1] in {"half", "quarter", "third"}:
                values.append(_NUMBER_WORDS[words[idx + 1]])
                idx += 2
                continue
            values.append(val)
        idx += 1
    return values


def _extract_amount_unit_pairs(text: str) -> list[tuple[float, str]]:
    """Extract (numeric_value, normalized_unit) pairs from primary text."""

    cleaned = _DURATION_OR_TEMP_RE.sub(" ", text)
    for char, ascii_frac in _UNICODE_FRACTIONS.items():
        cleaned = re.sub(rf"(?<=\d){re.escape(char)}", f" {ascii_frac}", cleaned)
        cleaned = cleaned.replace(char, f" {ascii_frac} ")

    pairs: list[tuple[float, str]] = []
    known_units = set(_UNIT_CANONICAL.values())

    def _unit_after(tail: str) -> str:
        tail_words = _normalize_text(tail).split()
        if len(tail_words) >= 2:
            two_word = _normalize_unit(" ".join(tail_words[:2]))
            if two_word in known_units:
                return two_word
        if tail_words:
            one_word = _normalize_unit(tail_words[0])
            if one_word in known_units:
                return one_word
        return ""

    for match in _AMOUNT_TOKEN_RE.finditer(cleaned):
        nums = _parse_numeric_values(match.group(0))
        if not nums:
            continue
        unit = _unit_after(cleaned[match.end() : match.end() + 32])
        pairs.append((nums[0], unit))

    words = _normalize_text(cleaned).split()
    idx = 0
    while idx < len(words):
        word = words[idx]
        if word in _NUMBER_WORDS:
            val = _NUMBER_WORDS[word]
            step = 1
            if word == "one" and idx + 1 < len(words) and words[idx + 1] in {"half", "quarter", "third"}:
                val = _NUMBER_WORDS[words[idx + 1]]
                step = 2
            unit = ""
            next_idx = idx + step
            if next_idx + 1 < len(words):
                two_word = _normalize_unit(f"{words[next_idx]} {words[next_idx + 1]}")
                if two_word in known_units:
                    unit = two_word
            if not unit and next_idx < len(words):
                one_word = _normalize_unit(words[next_idx])
                if one_word in known_units:
                    unit = one_word
            pairs.append((val, unit))
            idx += step
            continue
        idx += 1
    return pairs


def _amount_stated_in_primary_text(
    ingredient: dict[str, Any],
    primary_clauses: list[str],
    primary_lines: list[str],
) -> bool:
    """Return True when the ingredient's stated amount already appears in the primary post text."""

    name = str(ingredient.get("name") or "").strip()
    core = _core_ingredient_tokens(name)
    if not core:
        return False

    qty_text = str(ingredient.get("quantity") or "").strip().lower()
    combined_ing = " ".join(
        str(ingredient.get(k) or "") for k in ("quantity", "unit", "notes", "name")
    ).lower()
    flexible_match = next(
        (phrase for phrase in _FLEXIBLE_QUANTITY_PHRASES if phrase in combined_ing),
        None,
    )
    if flexible_match:
        for line in primary_lines:
            line_tokens = {
                _singularize_token(tok) for tok in _normalize_text(line).split() if tok
            }
            if all(tok in line_tokens for tok in core) and flexible_match in line.lower():
                return True

    normalized_amount = _normalize_ingredient_amount(ingredient)
    target_numbers = _parse_numeric_values(qty_text) if qty_text else []
    target_unit = normalized_amount[1] if normalized_amount else _normalize_unit(ingredient.get("unit"))

    for clause in primary_clauses:
        clause_tokens = {
            _singularize_token(tok) for tok in _normalize_text(clause).split() if tok
        }
        if not all(tok in clause_tokens for tok in core):
            continue
        clause_lower = clause.lower()
        if target_numbers:
            stripped_clause = _DURATION_OR_TEMP_RE.sub(" ", clause)
            clause_numbers = _parse_numeric_values(stripped_clause)
            if any(
                abs(target - observed) <= 1e-4
                for target in target_numbers
                for observed in clause_numbers
            ):
                return True
        elif qty_text and qty_text in clause_lower:
            return True

    if target_numbers:
        for line in primary_lines:
            line_tokens = {
                _singularize_token(tok) for tok in _normalize_text(line).split() if tok
            }
            if not all(tok in line_tokens for tok in core):
                continue
            has_each = bool(re.search(r"\beach\b", line, re.IGNORECASE))
            has_conjunction = bool(re.search(r"(?:\band\b|&)", line, re.IGNORECASE))
            if not (has_each or (has_conjunction and target_unit)):
                continue
            pairs = _extract_amount_unit_pairs(line)
            for observed_val, observed_unit in pairs:
                if not any(abs(target - observed_val) <= 1e-4 for target in target_numbers):
                    continue
                if target_unit:
                    if observed_unit == target_unit:
                        return True
                elif has_each and not observed_unit:
                    return True
    return False


def _normalize_unit(raw: str | None) -> str:
    cleaned = _normalize_text(str(raw or ""))
    if not cleaned:
        return ""
    if cleaned in _UNIT_CANONICAL:
        return _UNIT_CANONICAL[cleaned]
    singular = " ".join(_singularize_token(tok) for tok in cleaned.split())
    return _UNIT_CANONICAL.get(singular, singular)


def _normalize_ingredient_amount(ing: dict[str, Any]) -> tuple[Any, str] | None:
    """Return a canonical comparable representation of an ingredient's stated amount."""

    if not isinstance(ing, dict) or not has_source_quantity(ing):
        return None
    qty_raw = str(ing.get("quantity") or "").strip()
    unit_norm = _normalize_unit(ing.get("unit"))
    if not qty_raw:
        combined = " ".join(str(ing.get(k) or "") for k in ("name", "unit", "notes")).lower()
        for phrase in _FLEXIBLE_QUANTITY_PHRASES:
            if phrase in combined:
                return (phrase, "")
        return None
    qty_lower = qty_raw.lower()
    for phrase in _FLEXIBLE_QUANTITY_PHRASES:
        if qty_lower == phrase:
            return (phrase, "")
    nums = _parse_numeric_values(qty_raw)
    if nums:
        if not unit_norm:
            remainder = _AMOUNT_TOKEN_RE.sub(" ", qty_raw)
            for char in _UNICODE_FRACTIONS:
                remainder = remainder.replace(char, " ")
            remainder_tokens = [
                tok
                for tok in _normalize_text(remainder).split()
                if tok not in _NUMBER_WORDS and tok != "to"
            ]
            if remainder_tokens:
                maybe_unit = _normalize_unit(" ".join(remainder_tokens))
                if maybe_unit in _UNIT_CANONICAL.values():
                    unit_norm = maybe_unit
        return (tuple(round(v, 4) for v in nums), unit_norm)
    return (_normalize_text(qty_raw), unit_norm)


def _is_single_generic_component(recipe: dict[str, Any] | None) -> bool:
    if not isinstance(recipe, dict):
        return False
    components = [c for c in (recipe.get("components") or []) if isinstance(c, dict)]
    if len(components) != 1:
        return False
    return _normalize_text(str(components[0].get("name") or "")) in {"", "main"}


def _components_match(
    observed_component: str,
    expected_component: str | None,
    *,
    allow_generic_single: bool = False,
) -> bool:
    if expected_component is None:
        return True
    obs_norm = _normalize_text(observed_component)
    exp_norm = _normalize_text(expected_component)
    if obs_norm == exp_norm:
        return True
    if allow_generic_single and obs_norm in {"", "main"} and exp_norm in {"", "main"}:
        return True
    return False


def _extract_component_ingredient_amounts(
    recipe: dict[str, Any] | None,
) -> list[tuple[str, str, tuple[Any, str] | None]]:
    if not isinstance(recipe, dict):
        return []
    out: list[tuple[str, str, tuple[Any, str] | None]] = []
    for component in recipe.get("components") or []:
        if not isinstance(component, dict):
            continue
        comp_name = str(component.get("name") or "").strip()
        for ing in component.get("ingredients") or []:
            if not isinstance(ing, dict):
                continue
            name = _ingredient_identity_name(ing)
            if name:
                out.append((comp_name, name, _normalize_ingredient_amount(ing)))
    return out


def collect_site_derived_amounts(
    recipe: dict[str, Any] | None,
    site_ingredients: list[dict[str, Any]],
    *,
    post_title: str | None = None,
    post_description: str | None = None,
    post_transcript: str | None = None,
    post_notes: str | None = None,
    deterministic_filled: Sequence[SiteFilledAmount] | None = None,
    pre_site_draft: dict[str, Any] | None = None,
) -> list[SiteFilledAmount]:
    """Return only ingredient amounts on ``recipe`` that filled real pre-site gaps."""

    collected: list[SiteFilledAmount] = list(deterministic_filled or [])
    if not isinstance(recipe, dict) or not site_ingredients:
        return collected

    usable_site = [
        ing
        for ing in site_ingredients
        if isinstance(ing, dict)
        and _ingredient_identity_name(ing)
        and has_source_quantity(ing)
    ]
    if not usable_site:
        return collected

    # If a draft existed before the site step, only ingredients that lacked an amount
    # on that pre-site draft are eligible — never credit pre-existing amounts that
    # merely equal the page's value.
    pre_site_items = _extract_component_ingredient_amounts(pre_site_draft)
    allow_generic_pre = _is_single_generic_component(pre_site_draft) and _is_single_generic_component(
        recipe
    )

    primary_raw = "\n".join(
        part
        for part in (
            _strip_urls_and_mentions(post_title),
            _strip_urls_and_mentions(post_description),
            post_transcript or "",
            post_notes or "",
        )
        if part and part.strip()
    )
    primary_lines = [
        segment.strip()
        for segment in re.split(r"(?:\n|[;•▪]|\.(?!\d))", primary_raw)
        if segment.strip()
    ]
    primary_clauses = [
        segment.strip()
        for segment in re.split(r"(?:\n|[;•▪]|,(?!\d)|\.(?!\d)|\band\b|&)", primary_raw, flags=re.I)
        if segment.strip()
    ]

    recorded_keys = {
        (
            _normalize_text(item.component or ""),
            _normalize_text(item.name),
            _normalize_ingredient_amount(
                {"name": item.name, "quantity": item.quantity, "unit": item.unit}
            ),
        )
        for item in collected
    }

    for component in recipe.get("components") or []:
        if not isinstance(component, dict):
            continue
        comp_name = str(component.get("name") or "").strip()
        for ing in component.get("ingredients") or []:
            if not isinstance(ing, dict):
                continue
            name = _ingredient_identity_name(ing)
            if not name or not has_source_quantity(ing):
                continue
            ing_amount = _normalize_ingredient_amount(ing)
            if ing_amount is None:
                continue
            if pre_site_draft is not None:
                # Must correspond to a real missing-amount gap on the pre-site draft.
                had_gap_in_draft = any(
                    _components_match(
                        comp_name,
                        draft_comp,
                        allow_generic_single=allow_generic_pre,
                    )
                    and ingredients_match(name, draft_name)
                    and draft_amount is None
                    for draft_comp, draft_name, draft_amount in pre_site_items
                )
                if not had_gap_in_draft:
                    continue
            if not any(
                ingredients_match(name, _ingredient_identity_name(site_ing))
                and _normalize_ingredient_amount(site_ing) == ing_amount
                for site_ing in usable_site
            ):
                continue
            if _amount_stated_in_primary_text(ing, primary_clauses, primary_lines):
                continue
            key = (_normalize_text(comp_name), _normalize_text(name), ing_amount)
            if key in recorded_keys:
                continue
            recorded_keys.add(key)
            qty = str(ing.get("quantity") or "").strip()
            unit_raw = str(ing.get("unit") or "").strip()
            if not qty and isinstance(ing_amount[0], str):
                qty = ing_amount[0]
            collected.append(
                SiteFilledAmount(
                    name=str(ing.get("name") or "").strip(),
                    quantity=qty,
                    unit=unit_raw or None,
                    component=comp_name,
                )
            )
    return collected


def recipe_preserves_site_filled_amounts(
    initial_recipe: dict[str, Any] | None,
    candidate_recipe: dict[str, Any] | None,
    site_filled_amounts: Sequence[SiteFilledAmount] | None,
) -> bool:
    """Return True iff ``candidate_recipe`` keeps every site-filled amount in its component."""

    if not site_filled_amounts:
        return True
    if not isinstance(candidate_recipe, dict):
        return False

    candidate_items = _extract_component_ingredient_amounts(candidate_recipe)
    if not candidate_items:
        return False

    initial_items = _extract_component_ingredient_amounts(initial_recipe)
    allow_generic = _is_single_generic_component(initial_recipe) and _is_single_generic_component(
        candidate_recipe
    )

    for filled in site_filled_amounts:
        expected_amount = _normalize_ingredient_amount(
            {"name": filled.name, "quantity": filled.quantity, "unit": filled.unit}
        )
        if expected_amount is None:
            continue
        initial_count = sum(
            1
            for init_comp, init_name, init_amount in initial_items
            if _components_match(init_comp, filled.component, allow_generic_single=allow_generic)
            and init_amount == expected_amount
            and ingredients_match(init_name, filled.name)
        )
        filled_count = sum(
            1
            for other in site_filled_amounts
            if _components_match(
                other.component or "",
                filled.component,
                allow_generic_single=allow_generic,
            )
            and _normalize_ingredient_amount(
                {"name": other.name, "quantity": other.quantity, "unit": other.unit}
            )
            == expected_amount
            and ingredients_match(other.name, filled.name)
        )
        required_count = max(initial_count, filled_count)
        candidate_count = sum(
            1
            for cand_comp, cand_name, cand_amount in candidate_items
            if _components_match(cand_comp, filled.component, allow_generic_single=allow_generic)
            and cand_amount == expected_amount
            and ingredients_match(cand_name, filled.name)
        )
        if candidate_count < required_count:
            return False
    return True


def recipe_has_any_site_filled_amount(
    recipe: dict[str, Any] | None,
    site_filled_amounts: Sequence[SiteFilledAmount] | None,
) -> bool:
    """Return True iff at least one site-derived amount remains in its component on ``recipe``."""

    if not site_filled_amounts or not isinstance(recipe, dict):
        return False
    recipe_items = _extract_component_ingredient_amounts(recipe)
    if not recipe_items:
        return False
    allow_generic = _is_single_generic_component(recipe)
    for filled in site_filled_amounts:
        expected_amount = _normalize_ingredient_amount(
            {"name": filled.name, "quantity": filled.quantity, "unit": filled.unit}
        )
        if expected_amount is None:
            continue
        if any(
            _components_match(cand_comp, filled.component, allow_generic_single=allow_generic)
            and cand_amount == expected_amount
            and ingredients_match(cand_name, filled.name)
            for cand_comp, cand_name, cand_amount in recipe_items
        ):
            return True
    return False


def site_supplied_any_amount(
    recipe: dict[str, Any] | None,
    site_ingredients: list[dict[str, Any]],
    *,
    post_title: str | None = None,
    post_description: str | None = None,
    post_transcript: str | None = None,
    post_notes: str | None = None,
    deterministic_filled_count: int = 0,
    pre_site_draft: dict[str, Any] | None = None,
) -> bool:
    """Return True ONLY when at least one ingredient amount on ``recipe`` came from the site.

    Steps or descriptions alone never count toward linked-site amount provenance.
    """

    if deterministic_filled_count > 0:
        return True
    return bool(
        collect_site_derived_amounts(
            recipe,
            site_ingredients,
            post_title=post_title,
            post_description=post_description,
            post_transcript=post_transcript,
            post_notes=post_notes,
            pre_site_draft=pre_site_draft,
        )
    )


async def recover_linked_recipe_site(
    *,
    candidates: list[str],
    has_actionable_evidence: Callable[[str], bool],
    post_title: str | None = None,
    post_description: str | None = None,
    post_transcript: str | None = None,
    draft_recipe: dict[str, Any] | None = None,
    deadline_seconds: float | None = None,
) -> LinkedSiteCandidate | None:
    """Fetch at most ONE selected link within a single shared elapsed-time deadline.

    Any fetch, timeout, parse, or matching error logs a warning and returns ``None``
    so normal fallback (such as video frame reading) always continues.
    """

    budget = LINKED_SITE_DEADLINE_SECONDS if deadline_seconds is None else deadline_seconds
    deadline = time.monotonic() + max(0.0, budget)

    for candidate_url in candidates[:MAX_LINKED_SITE_FETCH_ATTEMPTS]:
        remaining = deadline - time.monotonic()
        if remaining <= 0:
            logger.warning("Linked recipe site step exceeded %.1fs deadline before fetch", budget)
            return None
        try:
            with WebsiteService.fetch_deadline(deadline):
                html, final_url, error = await asyncio.wait_for(
                    WebsiteService.fetch_public_html(candidate_url),
                    timeout=remaining,
                )
        except asyncio.TimeoutError:
            logger.warning(
                "Linked recipe site fetch timed out after %.1fs deadline for %s",
                budget,
                candidate_url,
            )
            return None
        except Exception as exc:
            logger.warning(
                "Linked recipe site fetch failed for %s: %s",
                candidate_url,
                exc,
            )
            return None

        if not html or not final_url or error:
            continue
        if time.monotonic() >= deadline:
            logger.warning("Linked recipe site step exceeded %.1fs deadline after fetch", budget)
            return None

        try:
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
        except Exception as exc:
            logger.warning(
                "Linked recipe site parsing/matching failed for %s: %s",
                final_url,
                exc,
            )
            return None
    return None
