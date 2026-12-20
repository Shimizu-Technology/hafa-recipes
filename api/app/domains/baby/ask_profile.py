"""The saved profile answers Ask's model may read about a child, on the old path and the new one alike."""

import re
import unicodedata
from datetime import time

from pydantic import ValidationError

from app.domains.baby.schemas import ChildDetails, plain_phone

CM_PER_INCH = 2.54
# Everything Ask sends from `details`, named one by one so a new field is never sent by default. Each is one a caregiver's
# copy of the baby shows too. The doctor is a name only (`doctor_name`): no request to a model carries a care contact's
# number (test_baby_contacts.py). Left out on purpose: `hospital`, which is the parents' alone; and who's expecting, her
# labor rule and the tracker switches.
ASK_DETAILS = (
    "sex", "birth_time", "weight_at_birth_g", "length_at_birth_cm", "weeks_at_birth", "feeding", "bottle",
)
# Where a saved answer is, for the two whose numbers the dose floor (ask_safety.py) reads as a liquid amount: "7 lb 8 oz",
# or "It's 60 mL." The model never gets those numbers, so the floor needs no exception for them.
BIRTH_WEIGHT_PLACE = "saved on the baby's page, in Growth under At birth"
BOTTLE_PLACE = "saved on the baby's page, under Usual formula bottle"
PROFILE_RULE = (
    "A child's profile holds answers a parent saved: born is the local date and time of birth, so state it as written and "
    "never convert it. birth_weight and usual_formula_bottle only say where the answer is: if asked for either, say it's on "
    "the baby's page, under At birth or Usual formula bottle, and never state a birth weight or usual bottle size as a "
    "number. doctor_name is the baby's doctor, not the parent's own; phone numbers are never here, so for one say it's saved "
    "in the app. If an answer isn't there, say it isn't saved in the child's profile. State these as saved, without judging them. "
)
MONTHS = ("Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec")
FEEDING_WORDS = {"nursing": "nursing", "bottle": "bottle", "both": "nursing and bottle"}


def saved_answer(details, key):
    """One answer, only if it still passes the profile's own checks, which also bound how long it can be."""
    try:
        return getattr(ChildDetails.model_validate({key: details.get(key)}), key)
    except ValidationError:
        return None


def doctor_name(details):
    """The baby's doctor's name. One box can hold anything, so any number typed or pasted beside the name is taken out."""
    doctor = saved_answer(details, "doctor")
    # Every kind of numeral counts, such as a circled one, which neither NFKC nor \d knows.
    plain = "".join("0" if unicodedata.category(letter).startswith("N") else letter
                    for letter in plain_phone(doctor.name or "")) if doctor else ""
    name = " ".join(re.sub(r"[(+]*0[0\s().+/-]*", " ", plain).split())
    return name.strip(" ,;:-") or None


def born_words(day, clock):
    """ "Dec 13, 2026 at 11:58 AM", the same on every platform and in every locale."""
    return (f"{MONTHS[day.month - 1]} {day.day}, {day.year} at "
            f"{clock.hour % 12 or 12}:{clock.minute:02d} {'AM' if clock.hour < 12 else 'PM'}")


def birth_clock(value):
    """A saved ``HH:MM`` in ASCII digits as a time; anything else (the schema's ``\\d`` takes any digit) is left out."""
    if not isinstance(value, str) or not value.isascii():
        return None
    try:
        return time.fromisoformat(value)
    except ValueError:
        return None


def profile_details(child):
    """``{"profile": {...}}`` in plain words, or nothing at all when nothing is saved."""
    stored = child.details if isinstance(child.details, dict) else {}
    saved = {key: value for key in ASK_DETAILS if (value := saved_answer(stored, key)) is not None}
    shown = {}
    if "sex" in saved:
        shown["sex"] = saved["sex"]
    if child.birth_date is not None:
        clock = birth_clock(saved.get("birth_time"))
        if clock is not None:
            # The clock where the baby was born, so no time zone is applied.
            shown["born"] = born_words(child.birth_date, clock)
        if "weight_at_birth_g" in saved:
            shown["birth_weight"] = BIRTH_WEIGHT_PLACE
        if "length_at_birth_cm" in saved:
            length = saved["length_at_birth_cm"]
            shown["birth_length"] = f"{length:g} cm ({round(length / CM_PER_INCH, 1):g} in)"
        if "weeks_at_birth" in saved:
            shown["weeks_at_birth"] = saved["weeks_at_birth"]
    if "feeding" in saved:
        shown["feeding"] = FEEDING_WORDS[saved["feeding"]]
    if "bottle" in saved:
        shown["usual_formula_bottle"] = BOTTLE_PLACE
    if name := doctor_name(stored):
        shown["doctor_name"] = name
    return {"profile": shown} if shown else {}
