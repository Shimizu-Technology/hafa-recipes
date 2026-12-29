"""Who may use Ask V2: the flag, AI permission, and today's disclosure acknowledged."""

from app.config import get_settings

# What the current consent copy discloses: OpenAI, its web search, family sharing. A new
# provider or a new kind of sharing raises this, and nobody moves until they acknowledge it.
ASK_CONSENT_VERSION = 1
# Explicit operator acknowledgement of this exact agent-reviewed family wording; not clinician approval.
HEALTH_REVIEW_VERSION = "baby-health-2026-11-07-m1-m8"


def health_release_allowed(actor=None):
    """The public/paid wording gate covers old Ask as well as V2; the urgent floor is separate."""
    settings = get_settings()
    audience = getattr(settings, "baby_health_release_audience", "public")
    if getattr(settings, "baby_health_reviewed_version", "") != HEALTH_REVIEW_VERSION:
        return False
    if audience == "private_family":
        authorized = {item.strip() for item in (getattr(settings, "baby_health_private_users", "") or "").split(",") if item.strip()}
        return actor is not None and actor in authorized
    return audience in {"public", "paid"} and all(
        (getattr(settings, field, "") or "").strip()
        for field in ("baby_ask_clinician_approval", "baby_who_chart_permission")
    )


def ask_v2_flag_on():
    return bool(getattr(get_settings(), "baby_ask_v2_enabled", False))


def ask_v2_on(actor=None):
    """Leon authorized agent review for private family use on 2026-11-07; never clinical approval.

    Public/paid use still needs clinician review and WHO chart permission. V2-off is
    not AI-off: the old organizer remains behind AI consent and input/output checks.
    """
    return ask_v2_flag_on() and health_release_allowed(actor)


def ask_direct_on(actor=None):
    """The unchecked answer path is for the private family only: public or paid use needs its own clinical review."""
    settings = get_settings()
    return (bool(getattr(settings, "baby_ask_direct_enabled", False)) and ask_v2_on(actor)
            and getattr(settings, "baby_health_release_audience", "public") == "private_family")


def ask_changes_on(actor=None):
    """Whether Ask may prepare entries. It never saves one: the phone does, when the parent taps Save."""
    return bool(getattr(get_settings(), "baby_ask_changes_enabled", False)) and ask_direct_on(actor)


def ask_v2_consented(profile):
    return bool(profile.get("ai_consent")) and profile.get("ai_consent_version") == ASK_CONSENT_VERSION


def search_age_choice(member):
    """Her yes or no to her baby's rough age in a web search, or None. It lasts only until AI is next turned off or on.

    Checked against ``consent_epoch`` instead of only being cleared, so it also ends if AI was turned off while an older
    release, which doesn't know this choice, was running.
    """
    choice = member.profile.get("ask_search_age")
    return choice if isinstance(choice, bool) and member.profile.get("ask_search_age_epoch") == member.consent_epoch else None


def ask_v2_allowed(profile, actor=None):
    return ask_v2_on(actor) and ask_v2_consented(profile)
