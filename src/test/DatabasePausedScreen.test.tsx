import { render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { DatabasePausedScreen } from '../components/DatabasePausedScreen'
import { checkBackend } from '../lib/backendStatus'

vi.mock('../lib/backendStatus', () => ({
  checkBackend: vi.fn(),
  supabaseDashboardUrl: () => 'https://supabase.com/dashboard/project/abc',
}))

describe('DatabasePausedScreen', () => {
  beforeEach(() => vi.mocked(checkBackend).mockReset())

  it('says the data is safe and links to Supabase', () => {
    render(<DatabasePausedScreen confirmed onRecovered={vi.fn()} />)
    expect(screen.getByText(/Tus datos no se borraron/)).toBeInTheDocument()
    expect(screen.getByRole('link', { name: 'Abrir Supabase' })).toHaveAttribute('href', 'https://supabase.com/dashboard/project/abc')
  })

  it('does not claim a pause it could not confirm', () => {
    render(<DatabasePausedScreen confirmed={false} onRecovered={vi.fn()} />)
    expect(screen.getByText(/Puede que esté en pausa/)).toBeInTheDocument()
  })

  it('stays put while it is down and recovers once it answers', async () => {
    const onRecovered = vi.fn()
    render(<DatabasePausedScreen confirmed onRecovered={onRecovered} />)
    vi.mocked(checkBackend).mockResolvedValueOnce('paused')
    await userEvent.click(screen.getByRole('button', { name: 'Reintentar' }))
    expect(await screen.findByText(/Todavía no responde/)).toBeInTheDocument()
    expect(onRecovered).not.toHaveBeenCalled()
    vi.mocked(checkBackend).mockResolvedValueOnce('ok')
    await userEvent.click(screen.getByRole('button', { name: 'Reintentar' }))
    expect(onRecovered).toHaveBeenCalledOnce()
  })
})
