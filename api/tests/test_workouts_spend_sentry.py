"""Exercise the read-only Sentry alert audit against provider-shaped fixtures."""

from types import SimpleNamespace

import httpx
import pytest
from pydantic import SecretStr

from app.domains.workouts import spend_sentry


def metric(*queries):
    return {"type": "metric_issue", "dataSources": [
        {"queryObj": {"snubaQuery": {"dataset": "events", "eventTypes": ["error"], "query": query}}}
        for query in queries
    ]}


@pytest.mark.parametrize(("queries", "expected"), [
    ((), False),
    (("",), False),
    ((spend_sentry.EXCLUSION,), True),
    ((f"(level:error OR level:fatal) AND {spend_sentry.EXCLUSION}",), True),
    ((f"(level:error) OR (level:fatal) AND {spend_sentry.EXCLUSION}",), False),
    ((f'((level:error OR level:fatal) message:")") AND {spend_sentry.EXCLUSION}',), True),
    ((f'(message:"unterminated) AND {spend_sentry.EXCLUSION}',), False),
    ((f"() AND {spend_sentry.EXCLUSION}",), False),
    ((spend_sentry.EXCLUSION, "level:error"), False),
])
def test_metric_excluded(queries, expected):
    assert spend_sentry.metric_excluded(metric(*queries)) is expected


@pytest.mark.parametrize(("dataset", "event_types", "query", "expected"), [
    ("events_analytics_platform", ["trace_item_span"], "", True),
    ("transactions", ["transaction"], "", True),
    ("events", ["default", "error"], "", False),
    ("events", ["default", "error"], spend_sentry.EXCLUSION, True),
    ("events", ["unknown"], spend_sentry.EXCLUSION, False),
    ("unknown", ["trace_item_span"], spend_sentry.EXCLUSION, False),
])
def test_metric_excluded_by_dataset(dataset, event_types, query, expected):
    monitor = metric(query)
    monitor["dataSources"][0]["queryObj"]["snubaQuery"].update(dataset=dataset, eventTypes=event_types)
    assert spend_sentry.metric_excluded(monitor) is expected


def email_rule(**fields):
    return {"id": 12, "enabled": True, "actionFilters": [{
        "logicType": "all",
        "conditions": [{
            "type": "tagged_event", "conditionResult": True,
            "comparison": {"key": "monitor", "match": "ne", "value": spend_sentry.spend.MARKER_MONITOR},
        }],
        "actions": [{"type": "email"}],
    }]} | fields


@pytest.mark.parametrize(("rule", "monitors", "expected"), [
    (email_rule(), [{"type": "brand_new", "workflowIds": [12]}], "SENTRY_ALERT_AUDIT_FAILED"),
    (email_rule(), [{"type": "uptime_domain_failure", "workflowIds": ["12"]}], "ok"),
    (email_rule(), [metric("") | {"workflowIds": ["12"]}], "SENTRY_ALERT_FILTER_MISSING"),
    (email_rule(detectorIds=["34"]), [metric("") | {"id": 34}], "SENTRY_ALERT_FILTER_MISSING"),
    (email_rule(detectorIds=["34"]), [metric(spend_sentry.EXCLUSION) | {"id": 34}], "ok"),
    (email_rule(detectorIds=["34"]), [], "SENTRY_ALERT_AUDIT_FAILED"),
    (email_rule(detectorIds=["34"]), [
        {"type": "error", "workflowIds": ["12"]}, metric() | {"id": 34},
    ], "SENTRY_ALERT_FILTER_MISSING"),
])
async def test_audit_alerts_matches_all_detectors(rule, monitors, expected):
    def sentry(request):
        if request.url.path.endswith("/workflows/"):
            return httpx.Response(200, json=[rule])
        if request.url.path == "/detectors/":
            return httpx.Response(200, json=[item | {"projectId": "123"} for item in monitors])
        assert request.url.path == "/detectors/34/"
        item = next((item for item in monitors if str(item.get("id")) == "34"), None)
        return httpx.Response(200, json=item | {"projectId": "123"}) if item else httpx.Response(404)

    async with httpx.AsyncClient(base_url="https://sentry.io/", transport=httpx.MockTransport(sentry)) as client:
        assert await spend_sentry.audit_alerts(client, "123") == expected


@pytest.mark.parametrize(("linked_project", "expected"), [
    ("456", "ok"),
    ("123", "SENTRY_ALERT_FILTER_MISSING"),
    (None, "SENTRY_ALERT_AUDIT_FAILED"),
])
async def test_audit_resolves_shared_workflow_detectors_by_id(monkeypatch, linked_project, expected):
    config = SimpleNamespace(
        workouts_spend_sentry_token=SecretStr("fake-token"), workouts_spend_sentry_org="test-org",
        workouts_spend_sentry_project="123", workouts_spend_coverage_start=None, environment="canary",
    )
    client = httpx.AsyncClient

    async def reconciled(*args, **kwargs):
        return {"status": "ok", "through": None}

    monkeypatch.setattr(spend_sentry, "reconcile", reconciled)
    local = {"id": "34", "projectId": "123", "type": "error", "workflowIds": ["12"]}

    def sentry(request):
        match request.url.path.rsplit("/test-org", 1)[-1]:
            case "/workflows/":
                assert request.url.params["project"] == "123"
                return httpx.Response(200, json=[email_rule(detectorIds=["34", "56"])])
            case "/detectors/":
                assert request.url.params["project"] == "123"
                return httpx.Response(200, json=[local])
            case "/detectors/34/":
                assert "project" not in request.url.params
                return httpx.Response(200, json=local)
            case "/detectors/56/":
                assert "project" not in request.url.params
                if linked_project is None:
                    return httpx.Response(404)
                return httpx.Response(200, json=metric("") | {"id": "56", "projectId": linked_project})
        pytest.fail(f"Unexpected provider request: {request.url.path}")

    monkeypatch.setattr(httpx, "AsyncClient", lambda **kwargs: client(
        transport=httpx.MockTransport(sentry), **kwargs,
    ))
    result = await spend_sentry.check(None, config, None)
    assert result["alert_filter"] == expected


async def test_audit_fails_on_cursor_loop():
    cursors = []

    def sentry(request):
        assert request.url.host == "sentry.io"
        assert request.url.path == "/workflows/"
        cursors.append(request.url.params.get("cursor"))
        assert len(cursors) <= 2
        return httpx.Response(200, json=[], headers={
            "Link": '<https://untrusted.example/workflows/>; rel="next"; results="true"; cursor="repeated"',
        })

    async with httpx.AsyncClient(base_url="https://sentry.io/", transport=httpx.MockTransport(sentry)) as client:
        assert await spend_sentry.audit_alerts(client, "123") == "SENTRY_ALERT_AUDIT_FAILED"
    assert cursors == [None, "repeated"]
