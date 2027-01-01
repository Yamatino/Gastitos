import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { GET } from '../../api/keepalive'

const call = (authorization?: string) =>
  GET(new Request('https://app.test/api/keepalive', { headers: authorization ? { authorization } : {} }))

describe('keepalive job', () => {
  const fetchMock = vi.fn()

  beforeEach(() => {
    vi.stubEnv('CRON_SECRET', 'a-long-test-secret')
    vi.stubEnv('VITE_SUPABASE_URL', 'https://abc.supabase.co')
    vi.stubEnv('VITE_SUPABASE_ANON_KEY', 'anon')
    fetchMock.mockReset().mockResolvedValue(new Response(null, { status: 204 }))
    vi.stubGlobal('fetch', fetchMock)
  })
  afterEach(() => {
    vi.unstubAllEnvs()
    vi.unstubAllGlobals()
  })

  it('rejects callers without the secret, and never touches the database for them', async () => {
    expect((await call()).status).toBe(401)
    expect((await call('Bearer wrong')).status).toBe(401)
    expect(fetchMock).not.toHaveBeenCalled()
  })

  it('stays closed when the secret is not configured', async () => {
    vi.stubEnv('CRON_SECRET', '')
    expect((await call('Bearer ')).status).toBe(401)
    expect((await call('Bearer undefined')).status).toBe(401)
  })

  it('writes through touch_keepalive', async () => {
    expect((await call('Bearer a-long-test-secret')).status).toBe(200)
    expect(fetchMock).toHaveBeenCalledWith(
      'https://abc.supabase.co/rest/v1/rpc/touch_keepalive',
      expect.objectContaining({ method: 'POST' })
    )
  })

  it('reports a failed run when Supabase is paused, unreachable or not configured', async () => {
    fetchMock.mockResolvedValueOnce(new Response('paused', { status: 540 }))
    expect((await call('Bearer a-long-test-secret')).status).toBe(502)
    fetchMock.mockRejectedValueOnce(new TypeError('fetch failed'))
    expect((await call('Bearer a-long-test-secret')).status).toBe(502)
    vi.stubEnv('VITE_SUPABASE_URL', '')
    expect((await call('Bearer a-long-test-secret')).status).toBe(500)
  })
})
