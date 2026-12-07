"""Actual website fraction typography must not produce false missing-amount reviews."""
import pytest

from app.recipe_review import assess_recipe_review
from app.services.website import WebsiteService


@pytest.mark.parametrize(('source', 'quantity', 'unit', 'name'), [
    ('¼ cup soy sauce', '1/4', 'cup', 'soy sauce'),
    ('½ Tbsp cornstarch', '1/2', 'Tbsp', 'cornstarch'),
    ('1½ cups rice', '1 1/2', 'cup', 'rice'),
    ('1 ⅓ cups coconut milk', '1 1/3', 'cup', 'coconut milk'),
    ('⅛ to ¼ tsp salt', '1/8 to 1/4', 'tsp', 'salt'),
    ('2 Tbsp water', '2', 'Tbsp', 'water'),
    ('salt to taste', '', '', 'salt to taste'),
])
def test_source_amount_typography(source, quantity, unit, name):
    parsed = WebsiteService._parse_ingredient_string(source)
    assert (parsed['quantity'], parsed['unit'], parsed['name']) == (quantity, unit, name)
    assert parsed['original'] == source


def test_website_fractions_do_not_request_redundant_review():
    recipe = WebsiteService._convert_jsonld_to_recipe({
        'name': 'Sesame sauce',
        'recipeIngredient': ['¼ cup soy sauce', '½ Tbsp cornstarch'],
        'recipeInstructions': ['Whisk together and simmer until thickened.'],
    }, 'https://example.test/sauce', 'Guam', '')
    assessment = assess_recipe_review(recipe, source_type='website', extraction_method='website-jsonld', content_revision=1)
    assert assessment.state == 'ready'
    assert assessment.evidence['assessment']['issues'] == []


@pytest.mark.parametrize(('source', 'quantity', 'unit', 'name', 'original'), [
    ('1 cup flour ($0.20)', '1', 'cup', 'flour', '1 cup flour'),
    ('2 tbsp butter   ($1.05)  ', '2', 'tbsp', 'butter', '2 tbsp butter'),
    ('3 eggs ($0.90) (large)', '3', '', 'eggs ($0.90)', '3 eggs ($0.90) (large)'),
    ('1 onion (diced)', '1', '', 'onion', '1 onion (diced)'),
])
def test_price_and_note_stripping_is_unchanged(source, quantity, unit, name, original):
    parsed = WebsiteService._parse_ingredient_string(source)
    assert (parsed['quantity'], parsed['unit'], parsed['name'], parsed['original']) == (quantity, unit, name, original)


def test_long_whitespace_line_parses_quickly():
    import time

    line = 'x' + ' ' * 200_000 + 'y'
    started = time.perf_counter()
    WebsiteService._parse_ingredient_string(line)
    WebsiteService._parse_ingredient_string(line + ' ($1.00)')
    assert time.perf_counter() - started < 0.1


def test_trailing_parenthetical_strip_is_linear_in_whitespace_without_the_cap():
    import time

    from app.services.website import _strip_trailing_parenthetical

    line = 'x' + ' ' * 200_000 + 'y'
    started = time.perf_counter()
    assert _strip_trailing_parenthetical(line, r'\(\$[\d.]+\)') == line
    assert _strip_trailing_parenthetical(line + ' (note)', r'\([^)]*\)') == line
    assert time.perf_counter() - started < 0.1


def test_ingredient_lines_are_capped_before_parsing():
    from app.services.website import MAX_INGREDIENT_LINE_CHARS

    parsed = WebsiteService._parse_ingredient_string('2 cups rice ' + 'a' * 5_000)
    assert (parsed['quantity'], parsed['unit']) == ('2', 'cup')
    assert len(parsed['original']) <= MAX_INGREDIENT_LINE_CHARS


def test_numbered_step_check_is_linear_on_long_digit_runs():
    import time

    started = time.perf_counter()
    result = WebsiteService._convert_jsonld_to_recipe(
        {"name": "Rice", "recipeIngredient": ["1 cup rice"], "recipeInstructions": ["9" * 100_000]},
        "https://example.com/rice",
    )
    assert time.perf_counter() - started < 1.0
    assert result is not None


def test_numbered_steps_still_split():
    result = WebsiteService._convert_jsonld_to_recipe(
        {"name": "Rice", "recipeIngredient": ["1 cup rice"], "recipeInstructions": ["1. Rinse the rice. 2. Cook it."]},
        "https://example.com/rice",
    )
    steps = result.get("steps") or result.get("instructions") or []
    assert len(steps) == 2, steps
