// Tells a paused database apart from a missing internet connection. Supabase's
// free plan pauses projects after about a week without activity; the data is
// kept, but every request fails until the project is resumed by hand.

/**
 * - paused: Supabase says so (HTTP 540)
 * - unreachable: internet works but Supabase doesn't answer, so it's probably paused
 * - offline: no internet, or we can't tell
 */
export type BackendStatus = 'ok' | 'paused' | 'unreachable' | 'offline'

const PAUSED_STATUS = 540
const TIMEOUT_MS = 8000

export async function checkBackend(supabaseUrl: string = import.meta.env.VITE_SUPABASE_URL): Promise<BackendStatus> {
  try {
    // No API key on purpose. Sending it makes the browser ask permission first (a CORS
    // preflight), which a paused project also answers with 540, hiding the status from
    // us. Without it a running project answers 401, which is enough to know it's up.
    const response = await fetch(`${supabaseUrl}/auth/v1/health`, {
      cache: 'no-store',
      signal: AbortSignal.timeout(TIMEOUT_MS),
    })
    if (response.status === PAUSED_STATUS) return 'paused'
    return response.status >= 500 ? 'unreachable' : 'ok'
  } catch {
    // The browser hides why it failed, so check whether our own site still loads
    return (await hasInternet()) ? 'unreachable' : 'offline'
  }
}

async function hasInternet(): Promise<boolean> {
  if (!navigator.onLine) return false
  try {
    const response = await fetch(`/manifest.webmanifest?check=${Date.now()}`, {
      cache: 'no-store',
      signal: AbortSignal.timeout(TIMEOUT_MS),
    })
    return response.ok
  } catch {
    return false
  }
}

/** The project's page in the Supabase dashboard, where a paused project is resumed. */
export function supabaseDashboardUrl(supabaseUrl: string = import.meta.env.VITE_SUPABASE_URL): string {
  const ref = /^https:\/\/([a-z0-9]+)\.supabase\.co/.exec(supabaseUrl ?? '')?.[1]
  return ref ? `https://supabase.com/dashboard/project/${ref}` : 'https://supabase.com/dashboard/projects'
}
