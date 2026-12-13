"""Pure classification of a Build 85 edit to an existing shared birth-day step (#1114).

Build 85 edits a shared step with a full Journal form. Only a bare logistics change (a standard
milestone label, its step and its time) may reach the shared row. Anything else in the save stays
with its author as a private addition, and the shared row keeps what everyone else sees. Nothing
here is wired to a route, reads or writes storage, or decides who wrote what.

The caller locks and authorizes the step first, then passes:
- ``shared``: the shared row as it stands at the acknowledged base revision;
- ``acknowledged``: the view this writer was last acknowledged, the shared row merged with their own
  private overlay (``shared`` itself when there is none);
- ``patch``: the validated ``PATCH /records/{id}`` body.

The edit applies to ``acknowledged`` as the generic journal PATCH would: an omitted top-level field
or omitted journal addition inside ``data`` keeps its value, an explicit ``null`` clears it, a sent
nested object (``check``, ``water``, ``sent_home``) replaces the old one whole, and ``data`` sent
without ``attachment_ids`` takes every file off. Only values that differ from ``acknowledged`` count,
down to nested keys and single file IDs, so a second save never recaptures what was already
acknowledged and an unchanged value is never copied into the addition.

Each change is relative to ``shared``: ``set`` carries the writer's new value, ``clear`` hides a value
the shared row has, and ``revert`` drops an earlier private change back to the shared value without
copying it. A changed text that would keep, edit or extend a non-empty shared text is refused, since
nothing says whose words it holds. Refusals carry a reason and a fixed message, never content.
"""

from __future__ import annotations

from collections.abc import Mapping
from copy import deepcopy
from dataclasses import dataclass
from typing import Any, Literal

from pydantic import ValidationError

from app.domains.baby.labor_build85_normalize import LOGISTICS_TITLES, build85_private_step
from app.domains.baby.schemas import RecordCreate, RecordPatch

Path = tuple[str, ...]
# Free text a parent typed. A standard milestone title isn't anyone's words.
STANDARD_TITLES = {**LOGISTICS_TITLES, "check": "Check", "sent_home": "Sent home", "labor": "Labor started"}
# Older builds also offered Going home. Recognize the label without inferring a visit outcome.
OTHER_SUGGESTIONS = {"Water broke", "Epidural", "Pushing started", "Going home"}
TEXT_PATHS = {("title",), ("body",), ("data", "sent_home", "instructions")}
# The step itself, its audience and its links change only through an updated client.
STRUCTURAL = {
    ("child_id",): "child_changed",
    ("kind",): "step_changed",
    ("data", "birth_step"): "step_changed",
    ("data", "just_me"): "audience_changed",
    ("data", "caregivers"): "audience_changed",
    ("data", "event_id"): "unsafe_reference",
    ("data", "own_event_id"): "unsafe_reference",
    ("data", "paste_origin"): "unsupported_field",
    ("data", "moment"): "unsupported_field",
    ("data", "concern"): "unsupported_field",
}
LIST_PATHS = {("data", "attachment_ids"), ("data", "sent_home", "reasons")}

DeltaRejectReason = Literal[
    "invalid", "not_shared_step", "baseline_mismatch", "child_changed", "step_changed",
    "audience_changed", "unsafe_reference", "unsupported_field", "shared_text_edit",
]


class Build85DeltaRejected(ValueError):
    """A Build 85 shared-step edit that can't be split safely. ``reason`` picks the route's answer."""

    def __init__(self, reason: DeltaRejectReason, message: str):
        super().__init__(message)
        self.reason = reason


@dataclass(frozen=True)
class Build85DeltaChange:
    """One changed value. List paths change one item at a time, named by ``value``."""

    path: Path
    action: Literal["set", "clear", "revert", "add", "remove"]
    value: Any = None


@dataclass(frozen=True)
class Build85SharedStepDelta:
    """``unchanged``, a bare ``logistics`` write for the shared row, or a ``private`` addition only."""

    outcome: Literal["unchanged", "logistics", "private"]
    logistics: Mapping[str, Any]
    changes: tuple[Build85DeltaChange, ...]

    def canonical(self) -> list[list[Any]]:
        """The private changes in one stable order, for a delta digest under the caller's key."""
        return [[list(change.path), change.action, change.value] for change in self.changes]


MISSING = object()


def _get(view: Mapping[str, Any], path: Path):
    value: Any = view
    for key in path:
        if not isinstance(value, Mapping) or key not in value:
            return MISSING
        value = value[key]
    return value


def _view(record: RecordCreate) -> dict[str, Any]:
    return record.model_dump(mode="json", exclude={"id"})


def _validated(values: Mapping[str, Any]) -> RecordCreate:
    try:
        return RecordCreate.model_validate(dict(values))
    except ValidationError:
        # Pydantic's message quotes the input, and the input is medical text.
        raise Build85DeltaRejected("invalid", "This birth-day step edit isn't valid") from None


def _applied(acknowledged: RecordCreate, patch: RecordPatch) -> RecordCreate:
    # Here, not at the top, as in labor_build85_edit, so the PATCH route can import this module once it's wired.
    from app.domains.baby.router import PATCH_ADDITIONS, kept_additions

    values = {key: deepcopy(getattr(acknowledged, key)) for key in RecordCreate.model_fields}
    values.update(patch.model_dump(exclude_unset=True, exclude={"revision"}))
    if isinstance(patch.data, dict):
        values["data"] = kept_additions(acknowledged.data, patch.data, (*PATCH_ADDITIONS["journal"], "provenance"))
    elif "data" in patch.model_fields_set:
        raise Build85DeltaRejected("invalid", "This birth-day step edit isn't valid")
    return _validated(values)


def _diff(shared, before, after, path: Path, out: list[tuple[Path, Any, Any]]) -> None:
    """Changed leaves from ``before`` to ``after``. A container that goes is one change; one that appears, its leaves too."""
    if path in LIST_PATHS:
        before = sorted(set(before)) if isinstance(before, list) else []
        after = sorted(set(after)) if isinstance(after, list) else []
    if isinstance(after, Mapping):
        if not isinstance(before, Mapping):
            if path:
                out.append((path, before, {}))
            # Reverting a hidden container brings back its shared children. Explicitly
            # hide omitted leaves and subtract any shared list items absent from this edit.
            base = _get(shared, path)
            before = {key: value for key, value in base.items()
                      if key not in after or (*path, key) in LIST_PATHS} if isinstance(base, Mapping) else {}
        for key in sorted(set(before) | set(after)):
            _diff(shared, before.get(key, MISSING), after.get(key, MISSING), (*path, key), out)
    elif before != after:
        out.append((path, before, after))


def _shared_text(shared: dict[str, Any], path: Path) -> str:
    value = _get(shared, path)
    if not isinstance(value, str):
        return ""
    if path == ("title",):
        step = shared["data"].get("birth_step")
        if value == STANDARD_TITLES.get(step) or (step == "other" and value in OTHER_SUGGESTIONS):
            return ""
    return value.strip()


def _private_changes(shared: dict[str, Any], path: Path, before, after) -> list[Build85DeltaChange]:
    if path in LIST_PATHS:
        old = before if isinstance(before, list) else []
        new = after if isinstance(after, list) else []
        base = _get(shared, path)
        base = base if isinstance(base, list) else []
        changes = [Build85DeltaChange(path, "revert" if item in base else "add", item) for item in new if item not in old]
        changes += [Build85DeltaChange(path, "remove", item) for item in old if item not in new]
        return changes
    base = _get(shared, path)
    if isinstance(after, Mapping):
        # Only that the container is there again; its leaves follow as their own changes.
        return [Build85DeltaChange(path, "revert") if isinstance(base, Mapping) else Build85DeltaChange(path, "set", {})]
    if after == base:
        return [Build85DeltaChange(path, "revert")]
    if after is MISSING or after is None or (path in TEXT_PATHS and not str(after).strip()):
        return [Build85DeltaChange(path, "clear")]
    if path in TEXT_PATHS and _shared_text(shared, path):
        # Old shared text has no per-field author, so an edit of it can't be split into the writer's own words.
        raise Build85DeltaRejected("shared_text_edit", "Update Baby to change words already shared on this step")
    return [Build85DeltaChange(path, "set", deepcopy(after))]


def _bare(view: Mapping[str, Any]) -> bool:
    data = view["data"]
    return (view["kind"] == "journal" and data.get("birth_step") in LOGISTICS_TITLES
            and build85_private_step(view["kind"], view["title"], data, body=view["body"]) is None)


def classify_build85_shared_step_edit(
    shared: RecordCreate,
    acknowledged: RecordCreate,
    patch: RecordPatch,
) -> Build85SharedStepDelta:
    """Split a Build 85 full-form edit of a shared birth-day step. Pure; no reads, writes or authorship."""
    if not all(isinstance(value, RecordCreate) for value in (shared, acknowledged)) or not isinstance(patch, RecordPatch):
        raise TypeError("shared and acknowledged must be RecordCreate, patch a RecordPatch")
    shared_view, acknowledged_view = _view(shared), _view(acknowledged)
    if shared.kind != "journal" or not shared.data.get("birth_step") or shared.data.get("just_me"):
        raise Build85DeltaRejected("not_shared_step", "Only a shared birth-day step is split here")
    if shared.id != acknowledged.id:
        raise Build85DeltaRejected("baseline_mismatch", "The acknowledged view belongs to another step")
    # An overlay holds private additions only, so the step, its child, audience and links are the shared row's.
    for path in STRUCTURAL:
        if _get(shared_view, path) != _get(acknowledged_view, path):
            raise Build85DeltaRejected("baseline_mismatch", "The acknowledged view no longer matches the shared step")

    edited_view = _view(_applied(acknowledged, patch))
    changed: list[tuple[Path, Any, Any]] = []
    _diff(shared_view, acknowledged_view, edited_view, (), changed)
    if not changed:
        return Build85SharedStepDelta("unchanged", {}, ())
    for path, _before, _after in changed:
        reason = STRUCTURAL.get(path[:2] if path[:1] == ("data",) else path[:1])
        if reason and path != ("data", "birth_step"):
            raise Build85DeltaRejected(reason, "Update Baby to change who sees or what links to this step")

    paths = {path for path, _before, _after in changed}
    # A time the writer already keeps privately stays private, so the shared row's time moves only from its own.
    shared_time = (_bare(shared_view) and _bare(acknowledged_view)
                   and shared_view["occurred_at"] == acknowledged_view["occurred_at"])
    if ("data", "birth_step") in paths:
        # Moving between bare milestones is logistics. Anything else would turn a shared step into another one.
        if not (shared_time and _bare(edited_view)
                and paths <= {("data", "birth_step"), ("title",), ("occurred_at",)}):
            raise Build85DeltaRejected("step_changed", "Update Baby to change what this birth-day step is")
    elif not (shared_time and paths == {("occurred_at",)}):
        # A mixed save keeps the shared row unchanged, so its time goes with the private addition too.
        changes: list[Build85DeltaChange] = []
        for path, before, after in changed:
            changes += _private_changes(shared_view, path, before, after)
        return Build85SharedStepDelta("private", {}, tuple(changes))
    logistics = {path[-1]: after for path, _before, after in changed}
    return Build85SharedStepDelta("logistics", logistics, ())
