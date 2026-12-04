"""Exercise the read-only Sentry alert audit against provider-shaped fixtures."""

import httpx
import pytest

from app.domains.workouts import spend_sentry


def metric(*queries):
    return {"type": "metric_issue", "dataSources": [
        {"queryObj": {"snubaQuery": {"eventTypes": ["error"], "query": query}}}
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
        assert request.url.path.endswith("/detectors/")
        return httpx.Response(200, json=monitors)

    async with httpx.AsyncClient(base_url="https://sentry.io/", transport=httpx.MockTransport(sentry)) as client:
        assert await spend_sentry.audit_alerts(client) == expected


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
        assert await spend_sentry.audit_alerts(client) == "SENTRY_ALERT_AUDIT_FAILED"
    assert cursors == [None, "repeated"]
