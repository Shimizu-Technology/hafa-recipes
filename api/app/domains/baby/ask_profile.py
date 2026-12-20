"""The saved profile answers Ask's model may read about a child, on the old path and the new one alike."""

from datetime import datetime, time

from pydantic import ValidationError

from app.domains.baby.schemas import ChildDetails

GRAMS_PER_OUNCE = 28.349523125
CM_PER_INCH = 2.54
# Everything Ask sends from `details`, named one by one so a new field is never sent by default. Each is one a caregiver's
# copy of the baby shows too. Left out on purpose: `hospital`, which is the parents' alone; `doctor`, since no request to
# a model carries a care contact (test_baby_contacts.py); and who's expecting, her labor rule and the tracker switches.
ASK_DETAILS = (
    "sex", "birth_time", "weight_at_birth_g", "length_at_birth_cm", "weeks_at_birth", "feeding", "bottle",
)
PROFILE_RULE = (
    "A child's profile holds answers a parent saved: born is the local date and time of birth, so state it as written and "
    "never convert it, and write birth_weight as written, like 7 lb 8 oz. If an answer isn't there, say it isn't saved in "
    "the child's profile. State these as saved, without judging them. "
)
FEEDING_WORDS = {"nursing": "nursing", "bottle": "bottle", "both": "nursing and bottle"}


def saved_answer(details, key):
    """One answer, only if it still passes the profile's own checks, which also bound how long it can be."""
    try:
        return getattr(ChildDetails.model_validate({key: details.get(key)}), key)
    except ValidationError:
        return None


def weight_words(grams):
    ounces = round(grams / GRAMS_PER_OUNCE)  # Whole ounces carried into pounds, as the app shows them.
    return f"{grams} g ({ounces // 16} lb {ounces % 16} oz)"


def profile_details(child):
    """``{"profile": {...}}`` in plain words, or nothing at all when nothing is saved."""
    stored = child.details if isinstance(child.details, dict) else {}
    saved = {key: value for key in ASK_DETAILS if (value := saved_answer(stored, key)) is not None}
    shown = {}
    if "sex" in saved:
        shown["sex"] = saved["sex"]
    if child.birth_date is not None:
        if "birth_time" in saved:
            # The clock where the baby was born, so no time zone is applied.
            born = datetime.combine(child.birth_date, time.fromisoformat(saved["birth_time"]))
            shown["born"] = born.strftime("%b %-d, %Y at %-I:%M %p")
        if "weight_at_birth_g" in saved:
            shown["birth_weight"] = weight_words(saved["weight_at_birth_g"])
        if "length_at_birth_cm" in saved:
            length = saved["length_at_birth_cm"]
            shown["birth_length"] = f"{length:g} cm ({round(length / CM_PER_INCH, 1):g} in)"
        if "weeks_at_birth" in saved:
            shown["weeks_at_birth"] = saved["weeks_at_birth"]
    if "feeding" in saved:
        shown["feeding"] = FEEDING_WORDS[saved["feeding"]]
    if "bottle" in saved:
        shown["usual_formula_bottle"] = f"{saved['bottle'].amount:g} {'mL' if saved['bottle'].unit == 'ml' else 'oz'}"
    return {"profile": shown} if shown else {}
