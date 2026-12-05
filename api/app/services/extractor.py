"""Main recipe extraction orchestrator service."""

import math
import re
from collections.abc import Collection
from dataclasses import dataclass, field
from fractions import Fraction
from typing import Optional

import httpx
import sentry_sdk

from app.config import get_settings
from app.recipe_review import (
    MAX_SOURCE_WARNING_CHARS,
    MAX_SOURCE_WARNINGS,
    is_missing_quantity,
)
from app.services.llm_client import llm_service
from app.services.openai_client import openai_service  # Used for transcription
from app.services.photo_posts import PhotoSourceError
from app.services.source_acquisition import (
    TRANSIENT_SOURCE_ERRORS,
    AcquisitionFailure,
    acquire_video_metadata,
    source_failure_code,
)
from app.services.video import VideoFrame, VideoService, video_service

settings = get_settings()


@dataclass
class ExtractionProgress:
    """Progress update during extraction."""
    step: str
    progress: int  # 0-100
    message: str


@dataclass
class FullExtractionResult:
    """Complete result of recipe extraction."""
    success: bool
    recipe: Optional[dict] = None
    raw_text: Optional[str] = None
    thumbnail_url: Optional[str] = None
    extraction_method: str = "oembed"
    extraction_quality: str = "low"
    has_audio_transcript: bool = False
    error: Optional[str] = None
    error_code: Optional[str] = None  # Machine-readable error code
    friendly_error: Optional[str] = None  # User-friendly error message
    low_confidence: bool = False  # True if extraction quality is uncertain
    confidence_warning: Optional[str] = None  # Warning message for low confidence
    source_evidence: Optional[dict] = None  # Privacy-safe modality/timestamp provenance
    cover_frames: Optional[list[VideoFrame]] = None  # Transient; never serialized or persisted
    cover_images: Optional[list[str]] = None  # Transient slideshow bytes for cover comparison
    caption_warnings: list[str] = field(default_factory=list)  # Transient; never serialized or persisted on recipe



_TEMPERATURE = re.compile(r"\b(\d{2,3}(?:\.\d+)?)\s*(?:°|degrees?\s*)?\s*(fahrenheit|celsius|[fc])\b", re.I)
_DURATION = re.compile(r"\b(\d+(?:\.\d+)?)(?:\s*(?:[-–—]|to)\s*(\d+(?:\.\d+)?))?\s*(seconds?|secs?|minutes?|mins?|hours?|hrs?)\b", re.I)
_THERMAL_FORMS = {
    form: action
    for action, forms in {
        "bake": ("bake", "bakes", "baked", "baking"),
        "fry": ("fry", "fries", "fried", "frying"),
        "freeze": ("freeze", "freezes", "freezing", "frozen", "froze"),
        "microwave": ("microwave", "microwaves", "microwaved", "microwaving"),
        **{action: (action, action + "s", action + "ed", action + "ing")
           for action in ("cook", "roast", "broil", "boil", "simmer", "grill", "steam",
                          "heat", "preheat", "chill", "cool", "rest")},
    }.items()
    for form in forms
}
_THERMAL_ACTION = re.compile(r"\b(?:" + "|".join(_THERMAL_FORMS) + r")\b", re.I)


def _missing_source_cooking_details(recipe, raw_text):
    """Flag omitted explicit details; never guess their component or step order."""
    steps = "\n".join(
        str(step) for component in recipe.get("components", [])
        for step in component.get("steps", [])
    )

    def temperatures(text):
        return [(float(value) - 32) * 5 / 9 if unit.lower().startswith("f") else float(value)
                for value, unit in _TEMPERATURE.findall(text)]

    def durations(text):
        values = set()
        for start, end, unit in _DURATION.findall(text):
            factor = 3600 if unit.lower().startswith("h") else 60 if unit.lower().startswith("m") else 1
            values.add((float(start) * factor, float(end or start) * factor))
        return values

    def instructions(text):
        for sentence in re.split(r"(?<=[.!?])\s+|\n", text or ""):
            actions = list(_THERMAL_ACTION.finditer(sentence))
            for index, action in enumerate(actions):
                end = actions[index + 1].start() if index + 1 < len(actions) else len(sentence)
                yield _THERMAL_FORMS[action.group().lower()], sentence[action.start():end]

    step_instructions = list(instructions(steps))
    oven_actions = {"bake", "preheat", "roast", "broil"}
    for action, detail in instructions(raw_text):
        same_action = " ".join(text for name, text in step_instructions if name == action)
        if not durations(detail).issubset(durations(same_action)):
            return True
        # Oven temperature may reasonably be specified in a preceding preheat
        # step. Require the cooking action too, so chilling cannot stand for baking.
        temperature_steps = " ".join(text for name, text in step_instructions
                                     if name == action or action in oven_actions and name in oven_actions)
        source_temperatures = temperatures(detail)
        if source_temperatures and not (temperature_steps if action == "preheat" else same_action):
            return True
        if any(not any(abs(value - observed) <= 2 for observed in temperatures(temperature_steps))
               for value in source_temperatures):
            return True
    return False


def _check_extraction_confidence(
    recipe: Optional[dict],
    raw_text: str,
    extraction_quality: str,
    has_audio_transcript: bool,
    is_visual_source: bool = False,
) -> tuple[bool, Optional[str]]:
    """
    Check if the extraction result is low confidence and needs user review.
    
    Returns:
        Tuple of (is_low_confidence, warning_message)
    """
    warnings = []
    if recipe and _missing_source_cooking_details(recipe, raw_text):
        warnings.append("a cooking temperature or duration from the source is missing from the cooking steps; compare the original before cooking")

    if recipe and recipe.get("lowConfidence") is True:
        model_warning = recipe.get("confidenceWarning")
        if isinstance(model_warning, str) and model_warning.strip():
            warnings.append(model_warning.strip().rstrip("."))
        else:
            warnings.append("the source contains details that need verification")
    
    # Check 1: No audio transcript (metadata-only extraction)
    if not has_audio_transcript and not is_visual_source:
        if extraction_quality == "low":
            warnings.append("extracted from limited metadata only")
    
    # Check 2: Very short content
    word_count = len(raw_text.split()) if raw_text else 0
    if word_count < 50 and not is_visual_source:
        warnings.append("very little content was found")
    
    # Check 3: Detect if transcript is mostly music/non-recipe content
    # But SKIP this warning if the metadata contains detailed recipe info
    if raw_text:
        raw_text.lower()
        # Count music indicators (🎵, ♪, Ž symbols often appear in music transcripts)
        music_indicators = raw_text.count('🎵') + raw_text.count('♪') + raw_text.count('Ž')
        
        # Check for recipe-related words in the SPOKEN CONTENT section
        spoken_content = ""
        if "SPOKEN CONTENT" in raw_text:
            spoken_content = raw_text.split("SPOKEN CONTENT")[-1].lower()
        
        # Also check the metadata section (VIDEO TITLE, VIDEO DESCRIPTION, etc.)
        metadata_content = ""
        if "VIDEO TITLE" in raw_text:
            metadata_start = raw_text.find("VIDEO TITLE")
            if "SPOKEN CONTENT" in raw_text:
                metadata_end = raw_text.find("SPOKEN CONTENT")
                metadata_content = raw_text[metadata_start:metadata_end].lower()
            else:
                metadata_content = raw_text[metadata_start:].lower()
        
        recipe_keywords = ["cup", "tablespoon", "teaspoon", "tbsp", "tsp", "ounce", "oz", 
                          "pound", "lb", "ingredient", "add", "mix", "stir", "cook", 
                          "bake", "fry", "boil", "simmer", "chop", "dice", "slice",
                          "minutes", "degrees", "oven", "pan", "pot", "bowl"]
        
        # Quantity keywords indicate detailed measurements in metadata
        quantity_keywords = ["cup", "tbsp", "tsp", "oz", "lb", "gram", "g ", "ml", 
                            "1/2", "1/4", "1/3", "3/4", "½", "¼", "¾"]
        
        recipe_word_count_spoken = sum(1 for kw in recipe_keywords if kw in spoken_content)
        recipe_word_count_metadata = sum(1 for kw in recipe_keywords if kw in metadata_content)
        quantity_count_metadata = sum(1 for kw in quantity_keywords if kw in metadata_content)
        
        # Metadata is considered "rich" if it has recipe keywords AND quantity indicators
        metadata_has_rich_recipe_info = recipe_word_count_metadata >= 3 and quantity_count_metadata >= 2
        
        # If there are music indicators and very few recipe words in BOTH audio and metadata, flag it
        if music_indicators >= 3 and recipe_word_count_spoken < 3 and not metadata_has_rich_recipe_info:
            warnings.append("the audio appears to be mostly music without recipe instructions")
        elif has_audio_transcript and recipe_word_count_spoken < 2 and len(spoken_content) > 100:
            # Only flag if metadata doesn't have rich recipe info to compensate
            if not metadata_has_rich_recipe_info:
                warnings.append("the audio didn't contain clear recipe instructions")
    
    # Check 4: Check recipe completeness
    if recipe:
        # Check for missing or empty ingredients
        components = recipe.get("components", [])
        total_ingredients = 0
        vague_ingredients = 0
        missing_quantity_count = 0
        
        for comp in components:
            ingredients = comp.get("ingredients", [])
            total_ingredients += len(ingredients)
            
            # Check for vague/placeholder quantities
            for ing in ingredients:
                quantity = str(ing.get("quantity", "")).lower()
                unit = str(ing.get("unit", "")).lower()
                name = str(ing.get("name", "")).lower()
                notes = str(ing.get("notes", "")).lower()
                
                # Detect vague quantities that indicate AI is guessing
                vague_patterns = ["to taste", "optional", "your choice", "as needed", 
                                 "to your liking", "to preference", "adjust to"]
                if any(vp in quantity or vp in unit or vp in notes or vp in name for vp in vague_patterns):
                    vague_ingredients += 1
                elif is_missing_quantity(quantity):
                    missing_quantity_count += 1
        
        if total_ingredients == 0:
            warnings.append("no ingredients could be identified")
        elif missing_quantity_count:
            noun = "amount was" if missing_quantity_count == 1 else "amounts were"
            warnings.append(f"{missing_quantity_count} ingredient {noun} not stated")
        elif vague_ingredients > 0 and vague_ingredients >= total_ingredients * 0.5:
            # More than half the ingredients are vague
            warnings.append("many ingredient quantities are unclear")

        if 0 < total_ingredients < 3:
            warnings.append("very few ingredients were found")
        
        # Check for missing steps
        total_steps = 0
        for comp in components:
            steps = comp.get("steps", [])
            total_steps += len(steps)
        
        if total_steps == 0:
            warnings.append("no cooking steps could be identified")
        
        # Check for generic/placeholder title
        title = recipe.get("title", "").lower()
        generic_titles = ["recipe", "dish", "food", "meal", "untitled", "unknown"]
        if any(title == generic for generic in generic_titles) or len(title) < 3:
            warnings.append("the recipe title may need to be updated")
    
    if warnings:
        warning_msg = "This recipe may need review: " + ", and ".join(warnings[:2]) + "."
        return True, warning_msg
    
    return False, None


_COOKING_ACTION_PATTERN = re.compile(
    r"\b(add|bake|blend|boil|braise|broil|chill|chop|combine|cook|dice|fold|fry|"
    r"grill|heat|knead|marinate|microwave|mix|peel|pour|preheat|roast|saute|sauté|"
    r"season|simmer|slice|stir|whisk)\w*\b",
    re.IGNORECASE,
)
_MEASUREMENT_PATTERN = re.compile(
    r"(?:\b\d+(?:[\s./-]\d+)?\s*(?:cups?|tbsp|tsp|tablespoons?|teaspoons?|"
    r"ounces?|oz|pounds?|lbs?|grams?|kg|ml|liters?|cloves?|cans?|eggs?|pieces?|"
    r"packages?|packets?|sprigs?|slices?)\b|[\u00bc\u00bd\u00be])",
    re.IGNORECASE,
)
_COOKING_DETAIL_PATTERN = re.compile(
    r"(?:\b\d+(?:[.-]\d+)?\s*(?:seconds?|secs?|minutes?|mins?|hours?|hrs?|"
    r"degrees?|[cf])\b|\b\d{2,3}\s*°)",
    re.IGNORECASE,
)


def _has_actionable_recipe_evidence(content: str) -> bool:
    """Reject title/hashtag-only metadata before it can invite a guessed recipe."""
    normalized = content.strip()
    if not normalized:
        return False

    actions = {match.group(0).lower() for match in _COOKING_ACTION_PATTERN.finditer(normalized)}
    has_measurement = _MEASUREMENT_PATTERN.search(normalized) is not None
    has_cooking_detail = _COOKING_DETAIL_PATTERN.search(normalized) is not None
    has_ingredient_heading = re.search(r"\bingredients?\s*:", normalized, re.I) is not None
    word_count = len(re.findall(r"\b[\w'-]+\b", normalized))

    return bool(
        actions
        and (
            has_measurement
            or has_cooking_detail
            or has_ingredient_heading
            or (len(actions) >= 2 and word_count >= 5)
        )
    )


def _recipe_critical_counts(recipe: dict | None) -> tuple[int, int, int]:
    """Count ingredients, instructions, and unstated ingredient amounts."""

    ingredient_count = 0
    step_count = 0
    missing_quantity_count = 0
    for component in (recipe or {}).get("components") or []:
        if not isinstance(component, dict):
            continue
        for ingredient in component.get("ingredients") or []:
            if not isinstance(ingredient, dict) or not str(ingredient.get("name") or "").strip():
                continue
            ingredient_count += 1
            if is_missing_quantity(ingredient.get("quantity")):
                missing_quantity_count += 1
        step_count += sum(
            1
            for step in (component.get("steps") or [])
            if isinstance(step, str) and step.strip()
        )
    return ingredient_count, step_count, missing_quantity_count


_INGREDIENT_PREP_TOKENS = frozenset({
    "chopped", "minced", "diced", "sliced", "crushed", "grated", "shredded",
    "fresh", "freshly", "melted", "softened", "unsalted", "salted", "cooked",
    "uncooked", "raw", "peeled", "deveined", "trimmed", "rinsed", "drained",
    "divided", "packed", "sifted", "finely", "coarsely", "roughly", "thinly",
    "large", "medium", "small", "whole", "warm", "cold", "hot", "chilled",
    "room", "temperature",
})

_CAPTION_VULGAR_FRACTIONS = {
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

_UNIT_ALIASES: dict[str, str] = {
    "c": "cup", "cup": "cup", "cups": "cup",
    "tbsp": "tbsp", "tbs": "tbsp", "tablespoon": "tbsp", "tablespoons": "tbsp",
    "tsp": "tsp", "teaspoon": "tsp", "teaspoons": "tsp",
    "fl oz": "fl oz", "fluid ounce": "fl oz", "fluid ounces": "fl oz",
    "oz": "oz", "ounce": "oz", "ounces": "oz",
    "lb": "lb", "lbs": "lb", "pound": "lb", "pounds": "lb",
    "g": "g", "gram": "g", "grams": "g",
    "kg": "kg", "kilogram": "kg", "kilograms": "kg",
    "mg": "mg",
    "ml": "ml", "milliliter": "ml", "milliliters": "ml",
    "l": "l", "liter": "l", "liters": "l",
    "dl": "dl",
    "pt": "pint", "pint": "pint", "pints": "pint",
    "qt": "quart", "quart": "quart", "quarts": "quart",
    "gal": "gallon", "gallon": "gallon", "gallons": "gallon",
    "clove": "clove", "cloves": "clove",
    "can": "can", "cans": "can",
    "pkg": "package", "package": "package", "packages": "package",
    "packet": "packet", "packets": "packet",
    "bunch": "bunch", "bunches": "bunch",
    "sprig": "sprig", "sprigs": "sprig",
    "stalk": "stalk", "stalks": "stalk",
    "stick": "stick", "sticks": "stick",
    "slice": "slice", "slices": "slice",
    "piece": "piece", "pieces": "piece",
    "head": "head", "heads": "head",
    "bulb": "bulb", "bulbs": "bulb",
    "ear": "ear", "ears": "ear",
    "fillet": "fillet", "fillets": "fillet",
    "breast": "breast", "breasts": "breast",
    "thigh": "thigh", "thighs": "thigh",
    "leaf": "leaf", "leaves": "leaf",
    "strip": "strip", "strips": "strip",
    "sheet": "sheet", "sheets": "sheet",
    "scoop": "scoop", "scoops": "scoop",
    "bag": "bag", "bags": "bag",
    "box": "box", "boxes": "box",
    "jar": "jar", "jars": "jar",
    "bottle": "bottle", "bottles": "bottle",
    "block": "block", "blocks": "block",
    "inch": "inch", "inches": "inch",
    "pinch": "pinch", "pinches": "pinch",
    "dash": "dash", "dashes": "dash",
    "drop": "drop", "drops": "drop",
    "handful": "handful", "handfuls": "handful",
}

_COUNT_LIKE_UNITS = frozenset({
    "piece", "whole", "large", "medium", "small", "item", "clove", "breast", "thigh",
})

_NON_INGREDIENT_UNITS = frozenset({
    "second", "seconds", "sec", "secs", "minute", "minutes", "min", "mins",
    "hour", "hours", "hr", "hrs", "degree", "degrees", "f", "c",
    "serving", "servings", "serve", "serves", "portion", "portions",
    "cal", "kcal", "calories", "step", "steps", "part", "parts",
    "day", "days", "week", "weeks", "month", "months", "year", "years", "ago",
    "star", "stars", "rating", "ratings", "score", "scores",
    "point", "points", "pts", "out", "percent",
    "would", "will", "recommend", "recommended",
    "like", "likes", "view", "views", "comment", "comments",
    "share", "shares", "save", "saves", "vote", "votes", "review", "reviews",
    "way", "ways", "reason", "reasons", "tip", "tips", "trick", "tricks",
    "hack", "hacks", "ingredient", "ingredients", "recipe", "recipes",
    "episode", "episodes", "ep", "version", "versions",
})

_FLEXIBLE_PHRASES = (
    "to taste", "as needed", "as desired", "for garnish", "optional",
)

_CAPTION_STOP_HEADER = re.compile(
    r"^(?:instructions?|directions?|method|steps?|preparation|"
    r"how\s+to\s+(?:make|cook|prepare)|notes?|tips?|"
    r"serving(?:\s+suggestions?)?|storage|nutrition(?:al\s+info)?|"
    r"macros?|equipment|tools?|ratings?|reviews?|scores?|verdict)\s*:?$",
    re.IGNORECASE,
)

_CAPTION_INGREDIENTS_HEADER = re.compile(
    r"^(?:ingredients?(?:\s+list)?|what\s+you(?:'ll|\s+will)?\s+need|"
    r"you(?:'ll|\s+will)?\s+need|shopping\s+list)\s*:?$",
    re.IGNORECASE,
)

_CAPTION_INGREDIENTS_FOR_HEADER = re.compile(
    r"^ingredients?\s+for\s+(?:the\s+)?([A-Za-z][A-Za-z0-9 &/'-]{0,40}?)\s*:?$",
    re.IGNORECASE,
)

_CAPTION_FOR_COMPONENT_HEADER = re.compile(
    r"^for\s+(?:the\s+)?([A-Za-z][A-Za-z0-9 &/'-]{0,36}?)\s*:?$",
    re.IGNORECASE,
)

_CAPTION_METADATA_LINE = re.compile(
    r"^(?:serves?|servings?|yields?|prep(?:\s+time)?|cook(?:\s+time)?|"
    r"total(?:\s+time)?|calories|protein|carbs|fat|macros|time|"
    r"difficulty|course|cuisine|tags|ratings?|scores?|reviews?|"
    r"views?|likes?|comments?|date|posted|updated)\s*(?:[:\-]|\s+\d)",
    re.IGNORECASE,
)

_CAPTION_RATING_SCORE_DATE_LINE = re.compile(
    r"(?:"
    r"\b\d+\.\d+\s*/\s*(?:5|10|100)\b"
    r"|\b\d{1,2}/\d{1,2}/\d{2,4}\b"
    r"|\b\d{4}-\d{1,2}-\d{1,2}\b"
    r"|\b(?:\d+(?:\.\d+)?|one|two|three|four|five|six|seven|eight|nine|ten)\s*[- ]?\s*stars?\b"
    r"|\b(?:\d+(?:\.\d+)?|one|two|three|four|five|six|seven|eight|nine|ten)\s+out\s+of\s+\d+\b"
    r"|\bwould\s+(?:definitely\s+)?make\s+(?:this\s+)?again\b"
    r"|\b(?:days?|weeks?|months?|years?)\s+ago\b"
    r"|\bserves?\s+\d+\b"
    r"|\b\d+(?:\s*(?:-|to)\s*\d+)?\s+servings?\b"
    r")",
    re.IGNORECASE,
)
_CAPTION_SLASH_SCORE_RE = re.compile(r"\b(\d+)\s*/\s*(5|10|100)\b")

_KNOWN_SECTION_HEADERS = frozenset({
    "garnish", "garnishes",
    "topping", "toppings",
    "sauce", "glaze", "marinade", "dressing", "dip", "gravy",
    "filling", "crust", "dough", "batter", "frosting", "icing", "streusel", "crumble",
    "seasoning", "seasonings", "spice mix", "rub",
    "dry", "wet", "dry ingredients", "wet ingredients",
    "assembly", "to serve", "serve with", "optional", "optional toppings",
    "main", "base",
})

_ABBREVIATED_UNITS = (
    "fl oz", "tbsp", "tbs", "tsp", "oz", "lbs", "lb",
    "kg", "mg", "ml", "dl", "pt", "qt", "gal", "pkg", "c", "g", "l",
)

_CAPTION_CTA_LINE = re.compile(
    r"\b(?:comment|follow|link\s+in\s+(?:my\s+)?bio|save\s+this|"
    r"save\s+(?:for\s+later|the\s+recipe|it)|dm|tag|"
    r"like\s+and\s+(?:follow|subscribe)|full\s+recipe\s+(?:is\s+)?(?:in|on)|"
    r"subscribe|bookmark\s+this|share\s+this)\b",
    re.IGNORECASE,
)

_IMPERATIVE_COOKING_VERB = re.compile(
    r"^(?:add|arrange|bake|beat|blend|boil|braise|bring|broil|"
    r"brown\s+(?:the|for|in|on|until)|brush|chill|chop|coat|combine|cook|"
    r"cool\s+(?:the|down|for|until|completely)|cover|cut|dice|dip|divide|"
    r"drain|drizzle|enjoy|flip|fold|fry|garnish\s+|grill|heat|knead|layer|"
    r"let|line|marinate|melt|microwave|mince|mix|pat|peel|place|pour|"
    r"preheat|press|put|reduce|refrigerate|remove|repeat|rest|rinse|roast|"
    r"roll|saute|sauté|scoop|sear|season|serve|set|shake|shape|simmer|"
    r"slice|spoon|spread|sprinkle|steam|stir|taste|toast|top|toss|"
    r"transfer|turn|warm\s+(?:the|up|in|on|for|until)|whisk|wrap)\b",
    re.IGNORECASE,
)

_CAPTION_WORD_NUMBERS: dict[str, str] = {
    "one": "1",
    "two": "2",
    "three": "3",
    "four": "4",
    "five": "5",
    "six": "6",
    "seven": "7",
    "eight": "8",
    "nine": "9",
    "ten": "10",
    "eleven": "11",
    "twelve": "12",
    "half": "1/2",
    "a half": "1/2",
    "half a": "1/2",
    "half an": "1/2",
    "quarter": "1/4",
    "a quarter": "1/4",
    "quarter of a": "1/4",
    "dozen": "12",
    "a dozen": "12",
}
_CAPTION_NUM_ATOM = r"(?:\d+\s+\d+/\d+|\d+/\d+|\d+(?:\.\d+)?)"
_CAPTION_WORD_QTY_ATOM = (
    "(?:"
    + "|".join(re.escape(word) for word in sorted(_CAPTION_WORD_NUMBERS, key=len, reverse=True))
    + ")"
)
_CAPTION_NUM_RANGE = rf"{_CAPTION_NUM_ATOM}(?:\s*(?:-|to)\s*{_CAPTION_NUM_ATOM})?"
_CAPTION_WORD_RANGE = rf"{_CAPTION_WORD_QTY_ATOM}(?:\s*(?:-|to)\s*{_CAPTION_WORD_QTY_ATOM})?"
_CAPTION_LEADING_QTY = re.compile(
    rf"^(?:(?P<num_qty>{_CAPTION_NUM_RANGE})(?P<num_sep>\s*)(?:\((?P<num_paren>[^)]{{1,24}})\))?\s*(?P<num_rest>.+)"
    rf"|(?P<word_qty>{_CAPTION_WORD_RANGE})\s+(?:\((?P<word_paren>[^)]{{1,24}})\)\s*)?(?P<word_rest>.+))$",
    re.IGNORECASE,
)
_CAPTION_TRAILING_QTY = re.compile(
    rf"^(?P<name>[A-Za-z][A-Za-z0-9 ,/'()-]{{1,45}}?)\s*(?::|-)\s*"
    rf"(?P<qty>{_CAPTION_NUM_RANGE}|{_CAPTION_WORD_RANGE}\b)"
    r"(?:\s*(?P<unit_and_more>.+))?$",
    re.IGNORECASE,
)
_CAPTION_UNIT_ALT = "|".join(
    re.escape(alias)
    for alias in sorted(_UNIT_ALIASES, key=len, reverse=True)
)
_CAPTION_UNIT_REGEX = re.compile(
    rf"^(?P<unit>{_CAPTION_UNIT_ALT})\.?(?:\s+(?:of\s+)?(?P<rest>.+)|$)",
    re.IGNORECASE,
)
_QTY_UNIT_ABBREV_PERIOD_RE = re.compile(
    rf"(?<!\w)(?P<qty>{_CAPTION_NUM_RANGE}\s*|{_CAPTION_WORD_RANGE}\s+)(?P<unit>"
    + "|".join(re.escape(unit) for unit in sorted(_ABBREVIATED_UNITS, key=len, reverse=True))
    + r")\.(?=\s|$|[),;])",
    re.IGNORECASE,
)
_EMOJI_STRIP_RE = re.compile(
    r"[\U0001F1E0-\U0001F1FF\U0001F300-\U0001F64F\U0001F680-\U0001F6FF"
    r"\U0001F700-\U0001F7FF\U0001F900-\U0001F9FF\U0001FA70-\U0001FAFF"
    r"\u2600-\u27BF\uFE0F\u200D]+"
)
_TRAILING_HASHTAGS_RE = re.compile(r"(?:\s*#[A-Za-z][A-Za-z0-9_]*|\s+#[0-9_]+)+\s*$")
_LEADING_BULLET_RE = re.compile(r"^(?:[•·▪▫▸▹◦⁃\-*+☐☑✅✔]|\[[ xX]?\])+\s*")


@dataclass(frozen=True)
class CaptionIngredient:
    """One ingredient line parsed deterministically from a video or slideshow caption."""

    component: str | None
    quantity: str | None
    unit: str | None
    name: str
    notes: str | None = None
    flexible: bool = False


def _build_caption_content(
    *,
    title: str | None = None,
    description: str | None = None,
    notes: str = "",
) -> str:
    """Build line-preserving caption context."""

    parts: list[str] = []
    if title and title.strip():
        parts.append(f"VIDEO TITLE: {title.strip()}")
    if description and description.strip():
        parts.append(f"VIDEO DESCRIPTION (PRIMARY CAPTION SOURCE):\n{description.strip()}")
    if notes and notes.strip():
        parts.append(f"ADDITIONAL NOTES FROM USER:\n{notes.strip()}")
    return "\n\n".join(parts)


def _build_combined_source_content(
    *,
    title: str | None = None,
    description: str | None = None,
    transcript: str | None = None,
    notes: str = "",
) -> str:
    """Place caption ahead of spoken audio so speech fills only caption gaps."""

    parts: list[str] = []
    if title and title.strip():
        parts.append(f"VIDEO TITLE: {title.strip()}")
    if description and description.strip():
        parts.append(f"VIDEO DESCRIPTION (PRIMARY CAPTION SOURCE):\n{description.strip()}")
    if transcript and transcript.strip():
        parts.append(
            "SPOKEN CONTENT (from audio — fill only gaps left by the caption):\n"
            f"{transcript.strip()}"
        )
    if notes and notes.strip():
        parts.append(f"ADDITIONAL NOTES FROM USER:\n{notes.strip()}")
    return "\n\n".join(parts)


def _build_confidence_content(
    *,
    title: str | None = None,
    description: str | None = None,
    transcript: str | None = None,
    notes: str = "",
) -> str:
    """Build the pre-caption-priority layout the confidence heuristics are tuned on.

    The model reads the caption-priority layout; the word-count and metadata
    checks keep their original inputs so header wording cannot move a threshold.
    """

    parts: list[str] = []
    if title:
        parts.append(f"VIDEO TITLE: {title}")
    if description:
        parts.append(f"VIDEO DESCRIPTION: {description}")
    if transcript is not None:
        parts.append(f"SPOKEN CONTENT (from audio):\n{transcript}")
    content = "\n\n".join(parts)
    if notes:
        content = f"{content}\n\nADDITIONAL NOTES FROM USER:\n{notes}"
    return content


def _strip_trailing_hashtags_and_emojis(text: str) -> str:
    cleaned = _EMOJI_STRIP_RE.sub(" ", text or "")
    cleaned = _TRAILING_HASHTAGS_RE.sub("", cleaned)
    return re.sub(r"\s+", " ", cleaned).strip()


def _normalize_caption_qty_str(raw_qty: str) -> str:
    collapsed = re.sub(r"\s+", " ", raw_qty.strip())
    parts = re.split(r"\s*(?:-|to)\s*", collapsed, flags=re.IGNORECASE)
    mapped = [_CAPTION_WORD_NUMBERS.get(part.strip().lower(), part.strip()) for part in parts]
    return "-".join(mapped) if len(mapped) == 2 else mapped[0]


def _normalize_ingredient_key(name: str, *, strip_prep: bool = False) -> str:
    cleaned = _strip_trailing_hashtags_and_emojis(name or "").lower()
    cleaned = re.sub(r"#[a-z0-9_]+", " ", cleaned)
    cleaned = re.sub(r"\([^)]*\)", " ", cleaned)
    cleaned = re.sub(r"[^a-z0-9\s]", " ", cleaned)
    tokens = [token for token in cleaned.split() if token]
    if strip_prep:
        stripped = [token for token in tokens if token not in _INGREDIENT_PREP_TOKENS]
        if stripped:
            tokens = stripped
    normalized: list[str] = []
    for token in tokens:
        if len(token) > 4 and token.endswith("ies"):
            normalized.append(token[:-3] + "y")
        elif len(token) > 4 and token.endswith(("ches", "shes", "xes", "zes", "sses", "oes")):
            normalized.append(token[:-2])
        elif len(token) > 3 and token.endswith("s") and not token.endswith("ss"):
            normalized.append(token[:-1])
        else:
            normalized.append(token)
    return " ".join(normalized)


def _normalize_component_key(name: str | None) -> str:
    cleaned = (name or "").strip().lower()
    cleaned = re.sub(r"^(?:ingredients?\s+)?(?:for\s+)?(?:the\s+)?", "", cleaned)
    cleaned = re.sub(r"[^a-z0-9\s]", " ", cleaned)
    return " ".join(cleaned.split())


def _canonical_unit(unit: str | None) -> str | None:
    if not unit:
        return None
    cleaned = re.sub(r"\s+", " ", unit.strip().lower()).rstrip(".")
    if not cleaned:
        return None
    if cleaned in _UNIT_ALIASES:
        return _UNIT_ALIASES[cleaned]
    if len(cleaned) > 3 and cleaned.endswith("s") and not cleaned.endswith("ss"):
        singular = cleaned[:-1]
        return _UNIT_ALIASES.get(singular, singular)
    return cleaned


def _normalize_caption_typography(text: str) -> str:
    text = text.replace("\r\n", "\n").replace("\r", "\n")
    text = text.replace("⁄", "/").replace("–", "-").replace("—", "-")
    for glyph, fraction in _CAPTION_VULGAR_FRACTIONS.items():
        text = re.sub(rf"(\d)\s*{re.escape(glyph)}", rf"\1 {fraction}", text)
        text = text.replace(glyph, fraction)
    return text


def _parse_numeric_quantity(value: str | None) -> tuple[Fraction, Fraction] | None:
    if value is None:
        return None
    normalized = _normalize_caption_typography(str(value)).strip().lower()
    if not normalized:
        return None
    parts = re.split(r"\s*(?:-|to)\s*", normalized)
    if len(parts) not in (1, 2):
        return None

    def _parse_atom(atom: str) -> Fraction | None:
        atom = _CAPTION_WORD_NUMBERS.get(atom.strip(), atom.strip())
        if not re.fullmatch(r"(?:\d+(?:\.\d+)?|\d+/\d+|\d+\s+\d+/\d+)", atom):
            return None
        try:
            return sum((Fraction(piece) for piece in atom.split()), Fraction(0))
        except (ValueError, ZeroDivisionError):
            return None

    first = _parse_atom(parts[0])
    if first is None:
        return None
    if len(parts) == 1:
        return first, first
    second = _parse_atom(parts[1])
    if second is None:
        return None
    return (first, second) if first <= second else (second, first)


def _split_ingredient_name_and_notes(raw_name: str) -> tuple[str, str | None]:
    cleaned = _strip_trailing_hashtags_and_emojis(raw_name).rstrip(",;:")
    if "," in cleaned:
        head, tail = cleaned.split(",", 1)
        head = _strip_trailing_hashtags_and_emojis(head)
        tail = _strip_trailing_hashtags_and_emojis(tail)
        if head and tail:
            return head, tail
    return cleaned, None


def _strip_unit_abbrev_periods(line: str) -> str:
    return _QTY_UNIT_ABBREV_PERIOD_RE.sub(r"\g<qty>\g<unit>", line)


def _is_bare_qty_and_optional_unit(text: str) -> bool:
    """Return True when text is only a quantity (and optional unit) with no ingredient name."""

    cleaned = _strip_unit_abbrev_periods(text).strip()
    if not cleaned:
        return False
    qty_only = re.fullmatch(
        rf"(?:{_CAPTION_NUM_RANGE}|{_CAPTION_WORD_RANGE})(?:\s+(?P<tail>.+))?",
        cleaned,
        re.IGNORECASE,
    )
    if not qty_only:
        attached = re.fullmatch(
            rf"{_CAPTION_NUM_RANGE}\s*(?P<unit>{_CAPTION_UNIT_ALT})\.?",
            cleaned,
            re.IGNORECASE,
        )
        return attached is not None
    tail = (qty_only.group("tail") or "").strip()
    if not tail:
        return True
    unit_match = _CAPTION_UNIT_REGEX.match(tail)
    return bool(unit_match and not unit_match.group("rest"))


def _is_rating_score_or_date_line(line: str, *, in_ingredients: bool) -> bool:
    if _CAPTION_RATING_SCORE_DATE_LINE.search(line):
        return True
    for match in _CAPTION_SLASH_SCORE_RE.finditer(line):
        num, denom = int(match.group(1)), int(match.group(2))
        if num == 0 or num >= denom or denom == 100:
            return True
        after = line[match.end() :].lstrip()
        if not after:
            return True
        unit_match = _CAPTION_UNIT_REGEX.match(after)
        if unit_match:
            candidate_unit = unit_match.group("unit").strip().lower()
            if candidate_unit != "c" or (unit_match.group("rest") or "").strip():
                continue
        if match.start() == 0 and in_ingredients:
            first_word = re.match(r"^([A-Za-z]+)", after)
            if first_word and first_word.group(1).lower() not in _NON_INGREDIENT_UNITS:
                continue
        return True
    return False


def _is_instruction_or_prose_line(line: str) -> bool:
    if re.match(r"^(?:\d+[.)]\s+[A-Za-z]|step\s+\d+\b)", line, re.IGNORECASE):
        return True
    cleaned = _strip_unit_abbrev_periods(line)
    if re.search(r"[.!?]\s+[A-Za-z]", cleaned):
        return True
    if _TEMPERATURE.search(line) or _DURATION.search(line):
        return True
    if _IMPERATIVE_COOKING_VERB.match(line):
        return True
    words = re.findall(r"[A-Za-z0-9']+", cleaned)
    if cleaned.endswith((".", "!")) and len(words) >= 4:
        return True
    return False


def _parse_caption_ingredients(
    caption: str | None,
    *,
    component_names: Collection[str] | None = None,
) -> list[CaptionIngredient]:
    """Deterministically parse stated ingredient lines and components from a caption."""

    if not caption or not caption.strip():
        return []

    normalized = _normalize_caption_typography(caption)
    extracted_comp_keys = {
        key
        for raw_name in (component_names or ())
        if (key := _normalize_component_key(str(raw_name)))
    }
    items: list[CaptionIngredient] = []
    in_ingredients = False
    in_explicit_ingredients = False
    current_component: str | None = None
    pending_component: str | None = None

    for raw_line in normalized.splitlines():
        line = re.sub(r"\s+", " ", _EMOJI_STRIP_RE.sub(" ", raw_line)).strip()
        line = _LEADING_BULLET_RE.sub("", line).strip()
        line = line.strip("*_").strip()
        if not line:
            continue
        if line.startswith(("http://", "https://", "www.")):
            continue
        if all(token.startswith(("#", "@")) for token in line.split()):
            continue
        line = _TRAILING_HASHTAGS_RE.sub("", line).strip()
        if not line:
            continue
        if _CAPTION_CTA_LINE.search(line):
            pending_component = None
            continue
        if _CAPTION_METADATA_LINE.match(line):
            pending_component = None
            continue
        if _is_rating_score_or_date_line(line, in_ingredients=in_ingredients):
            pending_component = None
            continue
        if _CAPTION_STOP_HEADER.match(line):
            in_ingredients = False
            in_explicit_ingredients = False
            current_component = None
            pending_component = None
            continue
        if _CAPTION_INGREDIENTS_HEADER.match(line):
            in_ingredients = True
            in_explicit_ingredients = True
            current_component = None
            pending_component = None
            continue

        ing_for_match = _CAPTION_INGREDIENTS_FOR_HEADER.match(line)
        if ing_for_match:
            in_ingredients = True
            in_explicit_ingredients = True
            current_component = ing_for_match.group(1).strip()
            pending_component = None
            continue

        for_comp_match = _CAPTION_FOR_COMPONENT_HEADER.match(line)
        if for_comp_match and not _is_instruction_or_prose_line(line):
            comp_label = for_comp_match.group(1).strip()
            if len(comp_label.split()) <= 4 and (line.endswith(":") or in_ingredients):
                in_ingredients = True
                current_component = comp_label
                pending_component = None
                continue

        if (
            line.endswith(":")
            and not re.match(r"^\d", line)
            and not _is_instruction_or_prose_line(line[:-1].strip())
        ):
            header_label = line[:-1].strip()
            if header_label and len(header_label.split()) <= 5 and not re.search(r"[.!?]", header_label):
                if in_ingredients:
                    current_component = header_label
                else:
                    pending_component = header_label
                continue

        # Inline "Header: ingredient" lines switch sections only when the prefix
        # matches a known section header or an extracted component name, while
        # keeping "Name: qty ..." lines as trailing-quantity ingredients.
        if ":" in line and not line.endswith(":"):
            raw_prefix, raw_remainder = line.split(":", 1)
            prefix = raw_prefix.strip()
            remainder = raw_remainder.strip()
            if prefix and remainder and not re.match(r"^\d", prefix):
                if _CAPTION_STOP_HEADER.match(prefix):
                    in_ingredients = False
                    in_explicit_ingredients = False
                    current_component = None
                    pending_component = None
                    continue
                if _CAPTION_INGREDIENTS_HEADER.match(prefix):
                    in_ingredients = True
                    in_explicit_ingredients = True
                    current_component = None
                    pending_component = None
                    line = remainder
                elif (ing_for_prefix := _CAPTION_INGREDIENTS_FOR_HEADER.match(prefix)):
                    in_ingredients = True
                    in_explicit_ingredients = True
                    current_component = ing_for_prefix.group(1).strip()
                    pending_component = None
                    line = remainder
                elif (for_comp_prefix := _CAPTION_FOR_COMPONENT_HEADER.match(prefix)):
                    comp_label = for_comp_prefix.group(1).strip()
                    if len(comp_label.split()) <= 4 and not _is_bare_qty_and_optional_unit(remainder):
                        in_ingredients = True
                        current_component = comp_label
                        pending_component = None
                        line = remainder
                else:
                    prefix_key = _normalize_component_key(prefix)
                    if (
                        prefix_key
                        and (prefix_key in extracted_comp_keys or prefix_key in _KNOWN_SECTION_HEADERS)
                        and not _is_bare_qty_and_optional_unit(remainder)
                    ):
                        if in_ingredients:
                            current_component = prefix
                        else:
                            pending_component = prefix
                        line = remainder

        if _is_instruction_or_prose_line(line):
            in_ingredients = False
            in_explicit_ingredients = False
            pending_component = None
            continue

        # Pattern 1: leading quantity (number, fraction, or word number) + optional unit + name.
        qty_match = _CAPTION_LEADING_QTY.match(line)
        if qty_match:
            raw_qty = qty_match.group("num_qty") or qty_match.group("word_qty") or ""
            qty_str = _normalize_caption_qty_str(raw_qty)
            num_sep = qty_match.group("num_sep")
            paren = (qty_match.group("num_paren") or qty_match.group("word_paren") or "").strip() or None
            rest = (qty_match.group("num_rest") or qty_match.group("word_rest") or "").strip()
            # Reject percentage/degree-led lines (e.g. "100% delicious") and score/date ratios (e.g. "7/7", "12/25").
            if rest.startswith(("%", "°")):
                pending_component = None
                continue
            ratio_match = re.fullmatch(r"(\d+)/(\d+)", qty_str)
            if ratio_match:
                num, denom = int(ratio_match.group(1)), int(ratio_match.group(2))
                if num == 0 or denom == 0 or (denom not in (2, 3, 4, 8) and (num >= denom or denom > 16)):
                    pending_component = None
                    continue
            unit_str: str | None = None
            name_raw = rest
            unit_match = _CAPTION_UNIT_REGEX.match(rest)
            if unit_match and unit_match.group("rest"):
                candidate_unit = unit_match.group("unit").strip()
                candidate_rest = unit_match.group("rest").strip()
                if candidate_rest:
                    unit_str = candidate_unit
                    name_raw = candidate_rest

            # Reject time/temperature/serving/rating/score values such as "20 minutes", "4 servings", or "5 stars".
            # Allow "c" as cup in ingredient context when it follows a quantity and precedes an ingredient name.
            first_word = re.match(r"^([A-Za-z]+)", rest)
            if first_word:
                first_lower = first_word.group(1).lower()
                if first_lower in _NON_INGREDIENT_UNITS:
                    first_name_word = re.match(r"^([A-Za-z]+)", name_raw)
                    if not (
                        first_lower == "c"
                        and unit_str is not None
                        and first_name_word is not None
                        and first_name_word.group(1).lower() not in _NON_INGREDIENT_UNITS
                        and not _TEMPERATURE.search(line)
                    ):
                        pending_component = None
                        continue

            # When a number is directly attached to letters without whitespace (e.g. "100g flour"),
            # require a recognized unit so ordinals/multipliers ("3rd time", "5x better") are rejected.
            if qty_match.group("num_qty") and not num_sep and not paren and unit_str is None:
                pending_component = None
                continue

            # Reject prose clauses with embedded measurements outside parentheses
            # (e.g. "1 cup rice and 2 cups water"), while keeping metric conversions like "(120g)".
            if _MEASUREMENT_PATTERN.search(re.sub(r"\([^)]*\)", "", name_raw)):
                pending_component = None
                continue

            name, notes = _split_ingredient_name_and_notes(name_raw)
            if paren:
                notes = f"{paren}, {notes}" if notes else paren
            if not name or not re.search(r"[A-Za-z]", name) or len(name) > 80:
                pending_component = None
                continue

            # Require a known unit to implicitly start an ingredient block; unitless
            # counted items (like "2 eggs" or "two eggs") are accepted once inside an ingredient block.
            if unit_str is not None:
                if not in_ingredients:
                    in_ingredients = True
                    if pending_component:
                        current_component = pending_component
                pending_component = None
                items.append(
                    CaptionIngredient(
                        component=current_component,
                        quantity=qty_str,
                        unit=unit_str,
                        name=name,
                        notes=notes,
                    )
                )
                continue
            if in_ingredients or pending_component:
                if len(name.split()) <= 6:
                    if not in_ingredients and pending_component:
                        in_ingredients = True
                        current_component = pending_component
                    pending_component = None
                    items.append(
                        CaptionIngredient(
                            component=current_component,
                            quantity=qty_str,
                            unit=None,
                            name=name,
                            notes=notes,
                        )
                    )
                    continue

        if not in_ingredients:
            pending_component = None
            continue

        # Pattern 2: trailing quantity inside an ingredient section (e.g. "salt: 1 tsp", "flour - 2 cups").
        trailing = _CAPTION_TRAILING_QTY.match(line)
        if trailing:
            qty_str = _normalize_caption_qty_str(trailing.group("qty"))
            unit_tail = (trailing.group("unit_and_more") or "").strip()
            unit_str = None
            if unit_tail:
                unit_match = _CAPTION_UNIT_REGEX.match(unit_tail)
                if unit_match:
                    unit_str = unit_match.group("unit").strip()
                elif unit_tail.split()[0].lower() in _NON_INGREDIENT_UNITS:
                    continue
                else:
                    unit_str = unit_tail
            name, notes = _split_ingredient_name_and_notes(trailing.group("name"))
            if name and re.search(r"[A-Za-z]", name):
                items.append(
                    CaptionIngredient(
                        component=current_component,
                        quantity=qty_str,
                        unit=unit_str,
                        name=name,
                        notes=notes,
                    )
                )
                continue

        # Plain unstated item only inside an explicit Ingredients section (e.g. "cilantro", "water").
        # Ambiguous "UnknownHeader: text" lines without a trailing quantity are skipped.
        if not in_explicit_ingredients or ":" in line:
            continue
        words = re.findall(r"[A-Za-z0-9']+", line)
        if not words or len(words) > 6 or len(line) > 60 or not re.search(r"[A-Za-z]", line):
            continue
        if re.search(r"[!?]", line):
            continue
        lower_line = line.lower()
        flexible_phrase = next((phrase for phrase in _FLEXIBLE_PHRASES if phrase in lower_line), None)
        name, notes = _split_ingredient_name_and_notes(line)
        if flexible_phrase and flexible_phrase in name.lower():
            stripped_name = re.sub(
                rf"\b{re.escape(flexible_phrase)}\b", "", name, flags=re.IGNORECASE
            ).strip(" ,;:-()")
            if stripped_name:
                name = stripped_name
                notes = f"{flexible_phrase}, {notes}" if notes and flexible_phrase not in notes.lower() else (notes or flexible_phrase)
        if not name or not re.search(r"[A-Za-z]", name):
            continue
        items.append(
            CaptionIngredient(
                component=current_component,
                quantity=None,
                unit=None,
                name=name,
                notes=notes,
                flexible=flexible_phrase is not None,
            )
        )

    return items


def _caption_amount_matches(cap_ing: CaptionIngredient, ext_ing: dict) -> bool:
    """Return whether an extracted ingredient preserves the caption's stated amount and unit."""

    if cap_ing.quantity is None:
        return True
    ext_qty_raw = ext_ing.get("quantity")
    if is_missing_quantity(ext_qty_raw):
        return False

    cap_num = _parse_numeric_quantity(cap_ing.quantity)
    ext_num = _parse_numeric_quantity(str(ext_qty_raw))
    if cap_num is not None and ext_num is not None:
        if abs(cap_num[0] - ext_num[0]) > Fraction(1, 1000) or abs(cap_num[1] - ext_num[1]) > Fraction(1, 1000):
            return False
    else:
        if str(cap_ing.quantity).strip().lower() != str(ext_qty_raw).strip().lower():
            return False

    cap_unit = _canonical_unit(cap_ing.unit)
    ext_unit = _canonical_unit(
        str(ext_ing.get("unit")) if ext_ing.get("unit") is not None else None
    )
    if cap_unit == ext_unit:
        return True
    if cap_unit is not None and ext_unit is None:
        ext_name_tokens = set(_normalize_ingredient_key(str(ext_ing.get("name") or "")).split())
        if cap_unit in ext_name_tokens:
            return True
        return False
    if cap_unit is None and ext_unit is not None:
        cap_name_tokens = set(_normalize_ingredient_key(cap_ing.name).split())
        if ext_unit in _COUNT_LIKE_UNITS or ext_unit in cap_name_tokens:
            return True
        return False
    return False


def _format_caption_ingredient(cap_ing: CaptionIngredient) -> str:
    parts = [part for part in (cap_ing.quantity, cap_ing.unit, cap_ing.name) if part]
    label = " ".join(parts)
    if cap_ing.component:
        return f"{cap_ing.component}: {label}"
    return label


def _format_extracted_amount(ext_ing: dict) -> str:
    qty = ext_ing.get("quantity")
    if is_missing_quantity(qty):
        return "no stated amount"
    unit = str(ext_ing.get("unit") or "").strip()
    return f"{str(qty).strip()} {unit}".strip()


_MAX_CAPTION_WARNINGS = max(1, MAX_SOURCE_WARNINGS - 1)
_MAX_DUPLICATE_GROUP_SIZE = 8
_OVERFLOW_MISMATCH_TEMPLATE = (
    "Additional caption amounts differ ({listed}); compare with the original before cooking."
)
_MISSING_CAPTION_TEMPLATE = (
    "Caption also lists {listed}, which wasn't matched in the extracted ingredients; "
    "compare with the original before cooking."
)
_AMBIGUOUS_CAPTION_TEMPLATE = (
    "Caption ingredient amounts need a quick check ({listed}); "
    "compare with the original before cooking."
)


def _pack_warning_chunks(
    items: list[str],
    template: str,
    *,
    chunk_size: int | None = 5,
    max_chars: int = MAX_SOURCE_WARNING_CHARS,
) -> list[str]:
    unique = list(dict.fromkeys(entry.strip() for entry in items if entry and entry.strip()))
    if not unique:
        return []
    overhead = len(template.format(listed=""))
    max_payload = max(40, max_chars - overhead)
    chunks: list[list[str]] = []
    current: list[str] = []
    current_len = 0
    for entry in unique:
        sep = 2 if current else 0
        exceeds_count = chunk_size is not None and len(current) >= chunk_size
        exceeds_chars = bool(current) and (current_len + sep + len(entry) > max_payload)
        if exceeds_count or exceeds_chars:
            chunks.append(current)
            current = [entry]
            current_len = len(entry)
        else:
            current.append(entry)
            current_len += sep + len(entry)
    if current:
        chunks.append(current)
    return [template.format(listed=", ".join(chunk)) for chunk in chunks]


def _format_caption_warnings(
    mismatch_entries: list[tuple[str, str]],
    missing_lines: list[str],
    ambiguous_lines: list[str],
    *,
    max_warnings: int = _MAX_CAPTION_WARNINGS,
    max_chars: int = MAX_SOURCE_WARNING_CHARS,
) -> list[str]:
    """Group caption warnings so every affected ingredient fits inside review's warning cap."""

    unique_mismatches = list(dict.fromkeys(mismatch_entries))
    unique_missing = list(dict.fromkeys(entry.strip() for entry in missing_lines if entry and entry.strip()))
    unique_ambiguous = list(dict.fromkeys(entry.strip() for entry in ambiguous_lines if entry and entry.strip()))

    def _individual_warnings(count: int) -> list[str]:
        return [
            f"Caption lists {cap_label} (extracted: {ext_label}); "
            "compare with the original before cooking."
            for cap_label, ext_label in unique_mismatches[:count]
        ]

    default_individual = min(6, len(unique_mismatches))
    default_overflow = [cap_label for cap_label, _ in unique_mismatches[default_individual:]]
    default_warnings = (
        _individual_warnings(default_individual)
        + _pack_warning_chunks(default_overflow, _OVERFLOW_MISMATCH_TEMPLATE, chunk_size=5, max_chars=max_chars)
        + _pack_warning_chunks(unique_missing, _MISSING_CAPTION_TEMPLATE, chunk_size=5, max_chars=max_chars)
        + _pack_warning_chunks(unique_ambiguous, _AMBIGUOUS_CAPTION_TEMPLATE, chunk_size=5, max_chars=max_chars)
    )
    if len(default_warnings) <= max_warnings:
        return list(dict.fromkeys(default_warnings))

    for individual_count in range(default_individual, -1, -1):
        group_slots = max_warnings - individual_count
        overflow_labels = [cap_label for cap_label, _ in unique_mismatches[individual_count:]]
        active_groups = [
            (items, template)
            for items, template in (
                (overflow_labels, _OVERFLOW_MISMATCH_TEMPLATE),
                (unique_missing, _MISSING_CAPTION_TEMPLATE),
                (unique_ambiguous, _AMBIGUOUS_CAPTION_TEMPLATE),
            )
            if items
        ]
        if not active_groups:
            return list(dict.fromkeys(_individual_warnings(individual_count)))
        if len(active_groups) > group_slots:
            continue
        min_packed = [
            _pack_warning_chunks(items, template, chunk_size=None, max_chars=max_chars)
            for items, template in active_groups
        ]
        min_slots = [len(packed) for packed in min_packed]
        if sum(min_slots) > group_slots and individual_count > 0:
            continue

        alloc = list(min_slots)
        extra = max(0, group_slots - sum(alloc))
        for _ in range(extra):
            best_idx = max(
                range(len(active_groups)),
                key=lambda i: len(active_groups[i][0]) / alloc[i],
            )
            alloc[best_idx] += 1

        grouped_warnings: list[str] = []
        for idx, (items, template) in enumerate(active_groups):
            target_chunk = max(5, math.ceil(len(items) / alloc[idx]))
            packed = _pack_warning_chunks(items, template, chunk_size=target_chunk, max_chars=max_chars)
            if len(packed) > alloc[idx]:
                packed = min_packed[idx]
            grouped_warnings.extend(packed)

        combined = _individual_warnings(individual_count) + grouped_warnings
        if len(combined) <= max_warnings or individual_count == 0:
            return list(dict.fromkeys(combined))

    return list(dict.fromkeys(default_warnings))[:max_warnings]


def _check_caption_ingredients(recipe: dict | None, caption: str | None) -> list[str]:
    """Flag-only deterministic post-check comparing caption ingredients to extracted ones.

    - Never mutates ingredient amounts, never inserts ingredients, and never alters
      the recipe dict, ``lowConfidence``, or frame-recovery decisions.
    - Returns plain ``source_warning`` messages for review when a caption line's amount
      differs from a matched extracted ingredient, when a caption ingredient wasn't
      matched, or when duplicates/ambiguity make mapping uncertain.
    """

    if not isinstance(recipe, dict) or not caption:
        return []
    raw_components = recipe.get("components")
    if not isinstance(raw_components, list) or not raw_components:
        return []
    components = [c for c in raw_components if isinstance(c, dict)]
    if not components:
        return []
    extracted_component_names = [str(c.get("name") or "") for c in components]
    caption_ingredients = _parse_caption_ingredients(
        caption,
        component_names=extracted_component_names,
    )
    if not caption_ingredients:
        return []

    def _find_component_index(comp_name: str) -> tuple[int | None, bool]:
        target_key = _normalize_component_key(comp_name)
        if not target_key:
            return None, False
        exact_matches = [
            idx
            for idx, component in enumerate(components)
            if _normalize_component_key(str(component.get("name") or "")) == target_key
        ]
        if len(exact_matches) == 1:
            return exact_matches[0], False
        if len(exact_matches) > 1:
            return None, True
        # Unique substring/token match (e.g. "Topping" -> "Cinnamon Topping").
        target_tokens = set(target_key.split())
        partial_matches: list[int] = []
        for idx, component in enumerate(components):
            comp_key = _normalize_component_key(str(component.get("name") or ""))
            comp_tokens = set(comp_key.split())
            if comp_key and (
                target_tokens.issubset(comp_tokens) or comp_tokens.issubset(target_tokens)
            ):
                partial_matches.append(idx)
        if len(partial_matches) == 1:
            return partial_matches[0], False
        if len(partial_matches) > 1:
            return None, True
        return None, False

    def _find_all_ingredient_matches(
        cap_ing: CaptionIngredient,
        comp_indices: list[int],
    ) -> list[tuple[int, int]]:
        cap_exact = _normalize_ingredient_key(cap_ing.name, strip_prep=False)
        cap_core = _normalize_ingredient_key(cap_ing.name, strip_prep=True)
        cap_unit_canon = _canonical_unit(cap_ing.unit)
        cap_with_unit = (
            _normalize_ingredient_key(f"{cap_ing.name} {cap_unit_canon}", strip_prep=True)
            if cap_unit_canon
            else ""
        )

        direct_matches: list[tuple[int, int]] = []
        for ci in comp_indices:
            for ii, ext in enumerate(components[ci].get("ingredients") or []):
                if not isinstance(ext, dict):
                    continue
                ext_exact = _normalize_ingredient_key(str(ext.get("name") or ""), strip_prep=False)
                ext_core = _normalize_ingredient_key(str(ext.get("name") or ""), strip_prep=True)
                if (
                    (cap_exact and ext_exact == cap_exact)
                    or (cap_core and ext_core == cap_core)
                    or (cap_with_unit and ext_core == cap_with_unit)
                ):
                    direct_matches.append((ci, ii))
        if direct_matches:
            return direct_matches

        cap_tokens = set(cap_core.split())
        if not cap_tokens:
            return []
        is_compound_name = bool(re.search(r"\s+(?:and|&)\s+", cap_ing.name, flags=re.IGNORECASE))
        other_caption_cores = {
            _normalize_ingredient_key(other.name, strip_prep=True)
            for other in caption_ingredients
            if other is not cap_ing
        }
        subset_matches: list[tuple[int, int]] = []
        for ci in comp_indices:
            for ii, ext in enumerate(components[ci].get("ingredients") or []):
                if not isinstance(ext, dict):
                    continue
                ext_core = _normalize_ingredient_key(str(ext.get("name") or ""), strip_prep=True)
                if ext_core in other_caption_cores:
                    continue
                ext_tokens = set(ext_core.split())
                if ext_tokens and (
                    cap_tokens.issubset(ext_tokens)
                    or (not is_compound_name and ext_tokens.issubset(cap_tokens))
                ):
                    subset_matches.append((ci, ii))
        return subset_matches

    def _unstated_compound_covered(name: str, comp_indices: list[int]) -> bool:
        parts = [
            part.strip()
            for part in re.split(r"\s+(?:and|&)\s+", name, flags=re.IGNORECASE)
            if part.strip()
        ]
        if len(parts) < 2:
            return False
        existing_token_sets = [
            set(_normalize_ingredient_key(str(ext.get("name") or ""), strip_prep=True).split())
            for ci in comp_indices
            for ext in (components[ci].get("ingredients") or [])
            if isinstance(ext, dict)
        ]
        part_token_sets = [
            set(_normalize_ingredient_key(part, strip_prep=True).split())
            for part in parts
        ]
        if not all(part_token_sets):
            return False
        return all(
            any(part_tokens.issubset(row_tokens) for row_tokens in existing_token_sets)
            for part_tokens in part_token_sets
        )

    def _group_already_matches(
        cap_group: list[CaptionIngredient],
        ext_matches: list[tuple[int, int]],
    ) -> bool | None:
        if len(cap_group) > _MAX_DUPLICATE_GROUP_SIZE or len(ext_matches) > _MAX_DUPLICATE_GROUP_SIZE:
            return None
        if len(cap_group) != len(ext_matches):
            return False
        size = len(cap_group)
        candidates = [
            [
                idx
                for idx, (ci, ii) in enumerate(ext_matches)
                if _caption_amount_matches(cap_item, components[ci]["ingredients"][ii])
            ]
            for cap_item in cap_group
        ]
        if any(not opts for opts in candidates):
            return False
        order = sorted(range(size), key=lambda i: len(candidates[i]))
        used: set[int] = set()

        def _backtrack(pos: int) -> bool:
            if pos == size:
                return True
            for ext_idx in candidates[order[pos]]:
                if ext_idx in used:
                    continue
                used.add(ext_idx)
                if _backtrack(pos + 1):
                    return True
                used.remove(ext_idx)
            return False

        return _backtrack(0)

    caption_named_keys = list(
        dict.fromkeys(
            _normalize_component_key(cap.component)
            for cap in caption_ingredients
            if cap.component
        )
    )
    unique_cap_to_ext: dict[str, int] = {}
    non_unique_cap_keys: set[str] = set()
    if caption_named_keys:
        raw_cap_to_ext: dict[str, int] = {}
        ext_index_counts: dict[int, int] = {}
        for cap_key in caption_named_keys:
            idx, is_ambiguous = _find_component_index(cap_key)
            if is_ambiguous:
                non_unique_cap_keys.add(cap_key)
            elif idx is not None:
                raw_cap_to_ext[cap_key] = idx
                ext_index_counts[idx] = ext_index_counts.get(idx, 0) + 1
        for cap_key, idx in raw_cap_to_ext.items():
            if ext_index_counts[idx] == 1:
                unique_cap_to_ext[cap_key] = idx
            else:
                non_unique_cap_keys.add(cap_key)

    caption_total_counts: dict[str, int] = {}
    caption_comp_counts: dict[tuple[str, str], int] = {}
    for cap in caption_ingredients:
        core = _normalize_ingredient_key(cap.name, strip_prep=True)
        if not core:
            continue
        caption_total_counts[core] = caption_total_counts.get(core, 0) + 1
        if cap.component:
            comp_key = _normalize_component_key(cap.component)
            caption_comp_counts[(comp_key, core)] = caption_comp_counts.get((comp_key, core), 0) + 1

    all_comp_indices = list(range(len(components)))

    evaluated: list[
        tuple[CaptionIngredient, str, str, list[int], list[tuple[int, int]], int, list[CaptionIngredient]]
    ] = []
    single_row_claims: dict[tuple[int, int], list[tuple[str, CaptionIngredient]]] = {}

    for cap_ing in caption_ingredients:
        cap_core = _normalize_ingredient_key(cap_ing.name, strip_prep=True)
        if not cap_core:
            continue
        comp_key = _normalize_component_key(cap_ing.component) if cap_ing.component else ""
        target_ci = unique_cap_to_ext.get(comp_key) if comp_key else None

        if target_ci is not None:
            scoped_indices = [target_ci]
            matches = _find_all_ingredient_matches(cap_ing, scoped_indices)
            cap_count = caption_comp_counts.get((comp_key, cap_core), 0)
            cap_group = [
                other
                for other in caption_ingredients
                if other.quantity is not None
                and other.component
                and _normalize_component_key(other.component) == comp_key
                and _normalize_ingredient_key(other.name, strip_prep=True) == cap_core
            ]
        else:
            scoped_indices = all_comp_indices
            matches = _find_all_ingredient_matches(cap_ing, scoped_indices)
            cap_count = caption_total_counts.get(cap_core, 0)
            cap_group = [
                other
                for other in caption_ingredients
                if other.quantity is not None
                and _normalize_ingredient_key(other.name, strip_prep=True) == cap_core
            ]

        evaluated.append((cap_ing, cap_core, comp_key, scoped_indices, matches, cap_count, cap_group))
        if len(matches) == 1 and cap_count == 1:
            single_row_claims.setdefault(matches[0], []).append((cap_core, cap_ing))

    contested_rows = {
        row_key
        for row_key, claims in single_row_claims.items()
        if len({core for core, _ in claims}) >= 2
    }

    mismatch_entries: list[tuple[str, str]] = []
    missing_lines: list[str] = []
    ambiguous_lines: list[str] = []

    for cap_ing, _cap_core, comp_key, scoped_indices, matches, cap_count, cap_group in evaluated:
        # Two or more distinct caption names whose only match is the same single draft row.
        if len(matches) == 1 and cap_count == 1 and matches[0] in contested_rows:
            ambiguous_lines.append(_format_caption_ingredient(cap_ing))
            continue

        # Caption ingredient without a stated quantity: flag only when absent from extracted ingredients.
        if cap_ing.quantity is None:
            if matches or _unstated_compound_covered(cap_ing.name, scoped_indices):
                continue
            missing_lines.append(f"{_format_caption_ingredient(cap_ing)} (amount not stated)")
            continue

        # Caption ingredient with a stated quantity not found in extracted ingredients.
        if not matches:
            if cap_count > 1:
                if comp_key not in non_unique_cap_keys:
                    ambiguous_lines.append(_format_caption_ingredient(cap_ing))
            else:
                missing_lines.append(_format_caption_ingredient(cap_ing))
            continue

        # Multiple caption lines or multiple extracted matches: single recipe-level ambiguity warning.
        if len(matches) > 1 or cap_count > 1:
            if comp_key in non_unique_cap_keys or cap_count > _MAX_DUPLICATE_GROUP_SIZE:
                continue
            group_matched = _group_already_matches(cap_group, matches)
            if group_matched is False:
                ambiguous_lines.append(_format_caption_ingredient(cap_ing))
            continue

        # Unique 1-to-1 match: compare amounts without ever mutating the recipe.
        ci, ii = matches[0]
        ext_ing = components[ci]["ingredients"][ii]
        if not _caption_amount_matches(cap_ing, ext_ing):
            mismatch_entries.append(
                (_format_caption_ingredient(cap_ing), _format_extracted_amount(ext_ing))
            )

    return _format_caption_warnings(mismatch_entries, missing_lines, ambiguous_lines)


def _visual_recovery_improves(
    initial_recipe: dict | None,
    candidate_recipe: dict | None,
) -> bool:
    """Adopt visual reconciliation only when it preserves coverage and adds evidence."""

    candidate_counts = _recipe_critical_counts(candidate_recipe)
    if candidate_counts[0] == 0 or candidate_counts[1] == 0:
        return False
    if not initial_recipe:
        return True

    initial_counts = _recipe_critical_counts(initial_recipe)
    preserves_coverage = (
        candidate_counts[0] >= initial_counts[0]
        and candidate_counts[1] >= initial_counts[1]
    )
    if not preserves_coverage:
        return False
    fewer_missing_amounts = candidate_counts[2] < initial_counts[2]
    resolves_model_warning = (
        initial_recipe.get("lowConfidence") is True
        and candidate_recipe.get("lowConfidence") is not True
    )
    adds_supported_content = (
        candidate_counts[0] > initial_counts[0]
        or candidate_counts[1] > initial_counts[1]
    )
    return fewer_missing_amounts or resolves_model_warning or adds_supported_content


class RecipeExtractor:
    """
    Main extraction orchestrator.
    
    Coordinates video download, transcription, and recipe extraction.
    """
    
    async def extract(
        self,
        url: str,
        location: str = "Guam",
        notes: str = "",
        progress_callback=None,
        fast_mode: bool = False
    ) -> FullExtractionResult:
        """
        Extract a recipe from a video URL.
        
        Args:
            url: Video URL (TikTok, YouTube, or Instagram)
            location: Location for cost estimation
            notes: Additional user-provided notes
            progress_callback: Optional async callback for progress updates
            fast_mode: If True, skip audio download and use metadata only (faster for re-extraction)
            
        Returns:
            FullExtractionResult with recipe data
        """
        print(f"🚀 Starting extraction for: {url}")
        print(f"📍 Location: {location}")
        
        # Track extraction metadata
        extraction_method = "oembed"
        extraction_quality = "low"
        has_audio_transcript = False
        thumbnail_url = None
        
        # Step 1: Detect platform
        platform = video_service.detect_platform(url)
        print(f"📱 Detected platform: {platform}")
        
        if progress_callback:
            await progress_callback(ExtractionProgress(
                step="detecting",
                progress=10,
                message=f"Detected {platform} video"
            ))
        
        # Step 1.5: For TikTok, resolve short URLs first to detect photo posts correctly
        # Short URLs like /t/xxx don't contain /photo/ until resolved
        resolved_url = url
        if platform == "tiktok":
            if "/t/" in url or ("vm.tiktok.com" in url or "vt.tiktok.com" in url):
                print("🔗 Resolving TikTok short URL before photo detection...")
                resolved_url = await VideoService.normalize_url(url)
            
            # Now check for photo posts with the resolved URL
            if VideoService.is_tiktok_photo_post(resolved_url):
                print("📸 Detected TikTok photo/slideshow post - using vision extraction")
                return await self._extract_from_tiktok_photo(
                    url=resolved_url,  # Use resolved URL
                    location=location,
                    notes=notes,
                    progress_callback=progress_callback
                )
        
        # Step 2: Acquire source metadata through shared bounded adapters
        if progress_callback:
            await progress_callback(ExtractionProgress(
                step="metadata",
                progress=20,
                message="Fetching video metadata..."
            ))
        
        acquired = await acquire_video_metadata(video_service, url, platform)
        metadata = acquired.metadata
        thumbnail_url = metadata.thumbnail
        if metadata.photo_slides:
            return await self._extract_from_tiktok_photo(
                url, location, notes, progress_callback, post={
                    "title": metadata.title, "description": metadata.description,
                    "uploader": metadata.uploader, "slides": metadata.photo_slides,
                },
            )
        
        # Keep the existing fallback flow on the merged source evidence.
        ytdlp_metadata = metadata

        # Step 3: Always transcribe audio when available (skipped in fast_mode),
        # then run a single caption-first extraction pass with both caption and transcript.
        combined_content = ""
        confidence_content = ""
        audio_file_path = None
        audio_error_code = None  # Track audio error for better error messages
        audio_friendly_error = None

        if fast_mode:
            print("⚡ Fast mode: skipping audio download, using metadata only")
            if progress_callback:
                await progress_callback(ExtractionProgress(
                    step="metadata_fast",
                    progress=35,
                    message="Using fast metadata extraction..."
                ))
        elif platform in ["youtube", "tiktok", "instagram"]:
            if progress_callback:
                await progress_callback(ExtractionProgress(
                    step="downloading",
                    progress=30,
                    message="Downloading audio..."
                ))

            # Download audio
            audio_result = await video_service.download_audio(url)

            if audio_result.success and audio_result.file_path:
                audio_file_path = audio_result.file_path
                try:
                    if progress_callback:
                        await progress_callback(ExtractionProgress(
                            step="transcribing",
                            progress=50,
                            message="Transcribing audio with Whisper..."
                        ))

                    # Transcribe with Whisper
                    transcription = await openai_service.transcribe_audio(audio_file_path)

                    if transcription.success and transcription.text:
                        print(f"✅ Whisper transcription: {len(transcription.text)} chars")
                        has_audio_transcript = True
                        combined_content = _build_combined_source_content(
                            title=metadata.title,
                            description=metadata.description,
                            transcript=transcription.text,
                            notes=notes,
                        )
                        confidence_content = _build_confidence_content(
                            title=metadata.title,
                            description=metadata.description,
                            transcript=transcription.text,
                            notes=notes,
                        )
                        extraction_method = "whisper"
                        extraction_quality = "high"
                    else:
                        print(f"⚠️ Whisper failed: {transcription.error}")
                finally:
                    video_service.cleanup_audio_file(audio_file_path)
                    audio_file_path = None
            else:
                print(f"⚠️ Audio download failed: {audio_result.error}")

                # Store error info for later use if metadata also fails
                audio_error_code = audio_result.error_code
                audio_friendly_error = audio_result.friendly_error
                if audio_error_code:
                    acquired.failures.append(AcquisitionFailure("audio", audio_error_code))

                # Check for Instagram-specific auth error
                if audio_result.error_code == "INSTAGRAM_AUTH_REQUIRED":
                    # Don't give up yet - try metadata-only, but flag it
                    print("📝 Instagram requires login - trying metadata-only extraction")

        # Fallback: Use metadata-only if Whisper failed or was skipped
        caption_description = metadata.description or ""
        if not confidence_content:
            print("📝 Falling back to metadata-only extraction")

            if progress_callback:
                await progress_callback(ExtractionProgress(
                    step="metadata_fallback",
                    progress=40,
                    message="Using video metadata..."
                ))

            # Use ytdlp_metadata if we already fetched it, otherwise fetch now
            if not ytdlp_metadata:
                ytdlp_metadata = await video_service.get_video_metadata_ytdlp(url)

            # Prefer yt-dlp data over oEmbed for fallback
            title = ytdlp_metadata.title if ytdlp_metadata.title else metadata.title
            description = ytdlp_metadata.description if ytdlp_metadata.description else metadata.description
            caption_description = description or ""

            if title or description:
                combined_content = _build_caption_content(
                    title=title,
                    description=description,
                    notes=notes,
                )
                confidence_content = _build_confidence_content(
                    title=title,
                    description=description,
                    notes=notes,
                )
                extraction_method = "basic"
                extraction_quality = "medium" if description else "low"

                # Update thumbnail if we got one from yt-dlp
                if ytdlp_metadata.thumbnail and not thumbnail_url:
                    thumbnail_url = ytdlp_metadata.thumbnail
            else:
                # Last resort: use oEmbed title
                combined_content = _build_caption_content(title=metadata.title, notes=notes)
                confidence_content = _build_confidence_content(title=metadata.title, notes=notes)
                extraction_method = "oembed"
                extraction_quality = "low"

        # Step 4: Extract the recipe with the configured OpenAI model chain.
        # Emptiness follows main's layout: whitespace-only notes still count as content there.
        if not confidence_content.strip():
            # If we had an audio error with a specific cause, use that
            if audio_error_code and audio_friendly_error:
                # For certain error codes, the video is definitively unavailable
                if audio_error_code in ["VIDEO_UNAVAILABLE", "VIDEO_REMOVED", "VIDEO_PRIVATE", 
                                        "NOT_FOUND", "ACCOUNT_NOT_FOUND", "MEMBERS_ONLY"]:
                    return FullExtractionResult(
                        success=False,
                        error=audio_friendly_error,
                        error_code=audio_error_code,
                        friendly_error=audio_friendly_error
                    )

            visual_result = await self._attempt_video_frame_recovery(
                url=url, platform=platform, location=location,
                source_context="", initial_recipe=None,
                base_method=extraction_method, thumbnail_url=thumbnail_url,
                has_audio_transcript=has_audio_transcript,
                progress_callback=progress_callback, enabled=not fast_mode,
                acquisition_failures=acquired.failures,
                caption_description=caption_description,
            )
            # With vision disabled, keep the primary acquisition diagnosis and
            # telemetry. Once visual work runs, its provider failures are current.
            if visual_result and (
                visual_result.success
                or settings.video_frame_extraction_enabled
                or source_failure_code(acquired.failures) == "NO_CONTENT"
            ):
                return visual_result
            
            code = source_failure_code(acquired.failures)
            message = (
                "Håfa could not authenticate with Instagram. Keep the link and add the "
                "caption or screenshots, or retry once access is restored."
                if code == "INSTAGRAM_AUTH_REQUIRED"
                else "We could not read the source right now. Your link is kept; you can "
                "retry or add the recipe text or screenshots."
            )
            sentry_sdk.capture_message(
                "Source acquisition failed",
                level="warning",
                tags={"platform": platform, "error_code": code},
            )
            return FullExtractionResult(
                success=False, error=message, error_code=code, friendly_error=message,
            )

        if not _has_actionable_recipe_evidence(confidence_content):
            visual_result = await self._attempt_video_frame_recovery(
                url=url,
                platform=platform,
                location=location,
                source_context=combined_content,
                confidence_context=confidence_content,
                initial_recipe=None,
                base_method=extraction_method,
                thumbnail_url=thumbnail_url,
                has_audio_transcript=has_audio_transcript,
                progress_callback=progress_callback,
                enabled=not fast_mode,
                acquisition_failures=acquired.failures,
                caption_description=caption_description,
            )
            if visual_result:
                return visual_result
            code = source_failure_code(acquired.failures)
            if code in TRANSIENT_SOURCE_ERRORS:
                message = "We could not finish reading the source. Your link is kept; retry or add the recipe text or screenshots."
                return FullExtractionResult(
                    success=False, error=message, error_code=code, friendly_error=message,
                    thumbnail_url=thumbnail_url,
                )
            return FullExtractionResult(
                success=False,
                thumbnail_url=thumbnail_url,
                extraction_method=extraction_method,
                extraction_quality="low",
                error="The available source did not contain actionable recipe evidence",
                error_code="INSUFFICIENT_SOURCE_EVIDENCE",
                friendly_error=(
                    "We could not recover enough recipe details from the available "
                    "caption, audio, or sampled video frames. Keep a draft and add "
                    "recipe text or screenshots."
                ),
                low_confidence=True,
                confidence_warning="The source did not include enough recipe details.",
            )

        if progress_callback:
            await progress_callback(ExtractionProgress(
                step="extracting",
                progress=70,
                message="Extracting recipe with AI..."
            ))

        extraction_result = await llm_service.extract_recipe(
            source_url=url,
            content=combined_content,
            location=location
        )

        if not extraction_result.success:
            visual_result = await self._attempt_video_frame_recovery(
                url=url,
                platform=platform,
                location=location,
                source_context=combined_content,
                confidence_context=confidence_content,
                initial_recipe=None,
                base_method=extraction_method,
                thumbnail_url=thumbnail_url,
                has_audio_transcript=has_audio_transcript,
                progress_callback=progress_callback,
                enabled=not fast_mode,
                acquisition_failures=acquired.failures,
                caption_description=caption_description,
            )
            if visual_result and visual_result.success:
                return visual_result
            return FullExtractionResult(
                success=False,
                error=extraction_result.error,
                error_code="LLM_EXTRACTION_FAILED",
                friendly_error="We could not finish extracting the recipe. Retry, or add recipe text or screenshots."
            )

        # Add thumbnail to recipe
        recipe = extraction_result.recipe
        if recipe:
            recipe["media"] = {"thumbnail": thumbnail_url}

        # Check extraction confidence
        low_confidence, confidence_warning = _check_extraction_confidence(
            recipe=recipe,
            raw_text=confidence_content,
            extraction_quality=extraction_quality,
            has_audio_transcript=has_audio_transcript
        )

        if low_confidence:
            print(f"⚠️ Low confidence extraction: {confidence_warning}")
            visual_result = await self._attempt_video_frame_recovery(
                url=url,
                platform=platform,
                location=location,
                source_context=combined_content,
                confidence_context=confidence_content,
                initial_recipe=recipe,
                base_method=extraction_method,
                thumbnail_url=thumbnail_url,
                has_audio_transcript=has_audio_transcript,
                progress_callback=progress_callback,
                enabled=not fast_mode,
                acquisition_failures=acquired.failures,
                caption_description=caption_description,
            )
            if visual_result:
                return visual_result

        # Flag-only caption post-check runs after confidence and frame-recovery decisions.
        caption_warnings = _check_caption_ingredients(recipe, caption_description)

        modalities: list[str] = []
        if metadata.title or metadata.description:
            modalities.append("metadata")
        if has_audio_transcript:
            modalities.append("audio_transcript")
        source_evidence = (
            {"modalities": modalities, "sourceArtifactsRetained": False}
            if modalities
            else None
        )

        # Note: Don't send "complete" here - let the router handle that
        # after S3 upload is done to avoid progress going backwards

        return FullExtractionResult(
            success=True,
            recipe=recipe,
            raw_text=combined_content,
            thumbnail_url=thumbnail_url,
            extraction_method=extraction_method,
            extraction_quality=extraction_quality,
            has_audio_transcript=has_audio_transcript,
            low_confidence=low_confidence,
            confidence_warning=confidence_warning,
            source_evidence=source_evidence,
            caption_warnings=caption_warnings,
        )

    async def _attempt_video_frame_recovery(
        self,
        *,
        url: str,
        platform: str,
        location: str,
        source_context: str,
        initial_recipe: dict | None,
        base_method: str,
        thumbnail_url: str | None,
        has_audio_transcript: bool,
        progress_callback,
        enabled: bool,
        acquisition_failures: list[AcquisitionFailure] | None = None,
        caption_description: str | None = None,
        confidence_context: str | None = None,
    ) -> FullExtractionResult | None:
        """Recover uncertain normal-video recipes with bounded visual evidence."""

        if not enabled or platform not in VideoService.SUPPORTED_PLATFORMS:
            return None

        def unavailable(code: str) -> FullExtractionResult | None:
            # Keep a useful text draft if optional visual reconciliation fails.
            if initial_recipe is not None:
                return None
            message = (
                "We could not finish reading this video. Keep the source as a draft, "
                "then retry or add recipe text or screenshots."
            )
            return FullExtractionResult(
                success=False, error=message, error_code=code,
                friendly_error=message, thumbnail_url=thumbnail_url,
            )

        if not settings.video_frame_extraction_enabled:
            prior_code = source_failure_code(acquisition_failures or [])
            return unavailable(
                prior_code if prior_code != "NO_CONTENT" else "VIDEO_ANALYSIS_UNAVAILABLE"
            )
        if progress_callback:
            await progress_callback(
                ExtractionProgress(
                    step="analyzing_video_frames",
                    progress=78,
                    message="Checking on-screen recipe details...",
                )
            )

        frame_result = await video_service.extract_video_frames(url)
        frames = frame_result.frames or []
        if not frame_result.success or not frames:
            print(f"⚠️ Video frame recovery unavailable: {frame_result.error_code}")
            return unavailable(frame_result.error_code or "VIDEO_FRAME_EXTRACTION_FAILED")

        timestamps = [frame.timestamp_seconds for frame in frames]
        try:
            visual_result = await llm_service.extract_from_video_frames(
                images_base64=[frame.image_base64 for frame in frames],
                frame_timestamps=timestamps,
                source_url=url,
                source_context=source_context,
                initial_recipe=initial_recipe,
                location=location,
            )
        except (TimeoutError, httpx.TimeoutException):
            return unavailable("TIMEOUT")
        except (httpx.HTTPError, ValueError):
            return unavailable("VISION_EXTRACTION_FAILED")
        if not visual_result.success:
            code = visual_result.error_code or "VISION_EXTRACTION_FAILED"
            if code == "provider_http_429":
                code = "RATE_LIMITED"
            elif code.startswith("provider_http_5"):
                code = "VISION_EXTRACTION_FAILED"
            elif code in {"provider_http_401", "provider_http_403", "ocr_disabled"}:
                code = "VIDEO_ANALYSIS_UNAVAILABLE"
            elif code in {"missing_ingredients", "missing_steps", "missing_components"}:
                # The model could read the frames but found no usable recipe.
                return None
            else:
                code = "VISION_EXTRACTION_FAILED"
            return unavailable(code)
        if not _visual_recovery_improves(
            initial_recipe,
            visual_result.recipe,
        ):
            print("⚠️ Video frame reconciliation did not improve the draft")
            return None

        recipe = visual_result.recipe
        recipe["media"] = {"thumbnail": thumbnail_url}
        # Confidence and modality evidence read main's layout, not the model-facing one.
        evidence_context = source_context if confidence_context is None else confidence_context
        low_confidence, confidence_warning = _check_extraction_confidence(
            recipe=recipe,
            raw_text=evidence_context,
            extraction_quality="high" if has_audio_transcript else "good",
            has_audio_transcript=has_audio_transcript,
            is_visual_source=True,
        )
        caption_warnings = _check_caption_ingredients(recipe, caption_description)
        modalities = ["video_frames"]
        if "VIDEO TITLE" in evidence_context or "VIDEO DESCRIPTION" in evidence_context:
            modalities.insert(0, "metadata")
        if has_audio_transcript:
            modalities.insert(0, "audio_transcript")
        return FullExtractionResult(
            success=True,
            recipe=recipe,
            raw_text=source_context,
            thumbnail_url=thumbnail_url,
            extraction_method=f"{base_method}+video-frames",
            extraction_quality="high" if has_audio_transcript else "good",
            has_audio_transcript=has_audio_transcript,
            low_confidence=low_confidence,
            confidence_warning=confidence_warning,
            source_evidence={
                "modalities": modalities,
                "frames": [
                    {"timestampSeconds": timestamp}
                    for timestamp in timestamps
                ],
                "sourceArtifactsRetained": False,
            },
            cover_frames=frames,
            caption_warnings=caption_warnings,
        )
    
    async def _extract_from_tiktok_photo(
        self,
        url: str,
        location: str = "Guam",
        notes: str = "",
        progress_callback=None,
        post=None,
    ) -> FullExtractionResult:
        """
        Extract recipe from a TikTok photo/slideshow post using vision AI.
        
        TikTok photo posts are image carousels without audio, so we use
        the configured multimodal extraction model to analyze the images directly.
        """
        print("Starting social photo extraction")
        
        thumbnail_url = None
        
        try:
            # Step 1: Fetch images from the photo post
            if progress_callback:
                await progress_callback(ExtractionProgress(
                    step="fetching_images",
                    progress=20,
                    message="Fetching slideshow images..."
                ))
            
            post = post or await video_service.fetch_photo_post(url)
            # Captions are text in practice; coerce so a non-string value cannot crash on .strip().
            description = str(post.get("description") or "")
            caption_fallback_content = (
                f"{description}\n\nADDITIONAL NOTES FROM USER: {notes}"
                if notes
                else description
            )
            image_urls = [mirrors[0] for mirrors in post["slides"] if mirrors]

            if not image_urls:
                if _has_actionable_recipe_evidence(description):
                    caption_result = await llm_service.extract_recipe(
                        source_url=url, content=caption_fallback_content, location=location,
                    )
                    if caption_result.success and caption_result.recipe:
                        caption_recipe = caption_result.recipe
                        caption_warnings = _check_caption_ingredients(caption_recipe, description)
                        warning = "Source images could not be read; this draft uses only the caption."
                        caption_recipe["lowConfidence"] = True
                        existing_warning = str(caption_recipe.get("confidenceWarning") or "").strip()
                        caption_recipe["confidenceWarning"] = (
                            f"{warning} {existing_warning}"
                            if existing_warning and warning not in existing_warning
                            else warning
                        )
                        return FullExtractionResult(
                            success=True, recipe=caption_recipe, raw_text=description,
                            thumbnail_url=thumbnail_url, extraction_method="photo_caption",
                            extraction_quality="medium", low_confidence=True,
                            confidence_warning=caption_recipe["confidenceWarning"],
                            source_evidence={"modalities": ["metadata"], "coverageNotes": [warning],
                                             "sourceArtifactsRetained": False},
                            caption_warnings=caption_warnings,
                        )
                print("❌ No images found in TikTok photo post")
                return FullExtractionResult(
                    success=False,
                    error="Could not extract images from this TikTok post. It may be private or unavailable.",
                    error_code="NO_IMAGES_FOUND",
                    friendly_error="We couldn't find any images in this TikTok post. Please try a different post."
                )

            # Use first image as thumbnail
            thumbnail_url = image_urls[0] if image_urls else None
            print(f"Found {len(image_urls)} source images")

            # Step 2: Download images as base64
            if progress_callback:
                await progress_callback(ExtractionProgress(
                    step="downloading_images",
                    progress=35,
                    message=f"Downloading {len(image_urls)} images..."
                ))

            from app.services.photo_posts import download_photo_images

            media_busy = False
            try:
                downloaded, coverage_notes = await download_photo_images(
                    post["slides"], referer=f"https://www.{video_service.detect_platform(url)}.com/",
                )
            except PhotoSourceError as exc:
                if exc.code != "MEDIA_BUSY":
                    raise
                media_busy = True
                downloaded, coverage_notes = [], ["Image reading is busy; available caption text was kept. Try again later for the images."]
            base64_images = [data for _, data in downloaded]

            if not base64_images and _has_actionable_recipe_evidence(description):
                caption_result = await llm_service.extract_recipe(
                    source_url=url, content=caption_fallback_content, location=location,
                )
                if caption_result.success and caption_result.recipe:
                    caption_recipe = caption_result.recipe
                    caption_warnings = _check_caption_ingredients(caption_recipe, description)
                    warning = "Source images could not be read; this draft uses only the caption."
                    caption_recipe["lowConfidence"] = True
                    existing_warning = str(caption_recipe.get("confidenceWarning") or "").strip()
                    caption_recipe["confidenceWarning"] = (
                        f"{warning} {existing_warning}"
                        if existing_warning and warning not in existing_warning
                        else warning
                    )
                    return FullExtractionResult(
                        success=True, recipe=caption_recipe, raw_text=description,
                        thumbnail_url=thumbnail_url, extraction_method="photo_caption",
                        extraction_quality="medium", low_confidence=True,
                        confidence_warning=caption_recipe["confidenceWarning"],
                        source_evidence={"modalities": ["metadata"], "coverageNotes": [warning, *coverage_notes],
                                         "sourceArtifactsRetained": False},
                        caption_warnings=caption_warnings,
                    )
            if not base64_images:
                print("❌ Failed to download any images")
                return FullExtractionResult(
                    success=False,
                    error="Could not download images from this TikTok post.",
                    error_code="MEDIA_BUSY" if media_busy else "IMAGE_DOWNLOAD_FAILED",
                    raw_text=description,
                    source_evidence={"modalities": ["metadata"], "coverageNotes": coverage_notes,
                                     "sourceArtifactsRetained": False},
                    friendly_error="We couldn't download the images from this post. Please try again later."
                )

            print(f"✅ Downloaded {len(base64_images)} images as base64")

            # The model reads the caption-priority header; confidence keeps the original one.
            legacy_description_part = f"VIDEO DESCRIPTION: {post.get('description')}"
            caption_description_part = (
                f"VIDEO DESCRIPTION (PRIMARY CAPTION SOURCE):\n{description}"
                if description.strip()
                else f"VIDEO DESCRIPTION: {description}"
            )
            shared_parts = [
                f"CREATOR: {post['uploader']}",
                "Supplied image order corresponds to original slides: "
                + ", ".join(str(index + 1) for index, _ in downloaded),
                *coverage_notes,
            ]
            if notes:
                shared_parts.append(f"ADDITIONAL NOTES FROM USER: {notes}")
            title_part = f"VIDEO TITLE: {post['title']}"
            source_context = "\n\n".join([title_part, caption_description_part, *shared_parts])
            confidence_context = "\n\n".join([title_part, legacy_description_part, *shared_parts])

            # Step 3: Single vision call with the caption and all readable slides.
            if progress_callback:
                await progress_callback(ExtractionProgress(
                    step="analyzing",
                    progress=50,
                    message="Analyzing images with AI..."
                ))

            result = await llm_service.extract_from_tiktok_slideshow(
                images_base64=base64_images,
                source_url=url,
                source_context=source_context,
                location=location,
            )

            if not result.success:
                print(f"❌ Vision extraction failed: {result.error}")
                return FullExtractionResult(
                    success=False,
                    error=result.error or "Failed to extract recipe from images",
                    error_code="VISION_EXTRACTION_FAILED",
                    friendly_error="We couldn't find a recipe in these images. Make sure the post contains recipe information."
                )

            # Step 4: Parse the extracted recipe
            if progress_callback:
                await progress_callback(ExtractionProgress(
                    step="extracting",
                    progress=80,
                    message="Extracting recipe details..."
                ))

            recipe = result.recipe
            
            # Add source URL to the recipe
            if recipe:
                recipe["sourceUrl"] = url
            
            print("Social photo extraction complete")
            
            # Check confidence
            photo_marker = f"\n[TikTok Photo Post - {len(base64_images)} images analyzed]"
            raw_text = source_context + photo_marker
            low_confidence, confidence_warning = _check_extraction_confidence(
                recipe=recipe,
                raw_text=confidence_context + photo_marker,
                extraction_quality="good",  # Vision extraction is typically good
                has_audio_transcript=False,
                is_visual_source=True,
            )
            
            if coverage_notes:
                low_confidence = True
                confidence_warning = " ".join(filter(None, [confidence_warning, *coverage_notes]))
                recipe["lowConfidence"] = True
                recipe["confidenceWarning"] = confidence_warning

            caption_warnings = _check_caption_ingredients(recipe, description)

            return FullExtractionResult(
                success=True,
                recipe=recipe,
                raw_text=raw_text,
                thumbnail_url=thumbnail_url,
                extraction_method="tiktok_photo_vision",
                extraction_quality="good",
                has_audio_transcript=False,
                low_confidence=low_confidence,
                confidence_warning=confidence_warning,
                cover_images=base64_images,
                source_evidence={"modalities": ["metadata", "slideshow_images"],
                                 "coverageNotes": coverage_notes, "sourceArtifactsRetained": False},
                caption_warnings=caption_warnings,
            )
            
        except PhotoSourceError as exc:
            return FullExtractionResult(
                success=False, error_code=exc.code,
                error="Photo source could not be read.",
                friendly_error="We could not read this post. Keep the link, try again, or add screenshots.",
            )
        except Exception as e:
            print(f"❌ TikTok photo extraction error: {e}")
            import traceback
            traceback.print_exc()
            
            # Capture in Sentry
            sentry_sdk.capture_exception(e)
            
            return FullExtractionResult(
                success=False,
                error=str(e),
                error_code="TIKTOK_PHOTO_ERROR",
                friendly_error="Something went wrong while processing this TikTok photo post. Please try again.",
                thumbnail_url=thumbnail_url
            )


# Singleton instance
recipe_extractor = RecipeExtractor()
