// Daily job (see vercel.json) that writes one timestamp, so Supabase's free plan
// doesn't pause the project for inactivity. It uses the public anon key and can
// only call touch_keepalive(): it has no access to anyone's transactions.

const TIMEOUT_MS = 20_000

const reply = (status: number, message: string) => Response.json({ message }, { status })

export async function GET(request: Request): Promise<Response> {
  const secret = process.env.CRON_SECRET
  // Vercel sends this header itself when it runs the job
  if (!secret || request.headers.get('authorization') !== `Bearer ${secret}`) {
    return reply(401, 'Unauthorized')
  }

  const url = process.env.VITE_SUPABASE_URL
  const key = process.env.VITE_SUPABASE_ANON_KEY
  if (!url || !key) {
    console.error('keepalive: VITE_SUPABASE_URL or VITE_SUPABASE_ANON_KEY is missing in Vercel')
    return reply(500, 'Missing Supabase configuration')
  }

  // Anything but a 2xx shows up as a failed run in Vercel
  try {
    const response = await fetch(`${url}/rest/v1/rpc/touch_keepalive`, {
      method: 'POST',
      headers: { apikey: key, authorization: `Bearer ${key}`, 'content-type': 'application/json' },
      body: '{}',
      signal: AbortSignal.timeout(TIMEOUT_MS),
    })
    if (!response.ok) {
      console.error('keepalive: Supabase answered', response.status, await response.text())
      return reply(502, `Supabase answered ${response.status}`)
    }
    return reply(200, 'ok')
  } catch (error) {
    console.error('keepalive: could not reach Supabase', error)
    return reply(502, 'Could not reach Supabase')
  }
}
