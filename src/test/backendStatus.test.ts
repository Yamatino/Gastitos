import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { checkBackend, supabaseDashboardUrl } from '../lib/backendStatus'

const URL = 'https://abc.supabase.co'

describe('checkBackend', () => {
  const fetchMock = vi.fn()
  beforeEach(() => {
    fetchMock.mockReset()
    vi.stubGlobal('fetch', fetchMock)
  })
  afterEach(() => {
    vi.unstubAllGlobals()
    vi.restoreAllMocks()
  })

  it('is ok when Supabase answers that a key is missing', async () => {
    fetchMock.mockResolvedValue(new Response('{}', { status: 401 }))
    expect(await checkBackend(URL)).toBe('ok')
  })

  it('recognizes the paused status', async () => {
    fetchMock.mockResolvedValue(new Response('', { status: 540 }))
    expect(await checkBackend(URL)).toBe('paused')
  })

  it('is unreachable on other server errors', async () => {
    fetchMock.mockResolvedValue(new Response('', { status: 503 }))
    expect(await checkBackend(URL)).toBe('unreachable')
  })

  it('is unreachable when only Supabase fails, and offline when everything does', async () => {
    fetchMock.mockRejectedValueOnce(new TypeError('Failed to fetch')).mockResolvedValueOnce(new Response('{}'))
    expect(await checkBackend(URL)).toBe('unreachable')
    fetchMock.mockRejectedValue(new TypeError('Failed to fetch'))
    expect(await checkBackend(URL)).toBe('offline')
  })

  it('does not blame Supabase when the device says it is offline', async () => {
    vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(false)
    fetchMock.mockRejectedValue(new TypeError('Failed to fetch'))
    expect(await checkBackend(URL)).toBe('offline')
    expect(fetchMock).toHaveBeenCalledTimes(1)
  })
})

describe('supabaseDashboardUrl', () => {
  it('links to the project, or to the list for other hosts', () => {
    expect(supabaseDashboardUrl(URL)).toBe('https://supabase.com/dashboard/project/abc')
    expect(supabaseDashboardUrl('http://127.0.0.1:54321')).toBe('https://supabase.com/dashboard/projects')
  })
})
