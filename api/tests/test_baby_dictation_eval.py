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
