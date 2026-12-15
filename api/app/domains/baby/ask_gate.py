"""Who may use Ask V2: the flag, AI permission, and today's disclosure acknowledged."""

from app.config import get_settings

# What the current consent copy discloses: OpenAI, its web search, family sharing. A new
# provider or a new kind of sharing raises this, and nobody moves until they acknowledge it.
ASK_CONSENT_VERSION = 1
# The disclosure for reviewed record changes (#1214): what Ask may change, who sees it, Confirm, Undo and turning it off.
# Its own number, never ASK_CONSENT_VERSION, so a phone that only knows the answers disclosure can't accept this one.
ASK_ACTIONS_CONSENT_VERSION = 1
ASK_ACTIONS_REVIEW_VERSION = "baby-ask-actions-2026-12-16-a1"
# Sent only by a build that shows the action disclosure. X-Baby-Client 3 alone (builds 32 and 88) never qualifies.
ASK_ACTIONS_HEADER = "X-Baby-Ask-Actions"
ASK_ACTIONS_CAPABILITY = "1"
# Where the grant lives in the stored profile. Profile ignores it, so no profile reply, export or sync carries it, and
# nothing an app sends back can set it.
ASK_ACTIONS_KEY = "ask_actions_consent"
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


def ask_v2_consented(profile):
    return bool(profile.get("ai_consent")) and profile.get("ai_consent_version") == ASK_CONSENT_VERSION


def ask_v2_allowed(profile, actor=None):
    return ask_v2_on(actor) and ask_v2_consented(profile)


def ask_actions_on(actor=None):
    """Leon's separate action decision: its own flag, reviewed marker and people, on top of everything answers need."""
    settings = get_settings()
    people = {item.strip() for item in (getattr(settings, "baby_ask_actions_users", "") or "").split(",") if item.strip()}
    return (bool(getattr(settings, "baby_ask_actions_enabled", False))
            and getattr(settings, "baby_ask_actions_reviewed_version", "") == ASK_ACTIONS_REVIEW_VERSION
            and actor is not None and actor in people and ask_v2_on(actor))


def ask_actions_capable(request):
    return request.headers.getlist(ASK_ACTIONS_HEADER) == [ASK_ACTIONS_CAPABILITY]


def ask_actions_granted(member):
    """This person accepted the current action disclosure since AI was last turned on, in this generation.

    Turning AI off or on raises consent_epoch in every release, so a grant never survives it, even through a rollback.
    """
    profile = member.profile or {}
    grant = profile.get(ASK_ACTIONS_KEY)
    return (ask_v2_consented(profile) and isinstance(grant, dict)
            and grant.get("version") == ASK_ACTIONS_CONSENT_VERSION
            and grant.get("consent_epoch") == member.consent_epoch
            and grant.get("generation") == member.generation)


def ask_actions_state(member, actor, request):
    """What a capable phone reads in bootstrap. None, so the key is left out, for every other phone or while off."""
    if not (ask_actions_capable(request) and ask_actions_on(actor)):
        return None
    return {"consent_version": ASK_ACTIONS_CONSENT_VERSION, "granted": ask_actions_granted(member)}


def ask_actions_allowed(member, actor, request):
    """Checked again at every action write, in its transaction, retries included. A model reply never authorizes one."""
    from app.domains.baby.provider import BabyProvider

    return ask_actions_capable(request) and ask_actions_on(actor) and BabyProvider().enabled and ask_actions_granted(member)
