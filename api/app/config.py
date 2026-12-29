from dataclasses import dataclass
from functools import lru_cache
from math import isfinite
from typing import Literal
from urllib.parse import parse_qsl, urlencode, urlsplit, urlunsplit

from pydantic import AwareDatetime, Field, SecretStr, field_validator, model_validator
from pydantic_settings import BaseSettings, SettingsConfigDict

UNSUPPORTED_ASYNCPG_QUERY_PARAMS = frozenset({"sslmode", "channel_binding"})


def _database_target_is_local(database_url: str) -> bool:
    """Return true only when every PostgreSQL routing hint stays on this host."""
    parsed = urlsplit(database_url)
    local_hosts = {"localhost", "127.0.0.1", "::1"}
    query_parameters = parse_qsl(parsed.query, keep_blank_values=True)
    query_hosts = [value for key, value in query_parameters if key.lower() == "host"]
    query_host_addresses = [value for key, value in query_parameters if key.lower() == "hostaddr"]
    if any(key.lower() in {"service", "servicefile"} for key, _ in query_parameters):
        return False
    if any(host not in local_hosts and not host.startswith("/") for host in query_hosts):
        return False
    if any(address not in {"127.0.0.1", "::1"} for address in query_host_addresses):
        return False
    has_query_target = bool(query_hosts or query_host_addresses)
    return parsed.hostname in local_hosts or (parsed.hostname is None and has_query_target)


@dataclass(frozen=True)
class ClerkEnvironment:
    """Credentials and verification policy for one exact Clerk issuer."""

    name: str
    issuer: str
    secret_key: str | None
    jwks_url: str
    audience: str | list[str] | None
    authorized_parties: tuple[str, ...]
    require_authorized_party: bool = False

    @property
    def is_development(self) -> bool:
        return self.name in {"development", "legacy"}

    @property
    def is_production(self) -> bool:
        return self.name == "production"


class Settings(BaseSettings):
    """Application settings loaded from environment variables."""

    model_config = SettingsConfigDict(
        env_file=".env",
        env_file_encoding="utf-8",
        extra="ignore",
    )

    # Database
    database_url: str
    database_use_ssl: bool = True
    database_echo_sql: bool = False
    allow_remote_database_in_development: bool = False

    # OpenAI
    openai_api_key: str

    # AI capability registry. Model IDs are pinned so a provider alias cannot
    # silently change behavior. Luna handles routine work; Terra is reserved
    # for deterministic fallback after a failed/invalid result.
    recipe_extraction_model: str = "gpt-5.6-luna"
    recipe_extraction_fallback_model: str = "gpt-5.6-terra"
    ocr_model: str = "gpt-5.6-luna"
    ocr_fallback_model: str = "gpt-5.6-terra"
    recipe_cover_model: str = "gpt-5.6-luna"
    recipe_chat_model: str = "gpt-5.6-luna"
    cooking_chat_model: str = "gpt-5.6-luna"
    enrichment_model: str = "gpt-5.6-luna"
    transcription_model: str = "whisper-1"
    tts_model: str = "tts-1"
    openai_reasoning_effort: str = "none"
    ai_disabled_capabilities: str = ""
    allow_paid_ai_in_development: bool = False
    ai_canary_models: dict[str, str] = Field(default_factory=dict)
    ai_canary_percentages: dict[str, int] = Field(default_factory=dict)
    ai_model_pricing: dict[str, dict[str, float]] = Field(
        default_factory=lambda: {
            "whisper-1": {"audio_per_minute": 0.006},
            "gpt-transcribe": {"audio_per_minute": 0.0045},
            "gpt-5.6-luna": {
                "input_per_million": 0.20,
                "cached_input_per_million": 0.02,
                "output_per_million": 1.20,
            },
            "gpt-5.6-terra": {
                "input_per_million": 2.00,
                "cached_input_per_million": 0.20,
                "output_per_million": 12.00,
            },
            "gpt-6-luna": {
                "input_per_million": 0.10,
                "cached_input_per_million": 0.01,
                "output_per_million": 0.50,
            },
            "gpt-6.1-terra": {
                "input_per_million": 1.00,
                "cached_input_per_million": 0.05,
                "output_per_million": 5.00,
            },
            "gpt-6.2-sol": {
                "input_per_million": 2.00,
                "cached_input_per_million": 0.10,
                "output_per_million": 10.00,
            },
            "gpt-6-astra": {
                "input_per_million": 10.00,
                "cached_input_per_million": 1.00,
                "output_per_million": 50.00,
            },
            "claude-haiku-5-5": {
                "input_per_million": 0.10,
                "cached_input_per_million": 0.01,
                "output_per_million": 0.50,
            },
        }
    )

    # Clerk Auth
    clerk_secret_key: str | None = None
    clerk_frontend_api: str | None = None  # e.g., "prepared-mole-42.clerk.accounts.dev"
    clerk_jwt_issuer: str | None = None
    clerk_jwt_audience: str | None = None
    clerk_authorized_parties: str = ""

    # Explicit issuer-scoped settings used during the production transition.
    # Legacy CLERK_* settings above remain supported so the foundation can be
    # deployed before changing any production credentials.
    clerk_development_issuer: str | None = None
    clerk_development_secret_key: str | None = None
    clerk_development_jwks_url: str | None = None
    clerk_development_audience: str | None = None
    clerk_development_authorized_parties: str = ""
    clerk_development_require_authorized_party: bool = False
    clerk_production_issuer: str | None = None
    clerk_production_secret_key: str | None = None
    clerk_production_jwks_url: str | None = None
    clerk_production_audience: str | None = None
    clerk_production_authorized_parties: str = ""
    clerk_production_require_authorized_party: bool = False
    clerk_primary_environment: str = "development"
    # In production only these Clerk environments may grant the admin role.
    # Development and legacy instances are easier to mint metadata on, so they
    # are excluded unless an operator lists them explicitly.
    clerk_admin_environments: str = "production"

    # AWS S3 (for thumbnail storage)
    aws_access_key_id: str | None = None
    aws_secret_access_key: str | None = None
    aws_region: str = "us-east-1"
    s3_bucket_name: str | None = None
    recipe_media_base_url: str | None = None

    # Optional
    ig_oembed_token: str | None = None

    # Fixed public-canary monitor only; unset disables the protected endpoint.
    import_health_token: SecretStr | None = None

    # Instagram cookies (for yt-dlp authentication)
    # Can be either a file path or the raw cookie content
    instagram_cookies: str | None = None

    # YouTube proxy (required for cloud hosting)
    # YouTube blocks datacenter IPs, so a residential proxy is needed
    # Format: http://username:password@p.webshare.io:80
    youtube_proxy: str | None = None
    video_download_timeout_seconds: int = Field(default=120, ge=10, le=900)
    video_metadata_timeout_seconds: int = Field(default=30, ge=5, le=120)
    video_max_duration_seconds: int = Field(default=3_600, ge=30, le=14_400)
    audio_max_bytes: int = Field(
        default=25 * 1024 * 1024,
        ge=1_024,
        le=25 * 1024 * 1024,
    )
    video_frame_extraction_enabled: bool = False
    video_frame_max_duration_seconds: int = Field(default=600, ge=30, le=3_600)
    video_frame_max_bytes: int = Field(
        default=50 * 1024 * 1024,
        ge=1_024,
        le=100 * 1024 * 1024,
    )
    video_frame_max_count: int = Field(default=8, ge=6, le=12)
    recipe_cover_selection_enabled: bool = True
    recipe_cover_max_candidates: int = Field(default=8, ge=2, le=8)
    recipe_cover_frame_max_count: int = Field(default=12, ge=6, le=12)
    recipe_cover_rank_timeout_seconds: float = Field(default=25, ge=5, le=60)
    recipe_cover_job_timeout_seconds: float = Field(default=240, ge=30, le=300)
    image_input_classification_enabled: bool = False
    video_max_concurrency: int = Field(default=2, ge=1, le=4)
    video_queue_timeout_seconds: int = Field(default=5, ge=1, le=60)

    # Durable database-backed extraction worker
    job_worker_enabled: bool = True
    job_worker_poll_seconds: float = 5.0
    job_lease_seconds: int = 600
    job_max_attempts: int = 3
    job_expiry_hours: int = 24

    # Durable account/recipe external cleanup worker
    deletion_cleanup_worker_enabled: bool = True
    deletion_cleanup_poll_seconds: float = 10.0
    deletion_cleanup_lease_seconds: int = 300
    deletion_cleanup_max_attempts: int = 20

    # Sentry error monitoring
    sentry_dsn: str | None = None

    # Environment
    environment: str = "development"
    app_release_id: str = "local-development"
    migration_027_restore_point: str | None = None
    migration_028_restore_point: str | None = None
    migration_029_restore_point: str | None = None
    migration_030_restore_point: str | None = None
    migration_031_restore_point: str | None = None
    migration_032_restore_point: str | None = None
    migration_033_restore_point: str | None = None
    migration_034_restore_point: str | None = None
    migration_035_restore_point: str | None = None
    migration_036_restore_point: str | None = None
    migration_037_restore_point: str | None = None
    migration_038_restore_point: str | None = None
    migration_039_restore_point: str | None = None
    migration_040_restore_point: str | None = None
    migration_041_restore_point: str | None = None
    migration_042_restore_point: str | None = None
    migration_043_restore_point: str | None = None
    migration_044_restore_point: str | None = None
    # Normal use records provider usage without the old shared beta allocation.
    workouts_ai_budget_enforced: bool = False
    workouts_ai_budget_24h_microusd: int = Field(
        default=0, ge=0, le=5_000_000
    )
    workouts_ai_max_attempt_microusd: int = Field(
        default=5_000_000, ge=1, le=5_000_000
    )
    workouts_spend_coverage_start: AwareDatetime | None = None
    workouts_spend_check_token: SecretStr | None = None
    workouts_spend_resend_key: SecretStr | None = None
    workouts_spend_marker_enabled: bool = False
    workouts_spend_sentry_token: SecretStr | None = None
    workouts_spend_sentry_org: str = ""
    workouts_spend_sentry_project: str = ""
    workouts_spend_email_from: str = ""
    workouts_spend_email_to: str = ""
    workouts_ai_budget_database_url: SecretStr | None = None
    workouts_share_encryption_key: str | None = None
    workouts_development_ai_api_key: SecretStr | None = None
    cors_origins: str = ""
    enable_sentry_debug: bool = False

    # API Settings
    api_title: str = "Håfa API"
    api_version: str = "1.0.0"

    # Workouts is an independently controlled product. All capabilities stay
    # dormant on existing Recipes deployments until their rollout is verified.
    workouts_api_enabled: bool = False
    workouts_public_access_enabled: bool = False
    workouts_imports_enabled: bool = False
    workouts_ai_enabled: bool = False
    workouts_health_sync_enabled: bool = False
    workouts_tester_user_ids: str = ""
    workout_extraction_model: str = "gpt-5.6-luna"
    workout_extraction_fallback_model: str = "gpt-5.6-terra"
    workout_coach_model: str = "gpt-5.6-luna"

    # Baby is independently activated after its additive schema is verified.
    baby_api_enabled: bool = False
    baby_family_enabled: bool = False
    baby_invites_enabled: bool = False
    # Enable new shared-photo holds only once all cleanup workers respect them.
    baby_shared_photo_holds_enabled: bool = False
    # Refuse a new family child without proof of the roster a parent reviewed (#1203). Turned on only after updated
    # builds are installed and every process that doesn't enforce it has drained; see app/domains/baby/roster.py.
    baby_child_roster_review_enforced: bool = False
    # Opens the updated phones' reviewed family-child add (#1204). Phones offer it only while this and enforcement are
    # both on, so either can stay off independently; it changes nothing on the server's checks.
    baby_child_roster_review_ui_enabled: bool = False
    # Rehearsal gate: comma-separated application user ids. While set, only these accounts can make or take an invite.
    baby_family_test_users: str = ""
    baby_worker_enabled: bool = False
    baby_ai_enabled: bool = False
    baby_ai_model: str = ""
    baby_dictation_enabled: bool = False
    baby_dictation_model: str = "gpt-transcribe"
    baby_ask_v2_enabled: bool = False
    # Off: with more than one child, Ask reads no child's records. It never widens what Ask may read.
    baby_ask_child_reads_enabled: bool = True
    # Required for public/paid use; private family use has the recorded agent review.
    baby_ask_clinician_approval: str = ""
    # Agent-reviewed by Leon's decision, 2026-11-07. Public/paid releases retain both gates.
    baby_health_release_audience: Literal["private_family", "public", "paid", "disabled"] = "public"
    baby_health_reviewed_version: str = ""
    # Stable application user IDs, never Clerk subjects. Empty denies private-family AI.
    baby_health_private_users: str = ""
    baby_who_chart_permission: str = ""
    # On: one capable model answers with every read, and no check rewrites it (ask_direct). Off: the checked path.
    baby_ask_direct_enabled: bool = True
    baby_ask_direct_model: str = "gpt-6.2-sol"
    baby_ask_direct_reasoning_effort: str = "low"
    # On: Ask can prepare entries for a parent to check and save (ask_changes). Only with ask_direct.
    baby_ask_changes_enabled: bool = False
    baby_ask_model: str = "gpt-6-luna"
    baby_ask_reasoning_effort: str = "low"
    baby_ask_research_model: str = ""
    baby_ask_research_reasoning_effort: str = "low"
    # The small check before and after each answer. Without a verdict there's no answer.
    baby_ask_safety_model: str = "gpt-6-luna"
    baby_ask_safety_reasoning_effort: str = "low"
    baby_local_storage_dir: str | None = None
    baby_development_ai_api_key: SecretStr | None = None
    # Accept the record kinds that migration 055 allows. Set only after it is applied.
    baby_new_kinds_enabled: bool = False
    # Push registration, settings and delivery. Off means no routes, no worker and no new queries.
    baby_push_enabled: bool = False
    expo_access_token: SecretStr | None = None
    # Sends feed changes to other phones' Live Activities (APNs). Set after migration 080, with the key below.
    baby_live_activity_push_enabled: bool = False
    apns_key_id: str = ""
    apns_team_id: str = ""
    # The .p8 file's text, or that text in base64.
    apns_private_key: SecretStr | None = None
    apns_topic: str = "com.shimizutechnology.hafababy.push-type.liveactivity"
    # Labor & delivery private writes (#1114). Stays off by default until storage,
    # HMAC key, and rollout checks are verified.
    # Set across all instances before rollout. Keep on even when pausing writes.
    baby_labor_private_creates_required: bool = False
    baby_labor_writes_enabled: bool = False
    # Dedicated 32-byte urlsafe base64 HMAC key for labor replay receipt fingerprints.
    # Validated fail-closed at use time so startup and unrelated features stay unaffected.
    baby_labor_receipt_hmac_key: SecretStr | None = None
    # Caregivers' record revisions skip parents' hidden-photo-only changes (#1240). 0 is off. Set after migration 077,
    # on every instance; to turn it back on after turning it off, use a new, higher number.
    baby_viewer_revision_epoch: int = 0
    # Videos of any length, sent straight to S3 in parts. Set after migration 078 and the bucket's multipart permissions
    # and cleanup rule (docs/hafa-baby/ROADMAP.md, "Video clips").
    baby_video_uploads_enabled: bool = False
    # What one family's videos may take up, apart from photos and papers. A personal space has its own.
    baby_video_allowance_gb: int = Field(default=100, ge=0)

    @field_validator("baby_health_release_audience", mode="before")
    @classmethod
    def normalize_baby_health_audience(cls, value):
        """Accept the mobile spelling; unknown values disable Baby AI, never the shared API."""
        audience = value.strip().lower().replace("-", "_") if isinstance(value, str) else ""
        return audience if audience in {"private_family", "public", "paid"} else "disabled"

    @field_validator("workouts_spend_coverage_start", mode="before")
    @classmethod
    def normalize_empty_coverage_start(cls, value):
        """A blank setting means coverage hasn't started; it must never stop the shared API."""
        return None if isinstance(value, str) and not value.strip() else value

    @field_validator("workouts_ai_budget_database_url", mode="before")
    @classmethod
    def normalize_empty_budget_authority(cls, value):
        raw = value.get_secret_value() if isinstance(value, SecretStr) else value
        if isinstance(raw, str) and not raw.strip():
            return None
        return value

    @model_validator(mode="after")
    def validate_workouts_rollout(self) -> "Settings":
        # The master switch must be safe to turn off by itself during recovery.
        # Stale child switches cannot prevent the existing Recipes API booting.
        if not self.workouts_api_enabled:
            self.workouts_public_access_enabled = False
            self.workouts_imports_enabled = False
            self.workouts_ai_enabled = False
            self.workouts_health_sync_enabled = False
        return self

    @property
    def workouts_testers(self) -> frozenset[str]:
        return frozenset(
            item.strip() for item in self.workouts_tester_user_ids.split(",") if item.strip()
        )

    @model_validator(mode="after")
    def validate_ai_registry(self) -> "Settings":
        """Reject missing, retired, or unsafe active model configuration."""
        if self.environment not in {"development", "test", "production"}:
            raise ValueError("ENVIRONMENT must be development, test, or production")
        configured_models = {
            "recipe_extraction": self.recipe_extraction_model,
            "recipe_extraction_fallback": self.recipe_extraction_fallback_model,
            "ocr": self.ocr_model,
            "ocr_fallback": self.ocr_fallback_model,
            "cover_selection": self.recipe_cover_model,
            "recipe_chat": self.recipe_chat_model,
            "cooking_chat": self.cooking_chat_model,
            "enrichment": self.enrichment_model,
            "transcription": self.transcription_model,
            "tts": self.tts_model,
        }
        for capability, model_id in configured_models.items():
            normalized = model_id.strip().lower()
            if not normalized:
                raise ValueError(f"{capability} model ID is required")
            if "gemini-2." in normalized or normalized.startswith("gpt-4o"):
                raise ValueError(f"{capability} uses a retired or deprecated model")

        if self.openai_reasoning_effort not in {"none", "low", "medium", "high", "xhigh"}:
            raise ValueError("OPENAI_REASONING_EFFORT must be none, low, medium, high, or xhigh")
        for effort in (self.baby_ask_reasoning_effort, self.baby_ask_research_reasoning_effort, self.baby_ask_safety_reasoning_effort):
            if effort not in {"none", "low", "medium", "high", "xhigh", "max"}:
                raise ValueError("Baby Ask reasoning effort must be none, low, medium, high, xhigh, or max")
        supported_canary_capabilities = {
            "recipe_extraction",
            "recipe_cost_estimate",
            "ocr",
            "cover_selection",
            "recipe_chat",
            "cooking_chat",
            "enrichment",
            "transcription",
            "tts",
        }
        unknown_canary_capabilities = (
            set(self.ai_canary_models) | set(self.ai_canary_percentages)
        ) - supported_canary_capabilities
        if unknown_canary_capabilities:
            raise ValueError(
                "Unknown AI canary capabilities: " + ", ".join(sorted(unknown_canary_capabilities))
            )
        for capability, percentage in self.ai_canary_percentages.items():
            if percentage < 0 or percentage > 100:
                raise ValueError(f"AI canary percentage for {capability} must be between 0 and 100")
            if percentage and not self.ai_canary_models.get(capability, "").strip():
                raise ValueError(
                    f"AI canary model for {capability} is required when rollout is enabled"
                )
        for capability, model_id in self.ai_canary_models.items():
            normalized = model_id.strip().lower()
            if not normalized:
                raise ValueError(f"AI canary model for {capability} cannot be empty")
            if "gemini-2." in normalized or normalized.startswith("gpt-4o"):
                raise ValueError(f"AI canary for {capability} uses a retired or deprecated model")
        for model_id, prices in self.ai_model_pricing.items():
            if not model_id.strip():
                raise ValueError("AI pricing model IDs cannot be empty")
            required_prices = {"input_per_million", "output_per_million"}
            if prices.keys() != {"audio_per_minute"} and not required_prices.issubset(prices):
                raise ValueError(f"AI pricing for {model_id} is missing required token rates")
            if any(not isfinite(price) for price in prices.values()):
                raise ValueError(f"AI pricing for {model_id} must be finite")
            if any(price < 0 for price in prices.values()):
                raise ValueError(f"AI pricing for {model_id} cannot contain negative rates")
        if self.job_worker_poll_seconds <= 0:
            raise ValueError("JOB_WORKER_POLL_SECONDS must be positive")
        if self.job_lease_seconds < 60:
            raise ValueError("JOB_LEASE_SECONDS must be at least 60")
        if self.job_max_attempts < 1:
            raise ValueError("JOB_MAX_ATTEMPTS must be at least 1")
        if self.job_expiry_hours < 1:
            raise ValueError("JOB_EXPIRY_HOURS must be at least 1")
        if self.deletion_cleanup_poll_seconds <= 0:
            raise ValueError("DELETION_CLEANUP_POLL_SECONDS must be positive")
        if self.deletion_cleanup_lease_seconds < 60:
            raise ValueError("DELETION_CLEANUP_LEASE_SECONDS must be at least 60")
        if self.deletion_cleanup_max_attempts < 1:
            raise ValueError("DELETION_CLEANUP_MAX_ATTEMPTS must be at least 1")
        if self.recipe_media_base_url:
            media_url_error = (
                "RECIPE_MEDIA_BASE_URL must be an HTTPS origin without credentials, "
                "query parameters, or a fragment"
            )
            try:
                media_url = urlsplit(self.recipe_media_base_url)
                media_url.port
            except ValueError as exc:
                raise ValueError(media_url_error) from exc
            if (
                media_url.scheme != "https"
                or not media_url.hostname
                or media_url.username
                or media_url.password
                or media_url.query
                or media_url.fragment
            ):
                raise ValueError(media_url_error)
        database_is_local = _database_target_is_local(self.database_url)
        if (
            self.environment == "development"
            and not database_is_local
            and not self.allow_remote_database_in_development
        ):
            raise ValueError(
                "Development must use local PostgreSQL unless "
                "ALLOW_REMOTE_DATABASE_IN_DEVELOPMENT=true is explicitly set"
            )
        if not self.database_use_ssl:
            if self.environment not in {"development", "test"} or not database_is_local:
                raise ValueError(
                    "DATABASE_USE_SSL can only be disabled for a local development database "
                    "(or local test database)"
                )
        return self

    @property
    def disabled_ai_capability_set(self) -> set[str]:
        """Capabilities disabled through the emergency runtime kill switch."""
        return {
            capability.strip().lower()
            for capability in self.ai_disabled_capabilities.split(",")
            if capability.strip()
        }

    def is_ai_capability_enabled(self, capability: str) -> bool:
        """Return whether a capability is allowed to call a paid provider."""
        if self.environment == "development" and not self.allow_paid_ai_in_development:
            return False
        disabled = self.disabled_ai_capability_set
        return "all" not in disabled and capability.lower() not in disabled

    @property
    def s3_enabled(self) -> bool:
        """Check if S3 is configured."""
        return all([self.aws_access_key_id, self.aws_secret_access_key, self.s3_bucket_name])

    @property
    def clerk_issuer(self) -> str:
        """Expected Clerk JWT issuer."""
        if self.clerk_jwt_issuer:
            return self.clerk_jwt_issuer.rstrip("/")
        frontend_api = (self.clerk_frontend_api or "").rstrip("/")
        if not frontend_api:
            return ""
        if frontend_api.startswith("http://") or frontend_api.startswith("https://"):
            return frontend_api
        return f"https://{frontend_api}"

    @property
    def jwks_url(self) -> str:
        """Clerk JWKS endpoint."""
        return f"{self.clerk_issuer}/.well-known/jwks.json"

    @staticmethod
    def _parse_csv(value: str) -> tuple[str, ...]:
        return tuple(item.strip() for item in value.split(",") if item.strip())

    @staticmethod
    def _parse_audience(value: str | None) -> str | list[str] | None:
        values = [item.strip() for item in (value or "").split(",") if item.strip()]
        if not values:
            return None
        return values[0] if len(values) == 1 else values

    @property
    def clerk_environments(self) -> tuple[ClerkEnvironment, ...]:
        """Return configured Clerk instances, deduplicated by exact issuer."""
        environments: list[ClerkEnvironment] = []

        explicit = (
            (
                "development",
                self.clerk_development_issuer,
                self.clerk_development_secret_key,
                self.clerk_development_jwks_url,
                self.clerk_development_audience,
                self.clerk_development_authorized_parties,
                self.clerk_development_require_authorized_party,
            ),
            (
                "production",
                self.clerk_production_issuer,
                self.clerk_production_secret_key,
                self.clerk_production_jwks_url,
                self.clerk_production_audience,
                self.clerk_production_authorized_parties,
                self.clerk_production_require_authorized_party,
            ),
        )
        for name, issuer, secret, jwks, audience, parties, require_party in explicit:
            normalized = (issuer or "").strip().rstrip("/")
            if normalized:
                environments.append(
                    ClerkEnvironment(
                        name=name,
                        issuer=normalized,
                        secret_key=secret,
                        jwks_url=(jwks or f"{normalized}/.well-known/jwks.json").strip(),
                        audience=self._parse_audience(audience),
                        authorized_parties=self._parse_csv(parties),
                        require_authorized_party=require_party,
                    )
                )

        legacy_issuer = self.clerk_issuer.strip().rstrip("/")
        if legacy_issuer and all(item.issuer != legacy_issuer for item in environments):
            environments.append(
                ClerkEnvironment(
                    name="legacy",
                    issuer=legacy_issuer,
                    secret_key=self.clerk_secret_key,
                    jwks_url=self.jwks_url,
                    audience=self._parse_audience(self.clerk_jwt_audience),
                    authorized_parties=self._parse_csv(self.clerk_authorized_parties),
                    require_authorized_party=False,
                )
            )

        return tuple(environments)

    def clerk_admin_allowed_for(self, environment_name: str | None) -> bool:
        """Return whether an admin role claim from this Clerk environment counts."""
        if self.environment.strip().lower() != "production":
            return True
        allowed = {name.lower() for name in self._parse_csv(self.clerk_admin_environments)}
        return (environment_name or "").strip().lower() in allowed

    def clerk_environment_for_issuer(self, issuer: str | None) -> ClerkEnvironment | None:
        normalized = (issuer or "").strip().rstrip("/")
        return next((item for item in self.clerk_environments if item.issuer == normalized), None)

    @property
    def primary_clerk_environment(self) -> ClerkEnvironment | None:
        preferred = self.clerk_primary_environment.strip().lower()
        environments = self.clerk_environments
        return (
            next((item for item in environments if item.name == preferred), None)
            or next((item for item in environments if item.is_development), None)
            or next(iter(environments), None)
        )

    @property
    def allowed_cors_origins(self) -> list[str]:
        """Allowed browser origins for CORS."""
        if self.cors_origins:
            return [origin.strip() for origin in self.cors_origins.split(",") if origin.strip()]

        if self.environment.lower() == "development":
            return ["*"]

        return [
            "https://hafa-recipes.com",
            "https://www.hafa-recipes.com",
        ]

    @property
    def async_database_url(self) -> str:
        """Convert database URL to async format for SQLAlchemy."""
        url = self.database_url
        # Convert to asyncpg driver
        if url.startswith("postgres://"):
            url = url.replace("postgres://", "postgresql+asyncpg://", 1)
        elif url.startswith("postgresql://"):
            url = url.replace("postgresql://", "postgresql+asyncpg://", 1)
        # Remove libpq/psycopg SSL parameters that asyncpg does not accept as
        # keyword arguments. SSL is configured explicitly in app.db.database.
        parts = urlsplit(url)
        query_params = [
            (key, value)
            for key, value in parse_qsl(parts.query, keep_blank_values=True)
            if key.lower() not in UNSUPPORTED_ASYNCPG_QUERY_PARAMS
        ]
        return urlunsplit(parts._replace(query=urlencode(query_params)))


@lru_cache
def get_settings() -> Settings:
    """Get cached settings instance."""
    return Settings()
