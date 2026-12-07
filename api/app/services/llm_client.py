"""LLM service for recipe extraction with pinned Luna/Terra routing."""

import asyncio
import json
import re
from dataclasses import dataclass
from typing import Optional

import httpx

from app.ai_governance import PROMPT_VERSIONS, RECIPE_SCHEMA_VERSION, AIInvocationTracker
from app.config import get_settings
from app.recipe_estimates import drop_site_suggestions, normalize_recipe_estimates
from app.services.extraction_confidence import normalize_extraction_confidence
from app.services.prompts import (
    IMAGE_CLASSIFICATION_RESPONSE_FORMAT,
    PASTED_TEXT_SOURCE_URL,
    RECIPE_RESPONSE_FORMAT,
    get_image_classification_prompt,
    get_multi_image_ocr_prompt,
    get_ocr_extraction_prompt,
    get_pasted_text_recipe_extraction_prompt,
    get_recipe_extraction_prompt,
    get_tiktok_slideshow_prompt,
    get_video_frame_extraction_prompt,
)

settings = get_settings()


@dataclass
class ExtractionResult:
    """Result of LLM recipe extraction."""
    success: bool
    recipe: Optional[dict] = None
    error: Optional[str] = None
    model_used: Optional[str] = None
    latency_seconds: Optional[float] = None
    error_code: Optional[str] = None


@dataclass
class ImageClassificationResult:
    """Fail-closed classification for user-supplied recipe images."""

    success: bool
    classification: Optional[str] = None
    has_recipe_text: bool = False
    error: Optional[str] = None
    error_code: Optional[str] = None
    model_used: Optional[str] = None


class LLMService:
    """
    Service for LLM-based recipe extraction.
    
    Primary: GPT-5.6 Luna for routine structured extraction.
    Fallback: GPT-5.6 Terra after a failed or schema-invalid result.
    """
    
    SYSTEM_PROMPT = "You are a culinary extraction engine. Extract recipe information and return valid JSON only."
    
    # Model configurations
    PRIMARY_CONFIG = {
        "name": settings.recipe_extraction_model,
        "model": settings.recipe_extraction_model,
        "base_url": "https://api.openai.com/v1",
        "timeout": 60,
        "max_retries": 2,
        "allow_canary": True,
    }
    
    FALLBACK_CONFIG = {
        "name": settings.recipe_extraction_fallback_model,
        "model": settings.recipe_extraction_fallback_model,
        "base_url": "https://api.openai.com/v1",
        "timeout": 120,
        "max_retries": 1,
        "allow_canary": False,
        "rollout_variant": "fallback",
    }
    
    # Vision model configurations for OCR
    PRIMARY_VISION_CONFIG = {
        "name": settings.ocr_model,
        "model": settings.ocr_model,
        "base_url": "https://api.openai.com/v1",
        "timeout": 90,
        "max_retries": 2,
        "allow_canary": True,
    }
    
    FALLBACK_VISION_CONFIG = {
        "name": settings.ocr_fallback_model,
        "model": settings.ocr_fallback_model,
        "base_url": "https://api.openai.com/v1",
        "timeout": 120,
        "max_retries": 1,
        "allow_canary": False,
        "rollout_variant": "fallback",
    }
    
    def __init__(self):
        """Bind the configured provider credential for this process."""

        self.openai_api_key = settings.openai_api_key
        
    async def extract_recipe(
        self,
        source_url: str,
        content: str,
        location: str = "Guam",
        use_fallback: bool = True
    ) -> ExtractionResult:
        """
        Extract structured recipe data using LLM.
        
        Tries Luna first and falls back to Terra after a failed result.
        
        Args:
            source_url: Original video URL
            content: Combined text content (title + description + transcript)
            location: Location for cost estimation
            use_fallback: Whether to use the configured Terra fallback
            
        Returns:
            ExtractionResult with recipe dict or error
        """
        print("🤖 Extracting recipe...")
        print(f"📍 Location: {location}")
        print(f"📝 Content length: {len(content)} chars")
        
        # Sanitize content
        sanitized_content = self._sanitize_text(content)
        
        # Generate prompt
        prompt = get_recipe_extraction_prompt(source_url, sanitized_content, location)
        
        if not settings.is_ai_capability_enabled("recipe_extraction"):
            return ExtractionResult(success=False, error="Recipe extraction is temporarily unavailable")

        # Try the low-cost primary first.
        if self.openai_api_key:
            print(f"🚀 Trying {self.PRIMARY_CONFIG['name']}...")
            result = await self._try_extraction(
                config=self.PRIMARY_CONFIG,
                api_key=self.openai_api_key,
                prompt=prompt,
                source_url=source_url,
                location=location,
                fallback_reason=None,
                prompt_version=PROMPT_VERSIONS["recipe_extraction"],
            )
            
            if result.success:
                return result
            else:
                print(f"⚠️ {self.PRIMARY_CONFIG['name']} failed: {result.error}")
        
        # Fall back to GPT
        if use_fallback and self.openai_api_key:
            print(f"🔄 Falling back to {self.FALLBACK_CONFIG['name']}...")
            result = await self._try_extraction(
                config=self.FALLBACK_CONFIG,
                api_key=self.openai_api_key,
                prompt=prompt,
                source_url=source_url,
                location=location,
                fallback_reason=result.error_code or "primary_failed",
                prompt_version=PROMPT_VERSIONS["recipe_extraction"],
            )
            
            if result.success:
                return result
            else:
                print(f"❌ {self.FALLBACK_CONFIG['name']} also failed: {result.error}")
        
        # Both failed
        return ExtractionResult(
            success=False,
            error="All extraction attempts failed"
        )

    async def extract_from_text(
        self,
        content: str,
        location: str = "Guam",
        use_fallback: bool = True,
    ) -> ExtractionResult:
        """Extract a reviewable recipe draft from user-pasted text."""
        sanitized_content = self._sanitize_pasted_text(content)
        prompt = get_pasted_text_recipe_extraction_prompt(sanitized_content, location)

        if not settings.is_ai_capability_enabled("recipe_extraction"):
            return ExtractionResult(
                success=False,
                error="Recipe extraction is temporarily unavailable",
            )

        primary_result: ExtractionResult | None = None
        if self.openai_api_key:
            primary_result = await self._try_extraction(
                config=self.PRIMARY_CONFIG,
                api_key=self.openai_api_key,
                prompt=prompt,
                source_url=PASTED_TEXT_SOURCE_URL,
                location=location,
                fallback_reason=None,
                prompt_version=PROMPT_VERSIONS["pasted_text"],
            )
            if primary_result.success:
                return primary_result

        if use_fallback and self.openai_api_key:
            fallback_result = await self._try_extraction(
                config=self.FALLBACK_CONFIG,
                api_key=self.openai_api_key,
                prompt=prompt,
                source_url=PASTED_TEXT_SOURCE_URL,
                location=location,
                fallback_reason=(
                    primary_result.error_code if primary_result else "primary_unavailable"
                ),
                prompt_version=PROMPT_VERSIONS["pasted_text"],
            )
            if fallback_result.success:
                return fallback_result

        return ExtractionResult(success=False, error="All extraction attempts failed")
    
    async def extract_from_image(
        self,
        image_base64: str,
        location: str = "Guam",
        use_fallback: bool = True
    ) -> ExtractionResult:
        """
        Extract recipe from an image (OCR) using vision models.
        
        Tries Luna vision first and falls back to Terra after a failed result.
        
        Args:
            image_base64: Base64 encoded image data
            location: Location for cost estimation
            use_fallback: Whether to use the configured Terra fallback
            
        Returns:
            ExtractionResult with recipe dict or error
        """
        print("📸 Extracting recipe from image...")
        print(f"📍 Location: {location}")
        print(f"🖼️ Image size: {len(image_base64) // 1024}KB (base64)")
        
        # Generate OCR prompt
        prompt = get_ocr_extraction_prompt(location)
        
        if not settings.is_ai_capability_enabled("ocr"):
            return ExtractionResult(success=False, error="OCR is temporarily unavailable")

        if self.openai_api_key:
            print(f"🚀 Trying {self.PRIMARY_VISION_CONFIG['name']}...")
            result = await self._try_vision_extraction(
                config=self.PRIMARY_VISION_CONFIG,
                api_key=self.openai_api_key,
                prompt=prompt,
                image_base64=image_base64,
                location=location,
                fallback_reason=None,
            )
            
            if result.success:
                return result
            else:
                print(f"⚠️ {self.PRIMARY_VISION_CONFIG['name']} failed: {result.error}")
        
        if use_fallback and self.openai_api_key:
            print(f"🔄 Falling back to {self.FALLBACK_VISION_CONFIG['name']}...")
            result = await self._try_vision_extraction(
                config=self.FALLBACK_VISION_CONFIG,
                api_key=self.openai_api_key,
                prompt=prompt,
                image_base64=image_base64,
                location=location,
                fallback_reason=result.error_code or "primary_failed",
            )
            
            if result.success:
                return result
            else:
                print(f"❌ {self.FALLBACK_VISION_CONFIG['name']} also failed: {result.error}")
        
        # Both failed
        return ExtractionResult(
            success=False,
            error="All vision extraction attempts failed"
        )

    async def classify_recipe_images(
        self,
        images_base64: list[str],
        *,
        use_fallback: bool = True,
    ) -> ImageClassificationResult:
        """Classify document evidence before allowing recipe OCR extraction."""

        if not images_base64:
            return ImageClassificationResult(
                success=False,
                error="No images were supplied for classification",
                error_code="missing_images",
            )
        if not settings.is_ai_capability_enabled("ocr"):
            return ImageClassificationResult(
                success=False,
                error="OCR is temporarily unavailable",
                error_code="ocr_disabled",
            )

        primary_result: ImageClassificationResult | None = None
        if self.openai_api_key:
            primary_result = await self._try_image_classification(
                config=self.PRIMARY_VISION_CONFIG,
                images_base64=images_base64,
                fallback_reason=None,
            )
            if primary_result.success:
                return primary_result

        if use_fallback and self.openai_api_key:
            fallback_result = await self._try_image_classification(
                config=self.FALLBACK_VISION_CONFIG,
                images_base64=images_base64,
                fallback_reason=(
                    primary_result.error_code if primary_result else "primary_unavailable"
                ),
            )
            if fallback_result.success:
                return fallback_result
            return fallback_result

        return primary_result or ImageClassificationResult(
            success=False,
            error="Image classification is unavailable",
            error_code="classification_unavailable",
        )

    async def _try_image_classification(
        self,
        *,
        config: dict,
        images_base64: list[str],
        fallback_reason: str | None,
    ) -> ImageClassificationResult:
        """Call one vision model with bounded retries for input classification."""

        last_result: ImageClassificationResult | None = None
        for attempt in range(config["max_retries"] + 1):
            if attempt:
                await asyncio.sleep(2 ** (attempt - 1))
            try:
                result = await self._call_image_classification(
                    config=config,
                    images_base64=images_base64,
                    fallback_reason=fallback_reason,
                )
            except Exception as error:
                last_result = ImageClassificationResult(
                    success=False,
                    error="Image classification provider call failed",
                    error_code=type(error).__name__,
                    model_used=config["name"],
                )
                continue
            if result.success:
                return result
            last_result = result
        return last_result or ImageClassificationResult(
            success=False,
            error="Image classification failed",
            error_code="classification_failed",
            model_used=config["name"],
        )

    async def _call_image_classification(
        self,
        *,
        config: dict,
        images_base64: list[str],
        fallback_reason: str | None,
    ) -> ImageClassificationResult:
        """Send ordered images to the strict classification schema."""

        content = []
        for index, image_base64 in enumerate(images_base64):
            content.append(
                {
                    "type": "text",
                    "text": f"[IMAGE {index + 1} OF {len(images_base64)}]",
                }
            )
            content.append(
                {
                    "type": "image_url",
                    "image_url": {
                        "url": (
                            f"data:{self._get_mime_type(image_base64)};base64,"
                            f"{image_base64}"
                        )
                    },
                }
            )
        content.append(
            {
                "type": "text",
                "text": get_image_classification_prompt(len(images_base64)),
            }
        )

        headers = {
            "Authorization": f"Bearer {self.openai_api_key}",
            "Content-Type": "application/json",
        }
        async with AIInvocationTracker(
            capability="ocr",
            primary_model=config["model"],
            prompt_version=PROMPT_VERSIONS["image_classification"],
            schema_version="recipe-image-classification-v1",
            fallback_reason=fallback_reason,
            allow_canary=config.get("allow_canary", True),
            rollout_variant=config.get("rollout_variant"),
        ) as invocation:
            payload = {
                "model": invocation.model,
                "messages": [
                    {
                        "role": "system",
                        "content": "Classify image evidence. Return valid JSON only.",
                    },
                    {"role": "user", "content": content},
                ],
                "reasoning_effort": settings.openai_reasoning_effort,
                "max_completion_tokens": 300,
                "response_format": IMAGE_CLASSIFICATION_RESPONSE_FORMAT,
            }
            async with httpx.AsyncClient(
                timeout=config["timeout"] + len(images_base64) * 5
            ) as client:
                response = await client.post(
                    f"{config['base_url']}/chat/completions",
                    headers=headers,
                    json=payload,
                )
            if response.status_code != 200:
                error_code = f"provider_http_{response.status_code}"
                invocation.fail(error_code)
                return ImageClassificationResult(
                    success=False,
                    error="Image classification provider request failed",
                    error_code=error_code,
                    model_used=invocation.model,
                )

            data = response.json()
            raw_content, response_error = self._provider_recipe_content(data)
            if response_error:
                invocation.fail(response_error, data)
                return ImageClassificationResult(
                    success=False,
                    error="The model could not classify the image",
                    error_code=response_error,
                    model_used=invocation.model,
                )
            parsed = self._parse_json_response(raw_content)
            allowed = {
                "recipe_document",
                "multi_page_recipe",
                "dish_photo",
                "unreadable",
                "unsupported",
            }
            classification = parsed.get("classification") if isinstance(parsed, dict) else None
            has_recipe_text = parsed.get("hasRecipeText") if isinstance(parsed, dict) else None
            consistent = (
                classification in {"recipe_document", "multi_page_recipe"}
                and has_recipe_text is True
            ) or (
                classification in {"dish_photo", "unreadable", "unsupported"}
                and has_recipe_text is False
            )
            if classification not in allowed or not consistent:
                invocation.fail("invalid_classification", data)
                return ImageClassificationResult(
                    success=False,
                    error="The model returned an invalid image classification",
                    error_code="invalid_classification",
                    model_used=invocation.model,
                )

            invocation.succeed(data)
            return ImageClassificationResult(
                success=True,
                classification=classification,
                has_recipe_text=has_recipe_text,
                model_used=invocation.model,
            )
    
    async def extract_from_tiktok_slideshow(
        self,
        images_base64: list[str],
        source_url: str,
        source_context: str = "",
        location: str = "Guam",
        use_fallback: bool = True
    ) -> ExtractionResult:
        """
        Extract recipe from TikTok photo/slideshow posts using vision models.
        
        TikTok slideshows show recipes VISUALLY with minimal text.
        Uses a specialized prompt that emphasizes visual analysis.
        
        Args:
            images_base64: List of base64 encoded slideshow images
            source_url: Original TikTok slideshow URL
            source_context: Caption/title metadata to use as source evidence
            location: Location for cost estimation
            use_fallback: Whether to use the configured Terra fallback
            
        Returns:
            ExtractionResult with recipe dict or error
        """
        num_images = len(images_base64)
        print(f"📸 Extracting recipe from {num_images} TikTok slideshow images...")
        print(f"📍 Location: {location}")
        total_size = sum(len(img) for img in images_base64) // 1024
        print(f"🖼️ Total size: {total_size}KB (base64)")
        
        # Use TikTok slideshow-specific prompt (visual analysis)
        prompt = get_tiktok_slideshow_prompt(
            num_images,
            source_url=source_url,
            source_context=self._sanitize_pasted_text(source_context)[:12_000],
            location=location,
        )
        
        if not settings.is_ai_capability_enabled("ocr"):
            return ExtractionResult(success=False, error="OCR is temporarily unavailable")

        if self.openai_api_key:
            print(f"🚀 Trying {self.PRIMARY_VISION_CONFIG['name']} with {num_images} slideshow images...")
            result = await self._try_multi_image_extraction(
                config=self.PRIMARY_VISION_CONFIG,
                api_key=self.openai_api_key,
                prompt=prompt,
                images_base64=images_base64,
                location=location,
                fallback_reason=None,
                source_url=source_url,
                prompt_version=PROMPT_VERSIONS["tiktok_slideshow"],
            )
            
            if result.success:
                return result
            else:
                print(f"⚠️ {self.PRIMARY_VISION_CONFIG['name']} failed: {result.error}")
        
        if use_fallback and self.openai_api_key:
            print(f"🔄 Falling back to {self.FALLBACK_VISION_CONFIG['name']}...")
            result = await self._try_multi_image_extraction(
                config=self.FALLBACK_VISION_CONFIG,
                api_key=self.openai_api_key,
                prompt=prompt,
                images_base64=images_base64,
                location=location,
                fallback_reason=result.error_code or "primary_failed",
                source_url=source_url,
                prompt_version=PROMPT_VERSIONS["tiktok_slideshow"],
            )
            
            if result.success:
                return result
            else:
                print(f"❌ {self.FALLBACK_VISION_CONFIG['name']} also failed: {result.error}")
        
        # Both failed
        return ExtractionResult(
            success=False,
            error="All TikTok slideshow extraction attempts failed"
        )
    
    async def extract_from_images(
        self,
        images_base64: list[str],
        location: str = "Guam",
        use_fallback: bool = True
    ) -> ExtractionResult:
        """
        Extract recipe from multiple images (OCR) using vision models.
        
        Used for multi-page recipes, front/back recipe cards, etc.
        
        Args:
            images_base64: List of base64 encoded image data
            location: Location for cost estimation
            use_fallback: Whether to use the configured Terra fallback
            
        Returns:
            ExtractionResult with recipe dict or error
        """
        num_images = len(images_base64)
        print(f"📸 Extracting recipe from {num_images} images...")
        print(f"📍 Location: {location}")
        total_size = sum(len(img) for img in images_base64) // 1024
        print(f"🖼️ Total size: {total_size}KB (base64)")
        
        # Use multi-image prompt
        prompt = get_multi_image_ocr_prompt(num_images, location)
        
        if not settings.is_ai_capability_enabled("ocr"):
            return ExtractionResult(success=False, error="OCR is temporarily unavailable")

        if self.openai_api_key:
            print(f"🚀 Trying {self.PRIMARY_VISION_CONFIG['name']} with {num_images} images...")
            result = await self._try_multi_image_extraction(
                config=self.PRIMARY_VISION_CONFIG,
                api_key=self.openai_api_key,
                prompt=prompt,
                images_base64=images_base64,
                location=location,
                fallback_reason=None,
                source_url="photo-upload",
                prompt_version=PROMPT_VERSIONS["ocr"],
            )
            
            if result.success:
                return result
            else:
                print(f"⚠️ {self.PRIMARY_VISION_CONFIG['name']} failed: {result.error}")
        
        if use_fallback and self.openai_api_key:
            print(f"🔄 Falling back to {self.FALLBACK_VISION_CONFIG['name']}...")
            result = await self._try_multi_image_extraction(
                config=self.FALLBACK_VISION_CONFIG,
                api_key=self.openai_api_key,
                prompt=prompt,
                images_base64=images_base64,
                location=location,
                fallback_reason=result.error_code or "primary_failed",
                source_url="photo-upload",
                prompt_version=PROMPT_VERSIONS["ocr"],
            )
            
            if result.success:
                return result
            else:
                print(f"❌ {self.FALLBACK_VISION_CONFIG['name']} also failed: {result.error}")
        
        # Both failed
        return ExtractionResult(
            success=False,
            error="All multi-image extraction attempts failed"
        )

    async def extract_from_video_frames(
        self,
        *,
        images_base64: list[str],
        frame_timestamps: list[float],
        source_url: str,
        source_context: str,
        initial_recipe: dict | None,
        location: str = "Guam",
        use_fallback: bool = True,
    ) -> ExtractionResult:
        """Reconcile sampled normal-video frames with caption/audio evidence."""

        if not images_base64 or len(images_base64) != len(frame_timestamps):
            return ExtractionResult(
                success=False,
                error="Video frame evidence was incomplete",
                error_code="invalid_frame_evidence",
            )
        if not settings.is_ai_capability_enabled("ocr"):
            return ExtractionResult(
                success=False, error="OCR is temporarily unavailable", error_code="ocr_disabled",
            )

        prompt = get_video_frame_extraction_prompt(
            source_url=source_url,
            source_context=self._sanitize_pasted_text(source_context)[:20_000],
            initial_recipe=initial_recipe,
            frame_timestamps=frame_timestamps,
            location=location,
        )
        labels = [f"VIDEO FRAME @ {timestamp:.2f} SECONDS" for timestamp in frame_timestamps]
        primary_result: ExtractionResult | None = None
        if self.openai_api_key:
            primary_result = await self._try_multi_image_extraction(
                config=self.PRIMARY_VISION_CONFIG,
                api_key=self.openai_api_key,
                prompt=prompt,
                images_base64=images_base64,
                location=location,
                fallback_reason=None,
                source_url=source_url,
                prompt_version=PROMPT_VERSIONS["video_frames"],
                image_labels=labels,
            )
            if primary_result.success:
                return primary_result

        fallback_result: ExtractionResult | None = None
        if use_fallback and self.openai_api_key:
            fallback_result = await self._try_multi_image_extraction(
                config=self.FALLBACK_VISION_CONFIG,
                api_key=self.openai_api_key,
                prompt=prompt,
                images_base64=images_base64,
                location=location,
                fallback_reason=(
                    primary_result.error_code if primary_result else "primary_unavailable"
                ),
                source_url=source_url,
                prompt_version=PROMPT_VERSIONS["video_frames"],
                image_labels=labels,
            )
            if fallback_result.success:
                return fallback_result

        return fallback_result or primary_result or ExtractionResult(
            success=False,
            error="Video frame extraction is unavailable",
            error_code="ocr_disabled",
        )
    
    async def generate_json(self, prompt: str) -> Optional[dict]:
        """
        Generate JSON using the configured routine and fallback models.
        
        Simpler interface for when you just need JSON output without
        the full recipe extraction pipeline.
        
        Returns the parsed JSON dict, or None if extraction failed.
        """
        
        if not settings.is_ai_capability_enabled("enrichment"):
            return None

        if self.openai_api_key:
            try:
                result = await self._call_simple_llm(
                    config={
                        **self.PRIMARY_CONFIG,
                        "name": settings.enrichment_model,
                        "model": settings.enrichment_model,
                    },
                    api_key=self.openai_api_key,
                    prompt=prompt,
                    fallback_reason=None,
                )
                if result:
                    return result
            except Exception as e:
                print(f"⚠️ Primary enrichment model failed: {e}")
        
        # Use the higher-capability fallback after a failed routine response.
        if self.openai_api_key:
            try:
                result = await self._call_simple_llm(
                    config=self.FALLBACK_CONFIG,
                    api_key=self.openai_api_key,
                    prompt=prompt,
                    fallback_reason="primary_failed",
                )
                if result:
                    return result
            except Exception as e:
                print(f"⚠️ Fallback enrichment model also failed: {e}")
        
        return None
    
    async def _call_simple_llm(
        self,
        config: dict,
        api_key: str,
        prompt: str,
        fallback_reason: str | None,
    ) -> Optional[dict]:
        """Make a simple LLM API call and return parsed JSON."""
        
        headers = {
            "Authorization": f"Bearer {api_key}",
            "Content-Type": "application/json",
        }
        
        async with AIInvocationTracker(
            capability="enrichment",
            primary_model=config["model"],
            prompt_version=PROMPT_VERSIONS["enrichment"],
            schema_version="generic-json-v1",
            fallback_reason=fallback_reason,
            allow_canary=config.get("allow_canary", True),
            rollout_variant=config.get("rollout_variant"),
        ) as invocation:
            payload = {
                "model": invocation.model,
                "messages": [
                    {"role": "system", "content": self.SYSTEM_PROMPT},
                    {"role": "user", "content": prompt},
                ],
                "reasoning_effort": settings.openai_reasoning_effort,
                "max_completion_tokens": 4000,
                "response_format": {"type": "json_object"},
            }
            url = f"{config['base_url']}/chat/completions"

            async with httpx.AsyncClient(timeout=config["timeout"]) as client:
                response = await client.post(url, headers=headers, json=payload)

            if response.status_code != 200:
                invocation.fail(f"provider_http_{response.status_code}")
                return None

            data = response.json()
            raw_content = data["choices"][0]["message"]["content"]
            if not raw_content:
                invocation.fail("empty_response", data)
                return None

            parsed = self._parse_json_response(raw_content)
            if parsed is None:
                invocation.fail("invalid_json", data)
                return None
            invocation.succeed(data)
            return parsed
    
    async def _try_multi_image_extraction(
        self,
        config: dict,
        api_key: str,
        prompt: str,
        images_base64: list[str],
        location: str,
        fallback_reason: str | None,
        source_url: str,
        prompt_version: str,
        image_labels: list[str] | None = None,
    ) -> ExtractionResult:
        """Try multi-image extraction with a specific model, with retries."""
        
        last_error = None
        last_error_code = None
        
        for attempt in range(config["max_retries"] + 1):
            if attempt > 0:
                wait_time = 2 ** (attempt - 1)
                print(f"   Retry {attempt}/{config['max_retries']} after {wait_time}s...")
                await asyncio.sleep(wait_time)
            
            try:
                result = await self._call_multi_image_vision_llm(
                    config=config,
                    api_key=api_key,
                    prompt=prompt,
                    images_base64=images_base64,
                    location=location,
                    fallback_reason=fallback_reason,
                    source_url=source_url,
                    prompt_version=prompt_version,
                    image_labels=image_labels,
                )
                
                if result.success:
                    return result
                else:
                    last_error = result.error
                    last_error_code = result.error_code
                    
            except Exception as e:
                last_error = str(e)
                print(f"   Attempt {attempt + 1} error: {last_error[:100]}")
        
        return ExtractionResult(
            success=False,
            error=last_error,
            model_used=config["name"],
            error_code=last_error_code or "provider_error",
        )
    
    async def _call_multi_image_vision_llm(
        self,
        config: dict,
        api_key: str,
        prompt: str,
        images_base64: list[str],
        location: str,
        fallback_reason: str | None,
        source_url: str,
        prompt_version: str,
        image_labels: list[str] | None = None,
    ) -> ExtractionResult:
        """Make a multi-image vision LLM API call."""
        
        import time
        start_time = time.time()
        
        headers = {
            "Authorization": f"Bearer {api_key}",
            "Content-Type": "application/json",
        }
        
        # Build content with a provenance label before every image.
        content = []
        for i, img_base64 in enumerate(images_base64):
            content.append({
                "type": "text",
                "text": (
                    f"[{image_labels[i]}]"
                    if image_labels and i < len(image_labels)
                    else f"[PAGE {i + 1} OF {len(images_base64)}]"
                )
            })
            mime_type = self._get_mime_type(img_base64)
            content.append({
                "type": "image_url",
                "image_url": {
                    "url": f"data:{mime_type};base64,{img_base64}"
                }
            })
        
        # Add the prompt at the end
        content.append({
            "type": "text",
            "text": prompt
        })
        
        async with AIInvocationTracker(
            capability="ocr",
            primary_model=config["model"],
            prompt_version=prompt_version,
            schema_version=RECIPE_SCHEMA_VERSION,
            fallback_reason=fallback_reason,
            allow_canary=config.get("allow_canary", True),
            rollout_variant=config.get("rollout_variant"),
        ) as invocation:
            payload = {
                "model": invocation.model,
                "messages": [
                    {"role": "system", "content": self.SYSTEM_PROMPT},
                    {"role": "user", "content": content},
                ],
                "reasoning_effort": settings.openai_reasoning_effort,
                "max_completion_tokens": 5000,
                "response_format": RECIPE_RESPONSE_FORMAT,
            }
            url = f"{config['base_url']}/chat/completions"
            timeout = config["timeout"] + (len(images_base64) * 15)

            async with httpx.AsyncClient(timeout=timeout) as client:
                response = await client.post(url, headers=headers, json=payload)

            latency = time.time() - start_time
            if response.status_code != 200:
                error_code = f"provider_http_{response.status_code}"
                invocation.fail(error_code)
                return ExtractionResult(
                    success=False,
                    error="AI provider request failed",
                    model_used=invocation.model,
                    latency_seconds=latency,
                    error_code=error_code,
                )

            data = response.json()
            raw_content, response_error = self._provider_recipe_content(data)
            if response_error:
                invocation.fail(response_error, data)
                return ExtractionResult(
                    success=False,
                    error="The model could not return a recipe",
                    model_used=invocation.model,
                    latency_seconds=latency,
                    error_code=response_error,
                )

            recipe_data = self._parse_json_response(raw_content)
            raw_validation_error = self._raw_recipe_validation_error(recipe_data)
            if raw_validation_error:
                invocation.fail(raw_validation_error, data)
                return ExtractionResult(
                    success=False,
                    error="Failed to parse a recipe from response",
                    model_used=invocation.model,
                    latency_seconds=latency,
                    error_code=raw_validation_error,
                )

            recipe_data = self._post_process_recipe(recipe_data, source_url, location)
            validation_error = self._recipe_validation_error(recipe_data)
            if validation_error:
                invocation.fail(validation_error, data)
                return ExtractionResult(
                    success=False,
                    error="Extracted recipe was incomplete",
                    model_used=invocation.model,
                    latency_seconds=latency,
                    error_code=validation_error,
                )

            invocation.succeed(data)
            return ExtractionResult(
                success=True,
                recipe=recipe_data,
                model_used=invocation.model,
                latency_seconds=latency,
            )
    
    def _get_mime_type(self, image_base64: str) -> str:
        """Determine MIME type from base64 image data."""
        if image_base64.startswith("/9j/"):
            return "image/jpeg"
        elif image_base64.startswith("iVBOR"):
            return "image/png"
        elif image_base64.startswith("R0lG"):
            return "image/gif"
        elif image_base64.startswith("UklG"):
            return "image/webp"
        return "image/jpeg"  # Default to jpeg
    
    async def _try_vision_extraction(
        self,
        config: dict,
        api_key: str,
        prompt: str,
        image_base64: str,
        location: str,
        fallback_reason: str | None,
    ) -> ExtractionResult:
        """Try vision extraction with a specific model, with retries."""
        
        last_error = None
        last_error_code = None
        
        for attempt in range(config["max_retries"] + 1):
            if attempt > 0:
                wait_time = 2 ** (attempt - 1)
                print(f"   Retry {attempt}/{config['max_retries']} after {wait_time}s...")
                await asyncio.sleep(wait_time)
            
            try:
                result = await self._call_vision_llm(
                    config=config,
                    api_key=api_key,
                    prompt=prompt,
                    image_base64=image_base64,
                    location=location,
                    fallback_reason=fallback_reason,
                )
                
                if result.success:
                    return result
                else:
                    last_error = result.error
                    last_error_code = result.error_code
                    
            except Exception as e:
                last_error = str(e)
                print(f"   Attempt {attempt + 1} error: {last_error[:100]}")
        
        return ExtractionResult(
            success=False,
            error=last_error,
            model_used=config["name"],
            error_code=last_error_code or "provider_error",
        )
    
    async def _call_vision_llm(
        self,
        config: dict,
        api_key: str,
        prompt: str,
        image_base64: str,
        location: str,
        fallback_reason: str | None,
    ) -> ExtractionResult:
        """Make a single vision LLM API call."""
        
        import time
        start_time = time.time()
        
        headers = {
            "Authorization": f"Bearer {api_key}",
            "Content-Type": "application/json",
        }
        
        # Determine image MIME type (default to jpeg)
        mime_type = "image/jpeg"
        if image_base64.startswith("/9j/"):
            mime_type = "image/jpeg"
        elif image_base64.startswith("iVBOR"):
            mime_type = "image/png"
        elif image_base64.startswith("R0lG"):
            mime_type = "image/gif"
        elif image_base64.startswith("UklG"):
            mime_type = "image/webp"
        
        async with AIInvocationTracker(
            capability="ocr",
            primary_model=config["model"],
            prompt_version=PROMPT_VERSIONS["ocr"],
            schema_version=RECIPE_SCHEMA_VERSION,
            fallback_reason=fallback_reason,
            allow_canary=config.get("allow_canary", True),
            rollout_variant=config.get("rollout_variant"),
        ) as invocation:
            payload = {
                "model": invocation.model,
                "messages": [
                    {"role": "system", "content": self.SYSTEM_PROMPT},
                    {
                        "role": "user",
                        "content": [
                            {
                                "type": "image_url",
                                "image_url": {"url": f"data:{mime_type};base64,{image_base64}"},
                            },
                            {"type": "text", "text": prompt},
                        ],
                    },
                ],
                "temperature": 0.1,
                "reasoning_effort": settings.openai_reasoning_effort,
                "max_completion_tokens": 4000,
                "response_format": RECIPE_RESPONSE_FORMAT,
            }
            url = f"{config['base_url']}/chat/completions"

            async with httpx.AsyncClient(timeout=config["timeout"]) as client:
                response = await client.post(url, headers=headers, json=payload)

            latency = time.time() - start_time
            if response.status_code != 200:
                error_code = f"provider_http_{response.status_code}"
                invocation.fail(error_code)
                return ExtractionResult(
                    success=False,
                    error="AI provider request failed",
                    model_used=invocation.model,
                    latency_seconds=latency,
                    error_code=error_code,
                )

            data = response.json()
            raw_content, response_error = self._provider_recipe_content(data)
            if response_error:
                invocation.fail(response_error, data)
                return ExtractionResult(
                    success=False,
                    error="The model could not return a recipe",
                    model_used=invocation.model,
                    latency_seconds=latency,
                    error_code=response_error,
                )

            recipe_data = self._parse_json_response(raw_content)
            raw_validation_error = self._raw_recipe_validation_error(recipe_data)
            if raw_validation_error:
                invocation.fail(raw_validation_error, data)
                return ExtractionResult(
                    success=False,
                    error="Failed to parse a recipe from response",
                    model_used=invocation.model,
                    latency_seconds=latency,
                    error_code=raw_validation_error,
                )

            recipe_data = self._post_process_recipe(recipe_data, "photo-upload", location)
            validation_error = self._recipe_validation_error(recipe_data)
            if validation_error:
                invocation.fail(validation_error, data)
                return ExtractionResult(
                    success=False,
                    error="Extracted recipe was incomplete",
                    model_used=invocation.model,
                    latency_seconds=latency,
                    error_code=validation_error,
                )

            invocation.succeed(data)
            return ExtractionResult(
                success=True,
                recipe=recipe_data,
                model_used=invocation.model,
                latency_seconds=latency,
            )
    
    async def _try_extraction(
        self,
        config: dict,
        api_key: str,
        prompt: str,
        source_url: str,
        location: str,
        fallback_reason: str | None,
        prompt_version: str,
    ) -> ExtractionResult:
        """Try extraction with a specific model, with retries."""
        
        last_error = None
        last_error_code = None
        
        for attempt in range(config["max_retries"] + 1):
            if attempt > 0:
                # Exponential backoff: 1s, 2s, 4s...
                wait_time = 2 ** (attempt - 1)
                print(f"   Retry {attempt}/{config['max_retries']} after {wait_time}s...")
                await asyncio.sleep(wait_time)
            
            try:
                result = await self._call_llm(
                    config=config,
                    api_key=api_key,
                    prompt=prompt,
                    source_url=source_url,
                    location=location,
                    fallback_reason=fallback_reason,
                    prompt_version=prompt_version,
                )
                
                if result.success:
                    return result
                else:
                    last_error = result.error
                    last_error_code = result.error_code
                    
            except Exception as e:
                last_error = str(e)
                print(f"   Attempt {attempt + 1} error: {last_error[:100]}")
        
        return ExtractionResult(
            success=False,
            error=last_error,
            model_used=config["name"],
            error_code=last_error_code or "provider_error",
        )
    
    async def _call_llm(
        self,
        config: dict,
        api_key: str,
        prompt: str,
        source_url: str,
        location: str,
        fallback_reason: str | None,
        prompt_version: str,
    ) -> ExtractionResult:
        """Make a single LLM API call."""
        
        import time
        start_time = time.time()
        
        headers = {
            "Authorization": f"Bearer {api_key}",
            "Content-Type": "application/json",
        }
        
        async with AIInvocationTracker(
            capability="recipe_extraction",
            primary_model=config["model"],
            prompt_version=prompt_version,
            schema_version=RECIPE_SCHEMA_VERSION,
            fallback_reason=fallback_reason,
            allow_canary=config.get("allow_canary", True),
            rollout_variant=config.get("rollout_variant"),
        ) as invocation:
            payload = {
                "model": invocation.model,
                "messages": [
                    {"role": "system", "content": self.SYSTEM_PROMPT},
                    {"role": "user", "content": prompt},
                ],
                "reasoning_effort": settings.openai_reasoning_effort,
                "max_completion_tokens": 4000,
                "response_format": RECIPE_RESPONSE_FORMAT,
            }
            url = f"{config['base_url']}/chat/completions"

            async with httpx.AsyncClient(timeout=config["timeout"]) as client:
                response = await client.post(url, headers=headers, json=payload)

            latency = time.time() - start_time
            if response.status_code != 200:
                error_code = f"provider_http_{response.status_code}"
                invocation.fail(error_code)
                return ExtractionResult(
                    success=False,
                    error="AI provider request failed",
                    model_used=invocation.model,
                    latency_seconds=latency,
                    error_code=error_code,
                )

            data = response.json()
            raw_content, response_error = self._provider_recipe_content(data)
            if response_error:
                invocation.fail(response_error, data)
                return ExtractionResult(
                    success=False,
                    error="The model could not return a recipe",
                    model_used=invocation.model,
                    latency_seconds=latency,
                    error_code=response_error,
                )

            recipe_data = self._parse_json_response(raw_content)
            raw_validation_error = self._raw_recipe_validation_error(recipe_data)
            if raw_validation_error:
                invocation.fail(raw_validation_error, data)
                return ExtractionResult(
                    success=False,
                    error="Failed to parse a recipe from response",
                    model_used=invocation.model,
                    latency_seconds=latency,
                    error_code=raw_validation_error,
                )

            recipe_data = self._post_process_recipe(recipe_data, source_url, location)
            validation_error = self._recipe_validation_error(recipe_data)
            if validation_error:
                invocation.fail(validation_error, data)
                return ExtractionResult(
                    success=False,
                    error="Extracted recipe was incomplete",
                    model_used=invocation.model,
                    latency_seconds=latency,
                    error_code=validation_error,
                )

            invocation.succeed(data)
            return ExtractionResult(
                success=True,
                recipe=recipe_data,
                model_used=invocation.model,
                latency_seconds=latency,
            )
    
    @staticmethod
    def _provider_recipe_content(data: object) -> tuple[str | None, str | None]:
        """Return structured recipe content while handling provider refusals safely."""
        if not isinstance(data, dict):
            return None, "invalid_provider_response"
        try:
            message = data["choices"][0]["message"]
        except (KeyError, IndexError, TypeError):
            return None, "invalid_provider_response"
        if not isinstance(message, dict):
            return None, "invalid_provider_response"
        if message.get("refusal"):
            return None, "model_refusal"
        content = message.get("content")
        if not isinstance(content, str) or not content.strip():
            return None, "empty_response"
        return content, None

    def _parse_json_response(self, raw_content: str) -> Optional[dict]:
        """Parse JSON from LLM response, handling markdown code blocks."""
        
        # Try direct parse first
        try:
            return json.loads(raw_content)
        except json.JSONDecodeError:
            pass
        
        # Try extracting from markdown code block
        json_str = raw_content
        
        if "```json" in json_str:
            try:
                json_str = json_str.split("```json")[1].split("```")[0]
                return json.loads(json_str.strip())
            except (IndexError, json.JSONDecodeError):
                pass
        
        if "```" in json_str:
            try:
                json_str = json_str.split("```")[1].split("```")[0]
                return json.loads(json_str.strip())
            except (IndexError, json.JSONDecodeError):
                pass
        
        # Try finding JSON object in content
        try:
            # Find first { and last }
            start = raw_content.find("{")
            end = raw_content.rfind("}") + 1
            if start >= 0 and end > start:
                return json.loads(raw_content[start:end])
        except json.JSONDecodeError:
            pass
        
        return None

    @staticmethod
    def _raw_recipe_validation_error(recipe: object) -> str | None:
        """Reject malformed provider shapes before post-processing mutates them."""

        if not isinstance(recipe, dict):
            return "invalid_json"
        components = recipe.get("components")
        if components is not None:
            if not isinstance(components, list) or any(
                not isinstance(component, dict) for component in components
            ):
                return "invalid_components"
            if any(
                key in component and not isinstance(component[key], list)
                for component in components
                for key in ("ingredients", "steps")
            ):
                return "invalid_components"
        return None

    @staticmethod
    def _recipe_validation_error(recipe: dict) -> str | None:
        """Return the first cooking-critical structural validation failure."""

        title = recipe.get("title")
        if not isinstance(title, str) or not title.strip():
            return "missing_title"
        components = recipe.get("components")
        if not isinstance(components, list) or not components:
            return "missing_components"
        if not any(component.get("ingredients") for component in components):
            return "missing_ingredients"
        if not any(component.get("steps") for component in components):
            return "missing_steps"
        return None
    
    def _sanitize_text(self, text: str) -> str:
        """Clean text for the API while preserving caption line breaks."""
        text = (
            text.replace("\r\n", "\n")
            .replace("\r", "\n")
            .replace("\u0085", "\n")
            .replace("\u2028", "\n")
            .replace("\u2029", "\n")
        )
        # Remove emojis and high Unicode characters
        text = re.sub(
            r'[\U0001F600-\U0001F64F]|[\U0001F300-\U0001F5FF]|'
            r'[\U0001F680-\U0001F6FF]|[\U0001F1E0-\U0001F1FF]|'
            r'[\U0001F900-\U0001F9FF]|[\U0001FA70-\U0001FAFF]|'
            r'[\U00002600-\U000026FF]|[\U00002700-\U000027BF]',
            ' ', text
        )
        # Replace smart quotes
        text = text.replace("\u201c", '"').replace("\u201d", '"')
        text = text.replace("\u2018", "'").replace("\u2019", "'")
        # Replace ellipsis
        text = text.replace('…', '...')
        # Replace em/en dashes
        text = text.replace('—', '-').replace('–', '-')
        # Normalize horizontal whitespace without flattening multi-line ingredient lists
        text = re.sub(r'[^\S\n]+', ' ', text)
        text = re.sub(r' *\n *', '\n', text)
        text = re.sub(r'\n{3,}', '\n\n', text)
        return text.strip()

    @staticmethod
    def _sanitize_pasted_text(text: str) -> str:
        """Normalize pasted text without destroying recipe line structure."""
        text = text.replace("\r\n", "\n").replace("\r", "\n")
        text = text.replace("\u201c", '"').replace("\u201d", '"')
        text = text.replace("\u2018", "'").replace("\u2019", "'")
        text = text.replace('…', '...').replace('—', '-').replace('–', '-')
        # Per-line rstrip: the equivalent MULTILINE `[^\S\n]+$` is quadratic on long space runs.
        text = "\n".join(line.rstrip() for line in text.split("\n"))
        text = re.sub(r"\n{3,}", "\n\n", text)
        return text.strip()
    
    def _post_process_recipe(
        self,
        recipe: dict,
        source_url: str,
        location: str
    ) -> dict:
        """Post-process recipe data to ensure consistency."""
        recipe = normalize_recipe_estimates(drop_site_suggestions(recipe), clean_import_notes=True)
        # Ensure required fields
        recipe["sourceUrl"] = source_url
        recipe["costLocation"] = location
        
        # Ensure components exist
        if "components" not in recipe or not recipe["components"]:
            recipe["components"] = [{
                "name": recipe.get("title", "Main Dish"),
                "ingredients": recipe.get("ingredients", []),
                "steps": recipe.get("steps", []),
                "notes": None
            }]
        
        # Flatten ingredients and steps from components for legacy support
        all_ingredients = []
        all_steps = []
        for component in recipe.get("components", []):
            all_ingredients.extend(component.get("ingredients", []))
            if len(recipe.get("components", [])) > 1:
                for step in component.get("steps", []):
                    all_steps.append(f"{component.get('name', 'Step')}: {step}")
            else:
                all_steps.extend(component.get("steps", []))
        
        recipe["ingredients"] = all_ingredients
        recipe["steps"] = all_steps
        
        # Ensure media object
        if "media" not in recipe:
            recipe["media"] = {"thumbnail": None}
        
        # Ensure nutrition object
        if "nutrition" not in recipe:
            recipe["nutrition"] = {
                "perServing": {
                    "calories": None, "protein": None, "carbs": None,
                    "fat": None, "fiber": None, "sugar": None, "sodium": None
                },
                "total": {
                    "calories": None, "protein": None, "carbs": None,
                    "fat": None, "fiber": None, "sugar": None, "sodium": None
                }
            }
        
        # Sanitize nutrition values - convert floats to integers
        # (Pydantic schema expects int, but LLMs sometimes return floats like 187.5)
        nutrition = recipe.get("nutrition", {})
        for section in ["perServing", "total"]:
            if section in nutrition and isinstance(nutrition[section], dict):
                for key in ["calories"]:
                    value = nutrition[section].get(key)
                    if value is not None and isinstance(value, (int, float)):
                        nutrition[section][key] = int(round(value))
        recipe["nutrition"] = nutrition
        
        # Ensure times object
        if "times" not in recipe:
            recipe["times"] = {"prep": None, "cook": None, "total": None}
        
        # Ensure tags is a list
        if "tags" not in recipe or not isinstance(recipe["tags"], list):
            recipe["tags"] = []
        
        # Ensure equipment is a list
        if "equipment" not in recipe or not isinstance(recipe["equipment"], list):
            recipe["equipment"] = []

        normalize_extraction_confidence(recipe)
        
        return recipe


# Singleton instance
llm_service = LLMService()
