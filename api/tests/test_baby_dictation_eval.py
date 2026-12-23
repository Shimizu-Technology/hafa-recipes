import pytest

from evals.baby_dictation_eval import edit_distance, quantities, words


@pytest.mark.parametrize(("found", "number_errors", "unit_errors"), [
    ("Juniper recorded 0.5 mL.", 0, 0),
    ("Juniper recorded 5 mL.", 1, 1),
    ("Juniper recorded .5 milliliters.", 0, 0),
])
def test_leading_decimal_is_kept_in_word_and_quantity_scores(found, number_errors, unit_errors):
    reference = "Juniper recorded .5 mL."
    expected, observed = quantities(reference), quantities(found)
    assert edit_distance([n for n, _ in expected], [n for n, _ in observed]) == number_errors
    assert edit_distance(expected, observed) == unit_errors
    assert (words(reference)[2] != words(found)[2]) == bool(number_errors)


def test_unknown_units_cannot_hide_a_unit_substitution():
    expected = quantities("Juniper recorded 3 kg.")
    observed = quantities("Juniper recorded 3 lb.")
    assert expected == [("3", "kg")] and observed == [("3", "lb")]
    assert edit_distance(expected, observed) == 1


@pytest.mark.parametrize(("spoken", "changed"), [
    ("Juniper recorded 100.4°F.", "Juniper recorded 100.4°C."),
    ("Juniper recorded 5 mg/mL.", "Juniper recorded 5 mg/kg."),
    ("A 5-mL syringe.", "A 5-oz bottle."),
    ("Juniper recorded 2.5 mL.", "Juniper recorded 25 mL."),
    ("Juniper recorded 2 and then 5.", "Juniper recorded 5 and then 2."),
    ("Juniper recorded 2 and then 5.", "Juniper recorded 2."),
])
def test_quantity_score_detects_unit_and_number_changes(spoken, changed):
    assert edit_distance(quantities(spoken), quantities(changed)) >= 1


def test_equivalent_decimals_and_units_do_not_count_as_changes():
    expected = quantities("At 3 she drank 2.50 milliliters.")
    assert expected == quantities("At 3 Juniper drank 2.5 mL.") == [("3", ""), ("2.5", "ml")]
