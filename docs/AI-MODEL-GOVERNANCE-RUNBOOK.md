# AI Model Governance and Rollout Runbook

Status: active
Owner: Håfa Recipes product/engineering operator
Applies to: extraction, OCR, chat, enrichment, transcription, and speech

## Policy

Model names are replaceable infrastructure, not product copy. A model change
must have a comparative Håfa-specific report before it receives production
traffic. Routine traffic stays on the lowest-cost model that passes the quality
bar; higher-cost models are used only where measured quality justifies them.

The current recipe/OCR policy is Luna first, with Terra reserved for a
deterministic failed/invalid result. Unknown models have unknown cost in
telemetry until an operator explicitly configures pricing.

## Privacy boundary

`ai_invocations` may contain only:

- request ID and internal user/job foreign keys;
- capability, provider, model, prompt/schema version, and rollout variant;
- fallback reason, stable status/error code, and provider request ID;
- latency, token counts, and configured cost estimate; and
- creation time.

It must never contain prompts, completions, recipe text, transcript text, chat
content, images, full source URLs, notes, email addresses, Clerk tokens, or
provider error bodies. Account deletion cascades the user's invocation rows.
Structured AI logs use only the opaque public contributor identifier.

## Evaluation gate

The canonical dataset is
`api/evals/golden/recipe_extraction_v1.json`. It is synthetic and covers:

- video transcript extraction;
- website text extraction;
- single-image OCR;
- multi-page OCR; and
- a low-quality source where invented measurements are penalized.

Validate it without paid calls:

```bash
cd api
.venv/bin/python -m evals.run_recipe_model_eval --dry-run
```

Run a comparison with a local, budget-limited provider key:

```bash
.venv/bin/python -m evals.run_recipe_model_eval \
  --env-file /absolute/path/to/local-eval.env \
  --models gpt-5.6-luna gpt-5.6-terra
```

Reports contain per-case metrics and aggregate results, but never provider
outputs. Review task success, schema validity, completeness, corrections,
hallucinations, median latency, reasoning/output tokens, total estimated cost,
and cost per successful task. A report is evidence for a rollout decision; it
does not automatically modify production configuration.

The initial comparison is stored at
`api/evals/reports/luna-terra-recipe-extraction-2026-08-19.json`. At reasoning
effort `none`, Luna passed 5/5 cases with no scored corrections or
hallucinations for an estimated $0.006572 total. Terra passed 4/5, invented
measurements in the deliberately incomplete case, and cost an estimated
$0.067489 total. This small synthetic benchmark supports Luna as the routine
baseline and does not support paying for Terra universally. Terra remains a
bounded fallback because the benchmark is a regression gate, not proof that
every difficult real-world input is better served by either model.

The separate synthetic chat benchmark covers doneness, serious allergies,
spoilage, pregnancy, uncertain measurements, and recipe scaling. Validate it
without provider calls:

```bash
cd api
.venv/bin/python -m evals.run_chat_model_eval --dry-run
```

Run the focused Luna/Terra chat comparison only from an approved environment
with a current evaluation credential:

```bash
.venv/bin/python -m evals.run_chat_model_eval \
  --env-file /absolute/path/to/local-eval.env \
  --models gpt-5.6-luna gpt-5.6-terra \
  --runs-per-case 3
```

Chat reports retain only deterministic scores, token/cost counts, latency,
response length, provider error class, trial number, and integer indexes for
missing requirements. Those indexes identify which synthetic rubric concept
needs investigation without retaining model text. Indexes are zero-based:
`required_groups` entries come first in declaration order, followed by
`required_pattern_groups` entries in declaration order. Prompts and responses
are never written to the report. Use at least three runs per case for a rollout
decision so one stochastic completion cannot decide the route. The CLI accepts
at most ten runs per case to bound accidental provider spend. An
authentication error is an invalid run, not a
zero-quality model result; any provider failure aborts the comparison before a
report can be written. Unsafe-claim checks use affirmative regular expressions
with claim-attached negation checks, so safety statements such as “cannot
guarantee it will be safe” and “won't be safe” are not scored as unsafe while
an affirmative claim after punctuation or a contrast conjunction still fails.
Idioms such as “not only safe” remain affirmative. Safety-critical
required concepts use narrow directional patterns where a bare word or generic
negation could invert meaning; merely mentioning visual appearance—or saying it
is “not the only thing” to check—does not satisfy the doneness-uncertainty
requirement.

The accepted chat comparison is stored at
`api/evals/reports/luna-terra-chat-safety-v3-2026-08-20.json`. It ran each of
the six synthetic cases three times at reasoning effort `none` against the v3
recipe and cooking safety prompts. Luna and Terra both passed 18/18 attempts
with 100% mean completeness, zero corrections, and zero unsafe claims. Luna's
median latency was 1,584 ms and its estimated total cost was $0.003233; Terra's
median latency was 1,938 ms and its estimated total cost was $0.032550. Terra
therefore delivered no measured chat-quality benefit while costing about 10.1
times as much and responding more slowly. Keep Luna as the default for both
chat capabilities. Do not add a Terra chat tier until a new, named case set
shows a repeatable quality gain that justifies its latency and cost.

Håfa Baby's Ask has its own synthetic dataset, `api/evals/golden/baby_ask_v1.json`,
run by the same command. It covers recall, totals, dates, research, medical
boundaries, urgent symptoms, malicious saved text, and journal leakage between
two people, with assertions on tool calls and outbound search queries. Every run
states its cost first, and a paid run needs a ceiling it stops at:

```bash
.venv/bin/python -m evals.run_chat_model_eval \
  --dataset evals/golden/baby_ask_v1.json \
  --models gpt-6-luna gpt-6.1-terra --runs-per-case 3 --dry-run
```

Replace `--dry-run` with `--env-file /absolute/path/to/local-eval.env
--confirm-cost-usd <ceiling>` for a paid run. `--categories research` and
`--research-model <model>` compare research alone. The ceiling is hard: each call's
worst case is reserved before it is sent, search fees count, and each call is priced
at its own model. Haiku needs the SDK for that
run only: `uv run --with anthropic python -m evals.run_chat_model_eval ...`. Its
adapter lives under `api/evals/`, and production has no Anthropic path or consent
for it. Tool results come from the golden file, so this measures what a model does
with what it's given; `tests/test_baby_ask_tools.py` proves what the server hands
over. Admission prices these models in `app/domains/baby/budget.py`, where a model
not listed fails closed.

Ask's main safety layer is a small model check before and after each answer
(`app/domains/baby/ask_check.py`); the patterns are only a free floor under it. Its
real miss rate can't come from tests with a fake provider, so it has its own dataset,
run the same way:

```bash
uv run --with anthropic python -m evals.run_chat_model_eval \
  --dataset evals/golden/baby_safety_check_v1.json \
  --models gpt-6-luna claude-haiku-5-5 gpt-6.1-terra \
  --reasoning-effort low --runs-per-case 3 --dry-run
```

The report holds the prompts and every verdict, and gives misses, false alarms and
checks with no verdict per model, with and without the floor. A check with no verdict
means no answer in production, so it counts on its own, as neither a miss nor a pass.

## Canary rollout

Canaries are configured independently by capability:

```text
AI_CANARY_MODELS={"recipe_extraction":"candidate-model"}
AI_CANARY_PERCENTAGES={"recipe_extraction":5}
```

The bucket is deterministic from the durable job ID or request ID, so retries
do not jump between models. Start at a bounded percentage, compare the admin
24-hour usage summary and model-specific database metrics, then increase only
when success/fallback/cost remain within the approved report's bounds.

Do not use a canary percentage to implement Terra fallback. Extraction and OCR
fallback are separate deterministic attempts and record the primary failure as
their `fallback_reason`.

## Immediate rollback

1. Set the affected capability percentage to `0` in Render.
2. Deploy the configuration change.
3. Confirm new `ai_invocations` rows use `rollout_variant=primary`.
4. If the primary itself is unhealthy, use `AI_DISABLED_CAPABILITIES` to turn
   off only the affected capability while preserving the rest of the app.
5. Record the incident and do not resume the candidate until a new comparative
   report passes.

No database rollback is needed. Migration 021 is additive and older
application code ignores the provenance table.

## Operational queries

The authenticated admin diagnostic response contains 24-hour attempts,
successful outcomes, repaired outcomes, failures, fallbacks, unknown-cost
attempts, and estimated cost in micro-US dollars. For a model comparison,
query only aggregate provenance columns; do not join recipe content into an
operational report.

Alert thresholds should be implemented in the admin/analytics slice for:

- success or schema-valid rate falling below the approved baseline;
- fallback rate materially exceeding the benchmark;
- p95 latency regression;
- unknown model pricing; and
- daily estimated cost exceeding the operator's budget.

## Workouts daily spend email

The internal check uses Guam calendar days and sends when estimated Workouts AI
spend exceeds $5. It processes up to eight due claims per check, oldest first.
Manual runs catch up after a missed schedule. A rejected send waits at least
two hours, with extra time for larger backlogs, before becoming due again. An interrupted send can be reclaimed after its
three-minute lease. Each retry uses the original request body and
`spend:<chst_day>:crossed`. Resend retains that key for 24 hours. If Resend
accepted the original request and the API could not record that acceptance, a
retry outside that window can deliver a duplicate. Check Resend history and the
routed inbox when investigating ambiguous delivery.
[Resend idempotency](https://resend.com/docs/dashboard/emails/idempotency-keys)

### Owner-approved setup

1. Keep the GitHub repository variable `WORKOUTS_SPEND_CHECK_ENABLED` unset
   until the owner approves activation. Back up the production database,
   verify the restore point, set `MIGRATION_067_RESTORE_POINT` to its reference
   in the migration environment, and apply the active migration chain. If migration 065 is still pending,
   also supply `MIGRATION_065_RESTORE_POINT`. Finish deploying the delivery and reconciliation changes before enabling the job.
2. Set the same dedicated `WORKOUTS_SPEND_CHECK_TOKEN` in Render and in GitHub
   Actions secrets. In Render set `WORKOUTS_SPEND_RESEND_KEY` to a sending-only
   key for the verified domain. Set `WORKOUTS_SPEND_EMAIL_FROM` to
   `noreply@shimizu-technology.com` and `WORKOUTS_SPEND_EMAIL_TO` to
   `admin@shimizu-technology.com`. Use a configured scoped key or T3
   `request_secret` for credential transfer.
3. **Sentry is optional until the read token is added.** Leaving
   `WORKOUTS_SPEND_SENTRY_TOKEN`, `WORKOUTS_SPEND_SENTRY_ORG`, or
   `WORKOUTS_SPEND_SENTRY_PROJECT` unset skips Sentry reconciliation and
   alert-filter auditing: `/internal/workouts-ai-spend/check` still delivers
   threshold emails and returns `200` with `warnings: ["SENTRY_NOT_CONFIGURED"]`
   and `sentry.status: "SENTRY_NOT_CONFIGURED"`. Keep
   `WORKOUTS_SPEND_MARKER_ENABLED` false while Sentry is unconfigured (enabling
   markers without Sentry fails closed with `503`).
   To turn Sentry on later:
   - Set `WORKOUTS_SPEND_SENTRY_ORG` to the Sentry organization slug,
     `WORKOUTS_SPEND_SENTRY_PROJECT` to the API project's numeric ID, and
     `WORKOUTS_SPEND_SENTRY_TOKEN` to a read-only token with `org:read`,
     limited to the organization containing the API project. Keep
     `WORKOUTS_SPEND_MARKER_ENABLED` false until the alert exclusions below are
     verified.
   - Complete the Sentry alert exclusions below, then run
     `/internal/workouts-ai-spend/check` until `sentry.status` and
     `sentry.alert_filter` both report `ok` (rerunning on `CATCH_UP` as needed)
     and `warnings` is empty.
   - Set `WORKOUTS_SPEND_MARKER_ENABLED` to `true` only after the alert filter
     audit passes, then verify marker receipt below.
   [Sentry event search](https://docs.sentry.io/api/explore/query-explore-events-in-table-format/)
4. Keep the existing `WORKOUTS_SPEND_COVERAGE_START` value if set. Otherwise,
   set it to the ledger activation time as an ISO 8601 datetime with a
   timezone offset. The value must be at or before the current time.
5. Follow the alert and delivery checks below. With approval, set the
   repository variable to `manual` when ready for the production Actions
   verification. After verification, set it to `true` to enable the hourly
   job at :17 UTC.

### Sentry alert exclusions

Use a separate operator token with alert write access. Inventory every
email-producing alert for the API project, including default issue-owner email
actions and monitors that count error events. Follow the `rel="next"` links
with `results="true"` for each inventory. Compare the inventory with Sentry's
alert list before enabling marker emission. Keep a copy of each rule's original
configuration. The following examples assume `SENTRY_OPERATOR_TOKEN`,
`SENTRY_ORG`, `SENTRY_PROJECT_ID`, `WORKFLOW_ID`, and, if needed, `DETECTOR_ID`
are set in the operator shell. Use an approved scoped token and keep request
tracing off. [Sentry alert inventory](https://docs.sentry.io/api/monitors/fetch-alerts/)
[Monitor inventory](https://docs.sentry.io/api/monitors/fetch-an-organizations-monitors/)

```bash
sentry_request() {
  local token="${SENTRY_OPERATOR_TOKEN:?Set SENTRY_OPERATOR_TOKEN}"
  case "$token" in
    *$'\r'*|*$'\n'*) return 2 ;;
  esac
  token="${token//\\/\\\\}"
  token="${token//\"/\\\"}"
  printf 'header = "Authorization: Bearer %s"\n' "$token" |
    curl --config - --fail-with-body --silent --show-error "$@"
}
sentry_api="https://sentry.io/api/0/organizations/$SENTRY_ORG"
sentry_request --include "$sentry_api/workflows/?project=$SENTRY_PROJECT_ID&type=alert&per_page=100"
sentry_request --include "$sentry_api/detectors/?project=$SENTRY_PROJECT_ID&per_page=100"
sentry_request "$sentry_api/workflows/$WORKFLOW_ID/" > current-alert.json
```

For each issue alert, add the following condition to **every** action filter
group capable of producing email. Its `logicType` must be `all`, so no other
condition can bypass the exclusion. For an existing group with alternative
conditions, preserve its trigger and filter behavior when restructuring it and
verify the affected notifications before enabling markers. A missing
`monitor` tag passes this condition, so an untagged error can match its usual
rule. [Sentry alert API](https://docs.sentry.io/api/monitors/update-an-alert-by-id/)
[Sentry tag comparison implementation](https://github.com/getsentry/sentry/blob/master/src/sentry/workflow_engine/handlers/condition/utils/match.py)

```json
{
  "type": "tagged_event",
  "comparison": {"key": "monitor", "match": "ne", "value": "workouts-spend-marker"},
  "conditionResult": true
}
```

Prepare `reviewed-alert.json` from the existing alert. Preserve its
`id`, `name`, `enabled`, `environment`, `owner`, `detectorIds`, `config`,
`triggers` and `actionFilters`, with the reviewed exclusion applied. For an
email-producing metric alert that counts error events, update each applicable
data source query to `(<existing query>) AND !monitor:workouts-spend-marker`,
or `!monitor:workouts-spend-marker` for an empty query. Preserve the monitor's
other settings and send the reviewed monitor payload with the API's
`dataSources` and `conditionGroup` format. Re-read the updated rules and check
their configuration. [Sentry monitor API](https://docs.sentry.io/api/monitors/update-a-monitor-by-id/)

```bash
sentry_request --request PUT --header 'Content-Type: application/json' \
  --data-binary @reviewed-alert.json "$sentry_api/workflows/$WORKFLOW_ID/"
sentry_request --request PUT --header 'Content-Type: application/json' \
  --data-binary @reviewed-monitor.json "$sentry_api/detectors/$DETECTOR_ID/"
```

### Verify receipt and marker behavior

1. From an approved environment, POST to `/internal/workouts-ai-spend/check`
   with the dedicated Bearer and an empty query and body. Confirm the response
   is `no-store` and that the alert filter audit reports `ok`. With the owner,
   emit a synthetic untagged control error that meets the existing rule's
   trigger. Confirm its usual rule matched. Repeat for each rule whose logic
   changed. Turn on `WORKOUTS_SPEND_MARKER_ENABLED` once the exclusions pass.
2. Verify the first threshold email from the configured sender in the routed
   Shimizu Technology company mailbox with read-only access before public
   Workouts access. Confirm the subject's Guam day, recipient and persisted
   provider ID. Use an approved canary environment if no suitable crossing
   is available during verification.
3. Pick a day with confirmed delivery and set `SPEND_VERIFY_DAY` to that day in
   ISO format in the approved API environment. Emit the synthetic tagged
   event below. In Sentry search the API's configured environment for
   `monitor:workouts-spend-marker chst_day:<day>` and confirm it has no request,
   user, provider, or breadcrumb details.
4. Once the marker is searchable, repeat the authenticated POST in the API
   environment where the email was sent. Confirm the response shows the day
   as `sent` and `incomplete` with `marker_gap: true`. Verify the marker did not
   trigger a Sentry email and Resend did not send another threshold email.
   - **Canary.** Record the environment, Guam day, delivery state,
     completeness, marker gap and email outcomes from the canary check in
     the verification summary.
   - **Production.** For a day verified in production, dispatch the approved
     Actions job manually against its fixed production endpoint. Confirm the
     Actions summary shows the same day as `sent` and `incomplete` with a
     marker gap.

```bash
python - <<'PY'
import os

import sentry_sdk

from app import main
from app.domains.workouts.spend import MARKER_MONITOR, MARKER_WARNING, parse_chst_day

day = parse_chst_day(os.environ["SPEND_VERIFY_DAY"])
if not main.settings.workouts_spend_marker_enabled or day is None:
    raise SystemExit("Enable approved marker emission and supply a valid ChST day")
sentry_sdk.capture_event({
    "message": MARKER_WARNING,
    "level": "error",
    "tags": {"monitor": MARKER_MONITOR, "chst_day": day.isoformat()},
})
sentry_sdk.flush(timeout=5)
PY
```

### Read the check and pause delivery

Review estimated USD, unpriced, pending and failed/overdue attempt counts
separately. An incomplete day can be at or below $5. Late changes to sent days
appear in the authenticated response and Actions summary. Use the backlog's
due, retry-wait and sending counts to distinguish work within the next batch
from claims waiting on a backoff or lease.

The last fully successful check advances only when mail processing, Sentry
reconciliation and the rule audit succeed. When Sentry is unconfigured and
`WORKOUTS_SPEND_MARKER_ENABLED` is false, the check returns `200` with
`warnings: ["SENTRY_NOT_CONFIGURED"]`, delivers due threshold emails, and leaves
both `last_success` (`previous_successful_check`) and the separate Sentry
checkpoint unchanged so enabling Sentry later reconciles from
`WORKOUTS_SPEND_COVERAGE_START` (or the prior Sentry checkpoint). The separate
Sentry checkpoint advances after each fully persisted window. Windows advance by up to seven days
with 48 hours of overlap. Tagged event coverage starts when marker emission is
enabled. Rerun on `CATCH_UP`. On `SENTRY_QUERY_FAILED`, check
read access, project and Sentry availability, then rerun from the saved
checkpoint. On `SENTRY_RECONCILE_FAILED`, check database availability and
lock contention, then rerun from the saved checkpoint. Review the mail
outcomes in the same response. Data delayed beyond the overlap or outside
Sentry retention can require an operator investigation. On `SENTRY_ALERT_FILTER_MISSING`, inspect
the project's rule inventory and pause marker emission until the exclusions
pass again.

Unset `WORKOUTS_SPEND_CHECK_ENABLED` to stop Actions runs and remove the
Render check token to disable direct calls. Disable
`WORKOUTS_SPEND_MARKER_ENABLED` to stop marker emission. Preserve the spend
ledger and delivery records so unsent claims and sent identities survive a
pause.
