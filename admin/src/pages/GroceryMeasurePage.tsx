import { useCallback, useState } from 'react'
import { ErrorState, LoadingState } from '../components/AsyncState'
import { PageHeader } from '../components/PageHeader'
import { useAdminApi } from '../context/AdminApiContext'
import { useAdminResource } from '../hooks/useAdminResource'

const listIdPattern = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i

function GroceryMeasureTable({ selection }: { selection: { listId: string } }) {
  const api = useAdminApi()
  const load = useCallback((signal: AbortSignal) => api.groceryMeasure(selection.listId, signal), [api, selection])
  const { data, error, loading, reload } = useAdminResource(load)

  if (loading) return <LoadingState label="Loading weekly activity" />
  if (error) return <ErrorState message={error} onRetry={reload} />
  if (!data?.available) return <p className="state-panel" role="status">Weekly activity is temporarily unavailable.</p>
  if (!data.weeks.length) return <p className="state-panel" role="status">No weeks are available for this list yet.</p>

  return (
    <section className="panel table-scroll" aria-label="Weekly activity">
      <table>
        <thead>
          <tr>
            <th scope="col">Week starting Monday (ChST)</th>
            <th scope="col">Planned</th>
            <th scope="col">Shopped</th>
            <th scope="col">Items checked</th>
            <th scope="col">From meal plans</th>
          </tr>
        </thead>
        <tbody>
          {data.weeks.map((week) => (
            <tr key={week.week_start}>
              <td><time dateTime={week.week_start}>{week.week_start}</time></td>
              <td>{week.planned ? 'Yes' : 'No'}</td>
              <td>{week.shopped ? 'Yes' : 'No'}</td>
              <td>{week.checked_items}</td>
              <td>{week.plan_origin_checked_items}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </section>
  )
}

export function GroceryMeasurePage() {
  const [selection, setSelection] = useState<{ listId: string } | null>(null)
  const [invalidListId, setInvalidListId] = useState(false)

  return (
    <>
      <PageHeader eyebrow="Household activity" title="Planning and shopping"
        description="Weekly meal planning and grocery check-offs for your selected list." />
      <form className="filter-bar" onSubmit={(event) => {
        event.preventDefault()
        const listId = String(new FormData(event.currentTarget).get('listId')).trim()
        const valid = listIdPattern.test(listId)
        setInvalidListId(!valid)
        setSelection(valid ? { listId } : null)
      }}>
        <div className="compact-field compact-field-grow">
          <label htmlFor="measure-list-id">Grocery list ID</label>
          <input id="measure-list-id" name="listId" required autoComplete="off"
            aria-invalid={invalidListId} aria-describedby={invalidListId ? 'measure-list-id-error' : undefined}
            onChange={() => setInvalidListId(false)} />
          {invalidListId && <span id="measure-list-id-error" role="alert">Enter a grocery list ID in UUID format.</span>}
        </div>
        <button className="button button-primary" type="submit">View weeks</button>
      </form>
      {selection && <GroceryMeasureTable key={selection.listId} selection={selection} />}
    </>
  )
}
