"""Run the complete active migration chain in a stable, versioned order."""

from __future__ import annotations

import asyncio
from importlib import import_module

from app.config import get_settings

ACTIVE_MIGRATIONS = (
    "migrations.016_add_stable_clerk_identities",
    "migrations.017_add_clerk_migration_grants",
    "migrations.018_add_durable_extraction_jobs",
    "migrations.019_add_durable_deletion_cleanup",
    "migrations.020_add_database_invariants",
    "migrations.021_add_ai_invocation_provenance",
    "migrations.022_add_admin_moderation",
    "migrations.023_add_grocery_sync_contract",
    "migrations.024_add_grocery_widget_credentials",
    "migrations.025_add_publishing_disclosure_version",
    "migrations.026_add_recipe_review_state",
    "migrations.027_add_recipe_correction_events",
    "migrations.028_add_thumbnail_backfill_audit",
    "migrations.029_allow_advisory_recipe_publishing",
    "migrations.030_add_capture_save_idempotency",
    "migrations.031_add_household_pantry",
    "migrations.032_add_share_import_credentials",
    "migrations.033_add_nutrition_backfill_audit",
    "migrations.053_add_planned_servings",
    "migrations.054_add_recipe_source_pages",
    "migrations.062_add_recipe_share_links",
    "migrations.064_add_grocery_measure",
    "migrations.065_add_workouts_spend",
    "migrations.067_add_workouts_spend_delivery",
    "migrations.071_add_default_recipe_visibility",
)
LATEST_MIGRATION = 71
OPTIONAL_MIGRATIONS = (
    "migrations.034_add_workouts_domain",
    "migrations.035_add_workouts_automation",
    "migrations.036_add_workouts_health",
    "migrations.037_add_workouts_connections_sharing",
    "migrations.038_add_workouts_library_organization",
    "migrations.039_add_workouts_measurements",
    "migrations.040_add_workouts_ai_admission",
    "migrations.041_add_workouts_recipe_grant_epochs",
    "migrations.042_add_workouts_import_usage",
    "migrations.043_add_workouts_export_snapshots",
    "migrations.044_add_workouts_activity_log",
    "migrations.045_add_workouts_discover",
    "migrations.046_add_workouts_share_credentials",
    "migrations.047_add_workouts_source_media",
    "migrations.048_add_workouts_cover_upload",
    "migrations.049_add_workouts_coach_attachments",
    "migrations.063_add_workouts_part_results",
    "migrations.066_add_workouts_attempt_receipts",
)
BABY_MIGRATIONS = (
    "migrations.050_add_baby_domain",
    "migrations.051_add_baby_share",
    "migrations.052_allow_baby_media_cleanup",
    "migrations.055_expand_baby_record_kinds",
    "migrations.056_add_baby_spaces",
    "migrations.057_add_baby_push",
    "migrations.058_contract_baby_spaces",
    "migrations.059_add_baby_child_details",
    "migrations.060_add_baby_reminder_indexes",
    "migrations.061_add_baby_device_routines",
    "migrations.068_add_baby_care_credentials",
    "migrations.069_add_baby_family_contacts",
    "migrations.072_add_baby_recently_deleted",
    "migrations.073_add_baby_today_photos",
    "migrations.074_add_baby_labor_storage",
    "migrations.075_add_baby_labor_build85_mappings",
    "migrations.076_minimize_baby_labor_build85_markers",
    "migrations.077_add_baby_viewer_revisions",
    "migrations.078_add_baby_video_uploads",
    "migrations.079_add_baby_spit_up_kind",
    "migrations.080_add_baby_live_activity_tokens",
)


async def run_migrations() -> None:
    """Run every active idempotent migration and stop at the first failure."""
    for module_name in ACTIVE_MIGRATIONS:
        migration = import_module(module_name)
        await migration.run_migration()

    if get_settings().workouts_api_enabled:
        for module_name in OPTIONAL_MIGRATIONS:
            migration = import_module(module_name)
            await migration.run_migration()

    if getattr(get_settings(), "baby_api_enabled", False):
        for module_name in BABY_MIGRATIONS:
            migration = import_module(module_name)
            await migration.run_migration()

    print(f"Active migration chain complete through version {LATEST_MIGRATION}")


if __name__ == "__main__":
    asyncio.run(run_migrations())
