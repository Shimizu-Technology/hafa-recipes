import { render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { MemoryRouter } from 'react-router-dom'
import { describe, expect, it } from 'vitest'
import { AdminRoutes } from './App'
import { AdminApiProvider } from './context/AdminApiContext'
import { mockAdminApi } from './dev/mockApi'

function renderAdmin() {
  return render(
    <MemoryRouter>
      <AdminApiProvider api={mockAdminApi}>
        <AdminRoutes preview />
      </AdminApiProvider>
    </MemoryRouter>,
  )
}

describe('AdminRoutes', () => {
  it('keeps every focused operator area reachable from the primary navigation', async () => {
    const user = userEvent.setup()
    renderAdmin()

    expect(await screen.findByRole('heading', { name: 'What needs attention' })).toBeVisible()
    for (const [link, heading] of [
      ['Reports', 'Reports and appeals'],
      ['Recipes', 'Recipe moderation'],
      ['Planning and shopping', 'Planning and shopping'],
      ['Contributors', 'Contributor moderation'],
      ['Extraction jobs', 'Extraction jobs'],
      ['Deletion cleanup', 'Deletion cleanup'],
      ['Audit history', 'Audit history'],
    ]) {
      await user.click(screen.getByRole('link', { name: link }))
      expect(await screen.findByRole('heading', { name: heading, level: 1 })).toBeVisible()
    }
  })

  it('validates the grocery list ID before showing weekly results', async () => {
    const user = userEvent.setup()
    renderAdmin()
    await user.click(screen.getByRole('link', { name: 'Planning and shopping' }))
    const input = screen.getByLabelText('Grocery list ID')
    await user.type(input, 'invalid-list')
    await user.click(screen.getByRole('button', { name: 'View weeks' }))
    expect(screen.getByRole('alert')).toHaveTextContent('Enter a grocery list ID in UUID format.')
    expect(input).toHaveAttribute('aria-invalid', 'true')

    await user.clear(input)
    await user.type(input, '14544976-e84f-41ab-8efb-70bd50a7cb21')
    await user.click(screen.getByRole('button', { name: 'View weeks' }))
    const row = await screen.findByRole('row', { name: '2026-01-05 Yes Yes 3 2' })
    expect(screen.queryByRole('alert')).not.toBeInTheDocument()
    expect(row).toBeVisible()
  })

  it('prevents blank featured placement and no-op recipe audit events', async () => {
    const user = userEvent.setup()
    renderAdmin()
    await user.click(screen.getByRole('link', { name: 'Recipes' }))

    const recipeRow = await screen.findByRole('row', { name: /Chamorro Red Rice/ })
    await user.click(within(recipeRow).getByRole('button', { name: 'Edit status' }))
    const apply = screen.getByRole('button', { name: 'Apply recipe changes' })
    await user.type(screen.getByLabelText(/Reason/), 'Curating the Discover order')
    expect(apply).toBeDisabled()

    await user.clear(screen.getByLabelText('Featured position'))
    expect(screen.getByLabelText('Featured position')).toHaveAttribute('aria-invalid', 'true')
    expect(apply).toBeDisabled()

    await user.type(screen.getByLabelText('Featured position'), '2')
    expect(screen.getByLabelText('Featured position')).toHaveAttribute('aria-invalid', 'false')
    expect(apply).toBeEnabled()
  })

  it('requires an audited reason before retrying failed deletion cleanup', async () => {
    const user = userEvent.setup()
    renderAdmin()
    await user.click(screen.getByRole('link', { name: 'Deletion cleanup' }))

    const failedRow = await screen.findByRole('row', { name: /StorageCleanupError/ })
    await user.click(within(failedRow).getByRole('button', { name: 'Retry' }))
    const queueRetry = screen.getByRole('button', { name: 'Queue cleanup retry' })
    expect(queueRetry).toBeDisabled()
    await user.type(screen.getByLabelText(/Reason/), 'Provider credentials restored')
    expect(queueRetry).toBeEnabled()
    await user.click(queueRetry)
    expect(await screen.findByText('Deletion cleanup queued for an administrator-approved retry.')).toBeVisible()
  })
})
