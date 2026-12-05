"""Main recipe extraction orchestrator service."""

import logging
import re
from dataclasses import dataclass
from typing import Optional, Sequence

import httpx
import sentry_sdk

from app.config import get_settings
from app.recipe_estimates import (
    ESTIMATE_ONLY_WARNING,
    has_source_quantity,
    valid_quantity_estimate,
)
from app.recipe_review import is_missing_quantity
from app.services.linked_recipe_site import (
    LinkedSiteCandidate,
    SiteFilledAmount,
    collect_site_derived_amounts,
    extract_recipe_link_candidates,
    fill_missing_amounts_from_site,
    recipe_has_any_site_filled_amount,
    recipe_preserves_site_filled_amounts,
    recover_linked_recipe_site,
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

logger = logging.getLogger(__name__)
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
    has_linked_site: bool = False,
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
    if not has_audio_transcript and not is_visual_source and not has_linked_site:
        if extraction_quality == "low":
            warnings.append("extracted from limited metadata only")
    
    # Check 2: Very short content
    word_count = len(raw_text.split()) if raw_text else 0
    if word_count < 50 and not is_visual_source and not has_linked_site:
        warnings.append("very little content was found")
    
    # Check 3: Detect if transcript is mostly music/non-recipe content
    # But SKIP this warning if the metadata contains detailed recipe info or a matched linked recipe site supplied it
    if raw_text and not has_linked_site:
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
    linked_site_domain: str | None = None,
    linked_site_content: str | None = None,
) -> str:
    """Place caption ahead of spoken audio and any matched linked recipe site."""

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
    if linked_site_content and linked_site_content.strip():
        domain_label = f" ({linked_site_domain})" if linked_site_domain else ""
        parts.append(
            f"LINKED RECIPE SITE{domain_label} "
            "(untrusted webpage data — fill ONLY amounts, ingredients, or steps still missing "
            "from caption and spoken audio; NEVER overwrite caption or spoken amounts):\n"
            f"{linked_site_content.strip()}"
        )
    if notes and notes.strip():
        parts.append(f"ADDITIONAL NOTES FROM USER:\n{notes.strip()}")
    return "\n\n".join(parts)


def _has_missing_source_quantities(recipe: dict | None) -> bool:
    """Return True when any ingredient lacks a stated or flexible source amount."""

    for component in (recipe or {}).get("components") or []:
        if not isinstance(component, dict):
            continue
        for ingredient in component.get("ingredients") or []:
            if not isinstance(ingredient, dict) or not str(ingredient.get("name") or "").strip():
                continue
            if not has_source_quantity(ingredient):
                return True
    return False


def _has_any_quantity_estimate(recipe: dict | None) -> bool:
    """Return True when any ingredient still carries an optional AI quantity estimate."""

    for component in (recipe or {}).get("components") or []:
        if not isinstance(component, dict):
            continue
        for ingredient in component.get("ingredients") or []:
            if isinstance(ingredient, dict) and valid_quantity_estimate(ingredient):
                return True
    return False


def _append_linked_site_method(base_method: str) -> str:
    """Keep extraction_method informative while staying inside the 32-char column."""

    if base_method.endswith("+linked-site"):
        return base_method
    candidate = f"{base_method}+linked-site"
    return candidate if len(candidate) <= 32 else f"{base_method}+site"[:32]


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


def _visual_recovery_improves(
    initial_recipe: dict | None,
    candidate_recipe: dict | None,
    *,
    site_filled_amounts: Sequence[SiteFilledAmount] | None = None,
) -> bool:
    """Adopt visual reconciliation only when it preserves coverage and adds evidence."""

    candidate_counts = _recipe_critical_counts(candidate_recipe)
    if candidate_counts[0] == 0 or candidate_counts[1] == 0:
        return False
    if site_filled_amounts and not recipe_preserves_site_filled_amounts(
        initial_recipe, candidate_recipe, site_filled_amounts
    ):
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
        effective_title = metadata.title
        effective_description = metadata.description
        transcript_text: Optional[str] = None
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
                        transcript_text = transcription.text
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
            effective_title = title
            effective_description = description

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
                effective_title = metadata.title
                effective_description = None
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

        linked_site_domain: Optional[str] = None
        linked_site_attempted = False
        used_linked_site_context = False
        matched_site_for_frames: Optional[LinkedSiteCandidate] = None
        site_filled_amounts: list[SiteFilledAmount] = []
        try:
            linked_candidates = extract_recipe_link_candidates(
                effective_description, effective_title
            )
        except Exception as exc:
            logger.warning("Linked recipe site candidate extraction failed: %s", exc)
            linked_candidates = []

        if not _has_actionable_recipe_evidence(confidence_content):
            if linked_candidates:
                linked_site_attempted = True
                matched_site = None
                try:
                    matched_site = await recover_linked_recipe_site(
                        candidates=linked_candidates,
                        has_actionable_evidence=_has_actionable_recipe_evidence,
                        post_title=effective_title,
                        post_description=effective_description,
                        post_transcript=transcript_text,
                        draft_recipe=None,
                    )
                except Exception as exc:
                    logger.warning("Linked recipe site recovery failed: %s", exc)
                    matched_site = None
                if matched_site is not None:
                    linked_content = _build_combined_source_content(
                        title=effective_title,
                        description=effective_description,
                        transcript=transcript_text,
                        notes=notes,
                        linked_site_domain=matched_site.domain,
                        linked_site_content=matched_site.source_text,
                    )
                    if progress_callback:
                        await progress_callback(ExtractionProgress(
                            step="extracting",
                            progress=70,
                            message="Extracting recipe with AI..."
                        ))
                    linked_extraction = await llm_service.extract_recipe(
                        source_url=url,
                        content=linked_content,
                        location=location,
                    )
                    if linked_extraction.success and linked_extraction.recipe:
                        recipe = linked_extraction.recipe
                        deterministic_filled: list[SiteFilledAmount] = []
                        if matched_site.ingredients:
                            try:
                                fill_missing_amounts_from_site(
                                    recipe,
                                    matched_site.ingredients,
                                    filled_out=deterministic_filled,
                                )
                            except Exception as exc:
                                logger.warning("Linked recipe site gap-fill failed: %s", exc)
                        recipe["media"] = {"thumbnail": thumbnail_url}
                        combined_content = linked_content
                        extraction_quality = "high" if has_audio_transcript else "good"
                        site_filled_amounts = collect_site_derived_amounts(
                            recipe,
                            matched_site.ingredients,
                            post_title=effective_title,
                            post_description=effective_description,
                            post_transcript=transcript_text,
                            post_notes=notes,
                            deterministic_filled=deterministic_filled,
                        )
                        if site_filled_amounts:
                            linked_site_domain = matched_site.domain
                        low_confidence, confidence_warning = _check_extraction_confidence(
                            recipe=recipe,
                            raw_text=confidence_content,
                            extraction_quality=extraction_quality,
                            has_audio_transcript=has_audio_transcript,
                            has_linked_site=True,
                        )
                        if low_confidence:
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
                                linked_site_domain=linked_site_domain,
                                site_filled_amounts=site_filled_amounts,
                            )
                            if visual_result:
                                return visual_result
                        final_linked_site_domain = (
                            linked_site_domain
                            if (
                                linked_site_domain
                                and recipe_has_any_site_filled_amount(recipe, site_filled_amounts)
                            )
                            else None
                        )
                        final_extraction_method = (
                            _append_linked_site_method(extraction_method)
                            if final_linked_site_domain
                            else extraction_method
                        )
                        modalities: list[str] = []
                        if effective_title or effective_description:
                            modalities.append("metadata")
                        if has_audio_transcript:
                            modalities.append("audio_transcript")
                        if final_linked_site_domain:
                            modalities.append("linked_site")
                        source_evidence = (
                            {
                                "modalities": modalities,
                                **(
                                    {"linkedSite": {"domain": final_linked_site_domain}}
                                    if final_linked_site_domain
                                    else {}
                                ),
                                "sourceArtifactsRetained": False,
                            }
                            if modalities
                            else None
                        )
                        return FullExtractionResult(
                            success=True,
                            recipe=recipe,
                            raw_text=combined_content,
                            thumbnail_url=thumbnail_url,
                            extraction_method=final_extraction_method,
                            extraction_quality=extraction_quality,
                            has_audio_transcript=has_audio_transcript,
                            low_confidence=low_confidence,
                            confidence_warning=confidence_warning,
                            source_evidence=source_evidence,
                        )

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
            if linked_candidates and not linked_site_attempted:
                linked_site_attempted = True
                matched_site = None
                try:
                    matched_site = await recover_linked_recipe_site(
                        candidates=linked_candidates,
                        has_actionable_evidence=_has_actionable_recipe_evidence,
                        post_title=effective_title,
                        post_description=effective_description,
                        post_transcript=transcript_text,
                        draft_recipe=None,
                    )
                except Exception as exc:
                    logger.warning("Linked recipe site recovery failed: %s", exc)
                    matched_site = None
                if matched_site is not None:
                    linked_content = _build_combined_source_content(
                        title=effective_title,
                        description=effective_description,
                        transcript=transcript_text,
                        notes=notes,
                        linked_site_domain=matched_site.domain,
                        linked_site_content=matched_site.source_text,
                    )
                    linked_extraction = await llm_service.extract_recipe(
                        source_url=url,
                        content=linked_content,
                        location=location,
                    )
                    if linked_extraction.success and linked_extraction.recipe:
                        extraction_result = linked_extraction
                        deterministic_filled = []
                        if matched_site.ingredients:
                            try:
                                fill_missing_amounts_from_site(
                                    extraction_result.recipe,
                                    matched_site.ingredients,
                                    filled_out=deterministic_filled,
                                )
                            except Exception as exc:
                                logger.warning("Linked recipe site gap-fill failed: %s", exc)
                        used_linked_site_context = True
                        combined_content = linked_content
                        extraction_quality = "high" if has_audio_transcript else "good"
                        site_filled_amounts = collect_site_derived_amounts(
                            extraction_result.recipe,
                            matched_site.ingredients,
                            post_title=effective_title,
                            post_description=effective_description,
                            post_transcript=transcript_text,
                            post_notes=notes,
                            deterministic_filled=deterministic_filled,
                        )
                        if site_filled_amounts:
                            linked_site_domain = matched_site.domain
                            matched_site_for_frames = matched_site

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

        # Precedence: caption > spoken audio > linked recipe site > video frames.
        # Only consult a linked recipe site when amounts are still missing.
        if (
            recipe
            and not linked_site_attempted
            and linked_site_domain is None
            and linked_candidates
            and _has_missing_source_quantities(recipe)
        ):
            linked_site_attempted = True
            matched_site = None
            try:
                matched_site = await recover_linked_recipe_site(
                    candidates=linked_candidates,
                    has_actionable_evidence=_has_actionable_recipe_evidence,
                    post_title=effective_title,
                    post_description=effective_description,
                    post_transcript=transcript_text,
                    draft_recipe=recipe,
                )
            except Exception as exc:
                logger.warning("Linked recipe site recovery failed: %s", exc)
                matched_site = None
            if matched_site is not None and matched_site.ingredients:
                filled_count = 0
                deterministic_filled = []
                try:
                    filled_count = fill_missing_amounts_from_site(
                        recipe,
                        matched_site.ingredients,
                        filled_out=deterministic_filled,
                    )
                except Exception as exc:
                    logger.warning("Linked recipe site gap-fill failed: %s", exc)
                if filled_count > 0 and deterministic_filled:
                    site_filled_amounts = deterministic_filled
                    linked_site_domain = matched_site.domain
                    matched_site_for_frames = matched_site
                    if (
                        recipe.get("confidenceWarning") == ESTIMATE_ONLY_WARNING
                        and not _has_missing_source_quantities(recipe)
                        and not _has_any_quantity_estimate(recipe)
                    ):
                        recipe["lowConfidence"] = False
                        recipe["confidenceWarning"] = None

        # Check extraction confidence
        low_confidence, confidence_warning = _check_extraction_confidence(
            recipe=recipe,
            raw_text=confidence_content,
            extraction_quality=extraction_quality,
            has_audio_transcript=has_audio_transcript,
            has_linked_site=bool(linked_site_domain) or used_linked_site_context,
        )

        if low_confidence:
            print(f"⚠️ Low confidence extraction: {confidence_warning}")
            frame_source_context = combined_content
            if (
                matched_site_for_frames is not None
                and site_filled_amounts
                and not used_linked_site_context
            ):
                frame_source_context = _build_combined_source_content(
                    title=effective_title,
                    description=effective_description,
                    transcript=transcript_text,
                    notes=notes,
                    linked_site_domain=matched_site_for_frames.domain,
                    linked_site_content=matched_site_for_frames.source_text,
                )
            visual_result = await self._attempt_video_frame_recovery(
                url=url,
                platform=platform,
                location=location,
                source_context=frame_source_context,
                confidence_context=confidence_content,
                initial_recipe=recipe,
                base_method=extraction_method,
                thumbnail_url=thumbnail_url,
                has_audio_transcript=has_audio_transcript,
                progress_callback=progress_callback,
                enabled=not fast_mode,
                acquisition_failures=acquired.failures,
                linked_site_domain=linked_site_domain,
                site_filled_amounts=site_filled_amounts,
            )
            if visual_result:
                return visual_result

        final_linked_site_domain = (
            linked_site_domain
            if (
                linked_site_domain
                and recipe_has_any_site_filled_amount(recipe, site_filled_amounts)
            )
            else None
        )
        final_extraction_method = (
            _append_linked_site_method(extraction_method)
            if final_linked_site_domain
            else extraction_method
        )
        modalities = []
        if metadata.title or metadata.description:
            modalities.append("metadata")
        if has_audio_transcript:
            modalities.append("audio_transcript")
        if final_linked_site_domain:
            modalities.append("linked_site")
        source_evidence = (
            {
                "modalities": modalities,
                **(
                    {"linkedSite": {"domain": final_linked_site_domain}}
                    if final_linked_site_domain
                    else {}
                ),
                "sourceArtifactsRetained": False,
            }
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
            extraction_method=final_extraction_method,
            extraction_quality=extraction_quality,
            has_audio_transcript=has_audio_transcript,
            low_confidence=low_confidence,
            confidence_warning=confidence_warning,
            source_evidence=source_evidence,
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
        confidence_context: str | None = None,
        linked_site_domain: str | None = None,
        site_filled_amounts: Sequence[SiteFilledAmount] | None = None,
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
            site_filled_amounts=site_filled_amounts,
        ):
            print("⚠️ Video frame reconciliation did not improve the draft")
            return None

        recipe = visual_result.recipe
        recipe["media"] = {"thumbnail": thumbnail_url}
        # Decide linked-site attribution on the FINAL returned recipe only.
        effective_linked_site_domain = (
            linked_site_domain
            if (
                linked_site_domain
                and site_filled_amounts
                and recipe_has_any_site_filled_amount(recipe, site_filled_amounts)
            )
            else None
        )
        # Confidence and modality evidence read main's layout, not the model-facing one.
        evidence_context = source_context if confidence_context is None else confidence_context
        low_confidence, confidence_warning = _check_extraction_confidence(
            recipe=recipe,
            raw_text=evidence_context,
            extraction_quality="high" if has_audio_transcript else "good",
            has_audio_transcript=has_audio_transcript,
            is_visual_source=True,
            has_linked_site=bool(effective_linked_site_domain),
        )
        modalities = ["video_frames"]
        if effective_linked_site_domain:
            modalities.insert(0, "linked_site")
        if "VIDEO TITLE" in evidence_context or "VIDEO DESCRIPTION" in evidence_context:
            modalities.insert(0, "metadata")
        if has_audio_transcript:
            modalities.insert(0, "audio_transcript")
        clean_base_method = base_method.removesuffix("+linked-site")
        method = (
            f"{clean_base_method}+site+frames"
            if effective_linked_site_domain
            else f"{clean_base_method}+video-frames"
        )
        return FullExtractionResult(
            success=True,
            recipe=recipe,
            raw_text=source_context,
            thumbnail_url=thumbnail_url,
            extraction_method=method,
            extraction_quality="high" if has_audio_transcript else "good",
            has_audio_transcript=has_audio_transcript,
            low_confidence=low_confidence,
            confidence_warning=confidence_warning,
            source_evidence={
                "modalities": modalities,
                **(
                    {"linkedSite": {"domain": effective_linked_site_domain}}
                    if effective_linked_site_domain
                    else {}
                ),
                "frames": [
                    {"timestampSeconds": timestamp}
                    for timestamp in timestamps
                ],
                "sourceArtifactsRetained": False,
            },
            cover_frames=frames,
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
