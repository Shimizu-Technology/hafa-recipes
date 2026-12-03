# Care logs and sync

Parents can log care from the dock, including at night or while the API is
unreachable, then see the same records on both phones.

## Sub-features

- `diaper-smoke` saves one diaper and reopens it in Care history.
- `care-session` covers backdated and running feeds, bottle, and sleep.
- `care-offline` queues diapers while the API is stopped and uploads on return.
- `care-family` checks Today counts and Care history as another parent.

## How to get to it (user POV)

- Today or Tracker → Day → **Diaper**, **Breastfeed**, **Bottle**, or **Sleep**.
- Today or Tracker → **Care history** for saved items and their detail.
- Open a different day in Tracker for past logs.

## Driving it with agent-device

Preconditions: A synthetic newborn profile and passing Doctor. For J1a.2 use a
child with no earlier breast feeds. For J1a.3 both synthetic parents must have
joined the same family.

- **Online diaper smoke.** From Today, run
  `"$DEVICE" press 'label="Diaper"'`, then `"$DEVICE" press 'label="Pee"'`.
  The type tap saves. Open **Care history** and the new **Pee** entry. Confirm
  its time and the child, and verify exactly one active wet diaper for that
  child after sync. Set `CHILD_ID` from the profile you created and `SINCE` to
  the minute before the tap (UTC).

  ```bash
  # Variables are interpolated only in SQL read from stdin, not in -c.
  psql -Xw -v ON_ERROR_STOP=1 -v child="$CHILD_ID" -v since="$SINCE" <<'SQL'
  SELECT count(*) AS wet_diapers, min(occurred_at), max(occurred_at)
  FROM baby_records WHERE kind = 'diaper' AND deleted_at IS NULL
    AND data->>'type' = 'wet' AND child_id = :'child' AND occurred_at >= :'since';
  SQL
  ```

- **Sessions.** Tap **Breastfeed**, use **1 hour ago**, select a side, and leave
  it running. Tap **Still feeding?**, use **It ended at …**, and save an end
  about 20 minutes after start. Start a feed now, switch sides and stop it.
  Save a bottle and a feed begun 40 minutes earlier. Start and end a sleep.
  Reopen the day in Tracker and check each saved time and duration.
- **Offline diapers.** Match `API_PID` to the run's listener and lifecycle
  claim. Run `kill -TERM "$API_PID"`, `wait "$API_PID" || true`, and release
  that process claim. Confirm `curl --max-time 3 -fsS
  "http://127.0.0.1:$API_PORT/up"` fails to connect. Keep Metro running. On
  Today open **Diaper**, tap **Poo**, then choose **Yellow** and **Seedy** when
  supported by the target build. Log a second **Poo** and choose **Other** with
  the texture text `mucusy`. Confirm the phone shows the pending entries and
  the run database has neither write. Run `start_api` and Doctor, prompt a sync
  by returning the app to the foreground, and check both rows, timestamps, and
  metadata in Tracker and the database.
- **Second parent.** On the other device, check Today's counts and open
  **Care history**. Confirm the same entries without duplicates and open the
  two diapers to check the color and texture, including **Other: mucusy**.

## Gotchas

- Simulator airplane mode does not prove the API stopped. The connection
  failure and the absent rows before restart establish the offline boundary.
- On a small screen, scroll the visible content above the dock before tapping
  a row. Confirm the actual screen change after a press.
- If texture or a planned time preset is absent, record the missing feature on
  the tested build. Color-only acceptance requires an explicit gate scope.
