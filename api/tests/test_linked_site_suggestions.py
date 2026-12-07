"""Amounts from a linked recipe page are offered beside blanks, never filled in."""

import json
from copy import deepcopy
from unittest.mock import AsyncMock

import httpx
import pytest
from fastapi import HTTPException

from app.http_limits import ResponseTooLarge
from app.models.schemas import RecipeExtracted
from app.recipe_estimates import normalize_recipe_estimates
from app.routers.recipes import RecipeEdit, _build_edited_extracted
from app.services import linked_recipe_site
from app.services.extractor import FullExtractionResult, RecipeExtractor
from app.services.linked_recipe_site import add_linked_site_suggestions, recipe_link
from app.services.website import WebsiteService
from tests.test_quantity_estimates import assess

CAPTION = (
    "VIDEO TITLE: Creamy mushroom risotto\n\n"
    "VIDEO DESCRIPTION (PRIMARY CAPTION SOURCE):\n"
    "Full recipe: https://www.cookingsite.example/recipes/rice-pilaf 🍄"
)


def jsonld_page(*lines, name="Rice pilaf"):
    data = {"@context": "https://schema.org", "@type": "Recipe", "name": name,
            "recipeIngredient": list(lines)}
    return f'<html><script type="application/ld+json">{json.dumps(data)}</script></html>'


def ingredient(name, quantity=None, unit=None, notes=None):
    return {"name": name, "quantity": quantity, "unit": unit, "notes": notes}


def draft(*ingredients, components=None):
    components = components or [{"name": "Main", "ingredients": list(ingredients), "steps": ["Cook."]}]
    return {
        "title": "Creamy mushroom risotto",
        "sourceUrl": "https://www.tiktok.com/@cook/video/1",
        "servings": 4,
        "components": components,
        "ingredients": [deepcopy(i) for c in components for i in c["ingredients"]],
        "steps": ["Cook."],
        "notes": None,
    }


@pytest.fixture
def page(monkeypatch):
    fetch = AsyncMock()
    monkeypatch.setattr(WebsiteService, "fetch_linked_page", fetch)

    def serve(html, final_url="https://www.cookingsite.example/recipes/rice-pilaf"):
        fetch.return_value = (html, final_url)
        return fetch

    return serve


def by_name(recipe):
    return {i["name"]: i for c in recipe["components"] for i in c["ingredients"]}


async def test_suggestion_offered_only_for_blank_amounts(page):
    page(jsonld_page("1 cup rice", "3 cups chicken broth", "2 tbsp butter"))
    recipe = draft(ingredient("rice", "2", "cups"), ingredient("chicken broth"), ingredient("butter", notes="to taste"))

    assert await add_linked_site_suggestions(recipe, CAPTION) == 1

    found = by_name(recipe)
    assert found["rice"]["quantity"] == "2" and "siteSuggestion" not in found["rice"]
    assert "siteSuggestion" not in found["butter"]  # "to taste" is a stated amount
    assert found["chicken broth"]["quantity"] is None
    assert found["chicken broth"]["siteSuggestion"] == {
        "quantity": "3", "unit": "cup", "site": "cookingsite.example",
    }
    assert recipe["ingredients"][1]["siteSuggestion"]["site"] == "cookingsite.example"


async def test_ambiguous_names_are_skipped(page):
    page(jsonld_page("1 tbsp soy sauce", "2 tbsp soy sauce", "1 tsp salt", "4 cloves garlic, minced"))
    recipe = draft(ingredient("soy sauce"), ingredient("salt"), ingredient("Salt", notes="for the rice"), ingredient("garlic"))

    assert await add_linked_site_suggestions(recipe, CAPTION) == 1

    names = [(i["name"], i.get("siteSuggestion")) for i in recipe["components"][0]["ingredients"]]
    assert names[0] == ("soy sauce", None)  # Two page amounts for one ingredient
    assert names[1][1] is None and names[2][1] is None  # Salt appears twice in our recipe
    assert names[3][1] == {"quantity": "4", "unit": "clove", "site": "cookingsite.example"}


async def test_different_measurement_form_is_not_matched(page):
    page(jsonld_page("2 cups rice (cooked)", "1 cup dried mushrooms"))
    recipe = draft(ingredient("rice"), ingredient("mushrooms"))

    assert await add_linked_site_suggestions(recipe, CAPTION) == 0


async def test_near_miss_page_offers_suggestions_without_filling_amounts(page):
    """A pilaf page for a risotto post: shared names become ignorable suggestions."""
    page(jsonld_page("1 cup long-grain rice", "2 cups chicken broth", "1 tbsp butter", "1 onion, diced"))
    recipe = draft(ingredient("arborio rice"), ingredient("chicken broth"), ingredient("butter"),
                   ingredient("onion"), ingredient("parmesan"))

    assert await add_linked_site_suggestions(recipe, CAPTION) == 3

    found = by_name(recipe)
    assert all(i["quantity"] is None and i["unit"] is None for i in found.values())
    assert set(n for n, i in found.items() if "siteSuggestion" in i) == {"chicken broth", "butter", "onion"}
    # Nothing counts as stated: every blank still needs the user's review.
    saved = RecipeExtracted.model_validate(recipe).model_dump()
    review = assess(saved)
    assert review.state == "needs_review"
    statuses = {f["path"]: f.get("quantityStatus") for f in review.evidence["fields"]}
    assert statuses["components.0.ingredients.1.quantity"] == "not_stated"


async def test_suggestions_stay_within_the_matching_component(page):
    """A marinade amount is never offered for the glaze, even with the same name."""
    page('<div class="wprm-recipe-ingredient-group"><h4 class="wprm-recipe-group-name">Marinade</h4>'
         '<ul><li class="wprm-recipe-ingredient">3 tbsp soy sauce</li></ul></div>'
         '<div class="wprm-recipe-ingredient-group"><h4 class="wprm-recipe-group-name">For the glaze</h4>'
         '<ul><li class="wprm-recipe-ingredient">1 tbsp honey</li></ul></div>')
    recipe = draft(components=[
        {"name": "Chicken", "ingredients": [ingredient("soy sauce")], "steps": []},
        {"name": "Glaze", "ingredients": [ingredient("soy sauce"), ingredient("honey")], "steps": []},
    ])

    assert await add_linked_site_suggestions(recipe, CAPTION) == 1

    chicken, glaze = recipe["components"]
    assert "siteSuggestion" not in chicken["ingredients"][0]
    assert "siteSuggestion" not in glaze["ingredients"][0]
    assert glaze["ingredients"][1]["siteSuggestion"]["quantity"] == "1"


@pytest.mark.parametrize("text", [
    "Follow me https://www.instagram.com/cook",
    "All my links: https://linktr.ee/cook",
    "Shop my pans https://cookingsite.example/shop/pan",
    "My site https://cookingsite.example",
    "SPOKEN CONTENT (from audio — fill only gaps left by the caption):\nhttps://cookingsite.example/r/1",
])
async def test_non_recipe_links_are_never_fetched(page, text):
    fetch = page(jsonld_page("3 cups chicken broth"))
    recipe = draft(ingredient("chicken broth"))
    assert recipe_link(text) is None
    assert await add_linked_site_suggestions(recipe, text) == 0
    fetch.assert_not_called()


async def test_no_fetch_when_every_amount_is_stated(page):
    fetch = page(jsonld_page("3 cups chicken broth"))
    assert await add_linked_site_suggestions(draft(ingredient("chicken broth", "1", "cup")), CAPTION) == 0
    fetch.assert_not_called()


@pytest.mark.parametrize("error", [
    HTTPException(status_code=400, detail="Private address"),
    ResponseTooLarge("too big"),
    httpx.ReadTimeout("slow"),
    httpx.TooManyRedirects("loop"),
])
async def test_fetch_failures_leave_the_import_unchanged(monkeypatch, error):
    monkeypatch.setattr(WebsiteService, "fetch_linked_page", AsyncMock(side_effect=error))
    recipe = draft(ingredient("chicken broth"))
    before = deepcopy(recipe)
    assert await add_linked_site_suggestions(recipe, CAPTION) == 0
    assert recipe == before


async def test_slow_page_is_cut_off_by_the_deadline(monkeypatch):
    import asyncio

    async def hang(_url):
        await asyncio.sleep(5)

    monkeypatch.setattr(WebsiteService, "fetch_linked_page", hang)
    monkeypatch.setattr(linked_recipe_site, "LINKED_SITE_TIMEOUT_SECONDS", 0.01)
    assert await add_linked_site_suggestions(draft(ingredient("chicken broth")), CAPTION) == 0


async def test_private_destination_is_refused_before_any_request():
    with pytest.raises(HTTPException):
        await WebsiteService.fetch_linked_page("http://127.0.0.1/recipes/pilaf")


async def test_redirect_to_a_shop_is_not_attributed(page):
    page(jsonld_page("3 cups chicken broth"), final_url="https://www.amazon.com/dp/123")
    recipe = draft(ingredient("chicken broth"))
    assert await add_linked_site_suggestions(recipe, CAPTION) == 0


async def test_extractor_offers_suggestions_after_caption_audio_and_frames(page, monkeypatch):
    page(jsonld_page("2 cups chicken broth", "1 cup rice"))
    recipe = draft(ingredient("rice", "1 1/2", "cups"), ingredient("chicken broth"))
    recipe["components"][0]["ingredients"][0]["siteSuggestion"] = {"quantity": "9", "unit": "cups", "site": "evil.example"}
    extracted = FullExtractionResult(success=True, recipe=recipe, raw_text=CAPTION)
    monkeypatch.setattr(RecipeExtractor, "_extract_source", AsyncMock(return_value=extracted))

    result = await RecipeExtractor().extract("https://www.tiktok.com/@cook/video/1")

    rice, broth = result.recipe["components"][0]["ingredients"]
    assert rice["quantity"] == "1 1/2" and "siteSuggestion" not in rice
    assert broth["quantity"] is None and broth["siteSuggestion"]["quantity"] == "2"


async def test_fast_mode_skips_the_linked_page(page, monkeypatch):
    fetch = page(jsonld_page("2 cups chicken broth"))
    extracted = FullExtractionResult(success=True, recipe=draft(ingredient("chicken broth")), raw_text=CAPTION)
    monkeypatch.setattr(RecipeExtractor, "_extract_source", AsyncMock(return_value=extracted))
    await RecipeExtractor().extract("https://www.tiktok.com/@cook/video/1", fast_mode=True)
    fetch.assert_not_called()


SUGGESTION = {"quantity": "2", "unit": "cups", "site": "cookingsite.example"}


def saved_recipe():
    value = draft(ingredient("rice", "1", "cup"), {**ingredient("chicken broth"), "siteSuggestion": dict(SUGGESTION)})
    value["components"][0]["notes"] = None
    return value


def edit(value, **changes):
    payload = {"title": value["title"], "servings": value["servings"],
               "components": deepcopy(value["components"]), "notes": value["notes"]}
    return _build_edited_extracted(value, RecipeEdit.model_validate({**payload, **changes}))


def test_suggestion_is_not_an_amount_and_stated_amounts_drop_it():
    saved = RecipeExtracted.model_validate(saved_recipe()).model_dump()
    broth = saved["components"][0]["ingredients"][1]
    assert broth["quantity"] is None and broth["siteSuggestion"] == SUGGESTION
    stated = saved_recipe()
    stated["components"][0]["ingredients"][1]["quantity"] = "3"
    assert RecipeExtracted.model_validate(stated).model_dump()["components"][0]["ingredients"][1]["siteSuggestion"] is None
    bad = saved_recipe()
    bad["components"][0]["ingredients"][1]["siteSuggestion"] = {**SUGGESTION, "quantity": "1-2"}
    assert "siteSuggestion" not in normalize_recipe_estimates(bad)["components"][0]["ingredients"][1]


def test_accepting_a_suggestion_saves_it_as_the_amount():
    value = saved_recipe()
    accepted = deepcopy(value["components"])
    accepted[0]["ingredients"][1].update(quantity="2", unit="cups", siteSuggestion=None)
    updated = edit(value, components=accepted)
    broth = updated["components"][0]["ingredients"][1]
    assert (broth["quantity"], broth["unit"]) == ("2", "cups")
    assert "siteSuggestion" not in broth


def test_unaccepted_suggestion_survives_other_edits_but_not_a_renamed_ingredient():
    value = saved_recipe()
    old_client = deepcopy(value["components"])
    old_client[0]["ingredients"][1].pop("siteSuggestion")
    assert edit(value, servings=8, components=old_client)["ingredients"][1]["siteSuggestion"] == SUGGESTION
    renamed = deepcopy(old_client)
    renamed[0]["ingredients"][1]["name"] = "vegetable broth"
    assert "siteSuggestion" not in edit(value, components=renamed)["ingredients"][1]


def test_new_client_echo_is_kept_but_a_renamed_ingredient_loses_it():
    value = saved_recipe()
    echoed = deepcopy(value["components"])  # A new client sends the suggestion back.
    echoed[0]["ingredients"].insert(0, ingredient("water"))  # Positions shift.
    kept = edit(value, components=echoed)
    assert kept["components"][0]["ingredients"][2]["siteSuggestion"] == SUGGESTION
    renamed = deepcopy(value["components"])
    renamed[0]["ingredients"][1]["name"] = "vegetable broth"
    assert "siteSuggestion" not in edit(value, components=renamed)["components"][0]["ingredients"][1]


@pytest.mark.parametrize("forged", [
    {**SUGGESTION, "unit": "quarts"},
    {**SUGGESTION, "quantity": "5"},
    {**SUGGESTION, "site": "evil.example"},
])
def test_client_cannot_alter_a_stored_suggestion(forged):
    value = saved_recipe()
    sent = deepcopy(value["components"])
    sent[0]["ingredients"][1]["siteSuggestion"] = forged
    assert "siteSuggestion" not in edit(value, components=sent)["components"][0]["ingredients"][1]


def test_client_cannot_add_a_suggestion_the_server_never_offered():
    value = saved_recipe()
    sent = deepcopy(value["components"])
    sent[0]["ingredients"].append({**ingredient("salt"), "siteSuggestion": {**SUGGESTION, "quantity": "1"}})
    sent[0]["ingredients"][0].update(quantity=None, siteSuggestion=dict(SUGGESTION))  # rice never had one
    updated = edit(value, components=sent)["components"][0]["ingredients"]
    assert "siteSuggestion" not in updated[0] and "siteSuggestion" not in updated[2]


@pytest.mark.parametrize("key", ["nutrition", "cost"])
def test_offering_or_clearing_a_suggestion_does_not_stale_nutrition_or_cost(key):
    from app.recipe_derived_data import dependency_fingerprint

    with_suggestion = saved_recipe()
    without = deepcopy(with_suggestion)
    without["components"][0]["ingredients"][1].pop("siteSuggestion")
    assert dependency_fingerprint(with_suggestion, key) == dependency_fingerprint(without, key)


async def test_slow_page_parse_is_cut_off_by_the_deadline(page, monkeypatch):
    import time

    page(jsonld_page("3 cups chicken broth"))
    monkeypatch.setattr(linked_recipe_site, "page_components", lambda *_: time.sleep(1.5) or [])
    monkeypatch.setattr(linked_recipe_site, "LINKED_SITE_TIMEOUT_SECONDS", 0.2)
    started = time.perf_counter()
    assert await add_linked_site_suggestions(draft(ingredient("chicken broth")), CAPTION) == 0
    assert time.perf_counter() - started < 1.0


def test_a_line_over_the_cap_is_never_matched_on_truncated_text():
    from app.services.linked_recipe_site import MAX_PAGE_LINE_CHARS, page_components

    lines = [f"{i} cups broth {i}" for i in range(100)]
    lines.insert(50, "1 cup " + "x" * 50_000)  # Well inside the line-count cap.
    assert page_components(jsonld_page(*lines), "https://cookingsite.example/r") == []
    at_cap = "1 cup " + "x" * (MAX_PAGE_LINE_CHARS - 6)
    assert len(at_cap) == MAX_PAGE_LINE_CHARS
    parsed = page_components(jsonld_page(at_cap), "https://cookingsite.example/r")
    assert [line["original"] for c in parsed for line in c["ingredients"]] == [at_cap]


async def test_a_measurement_form_past_the_line_cap_is_not_hidden(page):
    """Cutting at the cap would drop "cooked" and offer cooked rice for blank rice."""
    from app.services.linked_recipe_site import MAX_PAGE_LINE_CHARS

    page(jsonld_page("2 cups rice, " + "x" * MAX_PAGE_LINE_CHARS + " cooked"))
    assert await add_linked_site_suggestions(draft(ingredient("rice")), CAPTION) == 0


async def test_a_page_over_the_line_cap_offers_nothing(page):
    """A duplicate past the cap would otherwise be hidden by truncation."""
    from app.services.linked_recipe_site import MAX_PAGE_INGREDIENT_LINES

    filler = [f"{i} cups filler {i}" for i in range(MAX_PAGE_INGREDIENT_LINES)]
    page(jsonld_page("3 cups chicken broth", *filler, "1 cup chicken broth"))
    assert await add_linked_site_suggestions(draft(ingredient("chicken broth")), CAPTION) == 0


def test_a_suggestion_never_moves_to_another_component():
    value = draft(components=[
        {"name": "Soup", "ingredients": [{**ingredient("broth"), "siteSuggestion": dict(SUGGESTION)}], "steps": ["Simmer."]},
        {"name": "Garnish", "ingredients": [ingredient("parsley")], "steps": []},
    ])
    value["components"][0]["notes"] = value["components"][1]["notes"] = None
    for echo in (True, False):  # New client echoes it; old client omits it.
        moved = deepcopy(value["components"])
        broth = moved[0]["ingredients"].pop()
        if not echo:
            broth.pop("siteSuggestion")
        moved[1]["ingredients"].append(broth)
        moved[0]["ingredients"].append(ingredient("broth", "1", "cup"))
        updated = edit(value, components=moved)["components"]
        assert not any("siteSuggestion" in i for c in updated for i in c["ingredients"])
    unchanged = edit(value)["components"][0]["ingredients"][0]
    assert unchanged["siteSuggestion"] == SUGGESTION


async def test_lone_components_with_different_names_never_pair(page):
    page('<div class="wprm-recipe-ingredient-group"><h4 class="wprm-recipe-group-name">Marinade</h4>'
         '<ul><li class="wprm-recipe-ingredient">3 tbsp soy sauce</li></ul></div>')
    recipe = draft(components=[{"name": "Glaze", "ingredients": [ingredient("soy sauce")], "steps": []}])
    assert await add_linked_site_suggestions(recipe, CAPTION) == 0
    # A generic name on either side still pairs a lone component.
    recipe = draft(components=[{"name": "Main", "ingredients": [ingredient("soy sauce")], "steps": []}])
    assert await add_linked_site_suggestions(recipe, CAPTION) == 1


async def test_repeated_component_names_in_our_recipe_are_skipped(page):
    page('<div class="wprm-recipe-ingredient-group"><h4 class="wprm-recipe-group-name">Sauce</h4>'
         '<ul><li class="wprm-recipe-ingredient">1 tbsp honey</li></ul></div>'
         '<div class="wprm-recipe-ingredient-group"><h4 class="wprm-recipe-group-name">Noodles</h4>'
         '<ul><li class="wprm-recipe-ingredient">8 oz noodles</li></ul></div>')
    recipe = draft(components=[
        {"name": "Sauce", "ingredients": [ingredient("honey")], "steps": []},
        {"name": "sauce", "ingredients": [ingredient("honey")], "steps": []},
        {"name": "Noodles", "ingredients": [ingredient("noodles")], "steps": []},
    ])
    assert await add_linked_site_suggestions(recipe, CAPTION) == 1
    assert [bool(c["ingredients"][0].get("siteSuggestion")) for c in recipe["components"]] == [False, False, True]


async def test_a_failure_partway_through_applies_nothing(page, monkeypatch):
    page(jsonld_page("3 cups chicken broth", "1 tbsp butter"))
    real, calls = linked_recipe_site.SiteSuggestion, []

    def flaky(**kwargs):
        calls.append(kwargs)
        if len(calls) == 2:
            raise RuntimeError("boom")
        return real(**kwargs)

    monkeypatch.setattr(linked_recipe_site, "SiteSuggestion", flaky)
    recipe = draft(ingredient("chicken broth"), ingredient("butter"))
    assert await add_linked_site_suggestions(recipe, CAPTION) == 0
    assert not any("siteSuggestion" in i for c in recipe["components"] for i in c["ingredients"])


@pytest.mark.parametrize(("content_type", "ok"), [("text/html; charset=utf-8", True), ("application/json", False), ("", False)])
async def test_linked_page_must_be_html(monkeypatch, content_type, ok):
    from app.services import website

    headers = {"content-type": content_type} if content_type else {}
    monkeypatch.setattr(website, "assert_public_http_url", AsyncMock())
    monkeypatch.setattr(website, "PublicHTTPTransport",
                        lambda: httpx.MockTransport(lambda request: httpx.Response(200, headers=headers, text="<html/>")))
    if ok:
        assert (await WebsiteService.fetch_linked_page("https://cookingsite.example/r"))[0] == "<html/>"
    else:
        with pytest.raises(ValueError):
            await WebsiteService.fetch_linked_page("https://cookingsite.example/r")


def test_ai_extraction_output_cannot_carry_a_suggestion():
    from app.services.llm_client import LLMService

    value = draft({**ingredient("chicken broth"), "siteSuggestion": dict(SUGGESTION)})
    processed = LLMService._post_process_recipe(object.__new__(LLMService), value, "https://example.test", "Guam")
    assert not any("siteSuggestion" in i for c in processed["components"] for i in c["ingredients"])
    assert not any("siteSuggestion" in i for i in processed["ingredients"])


async def test_website_importer_strips_suggestions(monkeypatch):
    monkeypatch.setattr(WebsiteService, "_fetch_html_with_error", AsyncMock(return_value=(jsonld_page("1 cup rice"), None)))
    monkeypatch.setattr(WebsiteService, "_convert_jsonld_to_recipe", classmethod(
        lambda cls, *a, **k: {**draft({**ingredient("rice"), "siteSuggestion": dict(SUGGESTION)}), "steps": ["Cook."]}))
    monkeypatch.setattr("app.services.website.assert_public_http_url", AsyncMock())
    result = await WebsiteService.extract("https://cookingsite.example/recipes/rice")
    assert result.success
    assert not any("siteSuggestion" in i for c in result.recipe["components"] for i in c["ingredients"])


NOTES_LINK = "https://www.cookingsite.example/recipes/rice-pilaf"


@pytest.mark.parametrize("text", [
    f"VIDEO TITLE: Risotto\n\nADDITIONAL NOTES FROM USER:\nSee {NOTES_LINK}",
    f"VIDEO DESCRIPTION (PRIMARY CAPTION SOURCE):\nQuick dinner\n\nADDITIONAL NOTES FROM USER: {NOTES_LINK}",
    f"Quick dinner\n\nADDITIONAL NOTES FROM USER:\nfirst line\n\nsecond paragraph {NOTES_LINK}",
    f"ADDITIONAL NOTES FROM USER:\n{NOTES_LINK}",
])
async def test_a_link_in_the_users_notes_never_triggers_the_fetch(page, text):
    fetch = page(jsonld_page("3 cups chicken broth"))
    assert recipe_link(text) is None
    assert await add_linked_site_suggestions(draft(ingredient("chicken broth")), text) == 0
    fetch.assert_not_called()


def test_caption_link_wins_over_a_notes_link_and_follows_the_notes_boundary():
    other = "https://www.othersite.example/recipes/soup"
    text = f"VIDEO DESCRIPTION (PRIMARY CAPTION SOURCE):\nRecipe {NOTES_LINK}\n\nADDITIONAL NOTES FROM USER:\n{other}"
    assert recipe_link(text) == NOTES_LINK
    assert recipe_link(f"{CAPTION}\n\nSPOKEN CONTENT (from audio):\nblah\n\nADDITIONAL NOTES FROM USER:\n{other}") == NOTES_LINK


def test_a_duplicated_name_in_one_part_gets_no_stored_suggestion():
    value = saved_recipe()
    # An old client sends no suggestions; the edit adds a second blank broth.
    sent = deepcopy(value["components"])
    sent[0]["ingredients"][1].pop("siteSuggestion")
    sent[0]["ingredients"].append(ingredient(" Chicken  Broth "))
    broths = [i for i in edit(value, components=sent)["components"][0]["ingredients"] if "broth" in i["name"].lower()]
    assert len(broths) == 2 and all("siteSuggestion" not in i for i in broths)
    # A new client echoes the stored suggestion on the first row.
    echoed = deepcopy(value["components"])
    echoed[0]["ingredients"].append(ingredient("chicken broth"))
    broths = [i for i in edit(value, components=echoed)["components"][0]["ingredients"] if "broth" in i["name"]]
    assert all("siteSuggestion" not in i for i in broths)
    # The same name in another part is not a duplicate.
    other = deepcopy(value["components"])
    other.append({"name": "Sauce", "ingredients": [ingredient("chicken broth")], "steps": ["Stir."]})
    parts = edit(value, components=other)["components"]
    assert parts[0]["ingredients"][1]["siteSuggestion"] == SUGGESTION
    assert "siteSuggestion" not in parts[1]["ingredients"][0]
