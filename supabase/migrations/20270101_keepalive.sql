-- ============================================
-- Keep-alive for Supabase's free plan, which pauses a project after about a
-- week without database activity. A daily Vercel job (api/keepalive.ts) calls
-- touch_keepalive(), a real write that touches nothing else.
--
-- The table has RLS on and no policies, so it can't be read or written through
-- the API. The function is the only way in, and all it can do is set this one
-- timestamp, so it's safe to call with the public anon key.
-- ============================================

CREATE TABLE IF NOT EXISTS public.keepalive (
    id SMALLINT PRIMARY KEY DEFAULT 1 CHECK (id = 1),
    last_ping TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

ALTER TABLE public.keepalive ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.keepalive FROM anon, authenticated;

CREATE OR REPLACE FUNCTION public.touch_keepalive()
RETURNS VOID
LANGUAGE sql
SECURITY DEFINER
SET search_path = ''
AS $$
    INSERT INTO public.keepalive (id, last_ping) VALUES (1, NOW())
    ON CONFLICT (id) DO UPDATE SET last_ping = EXCLUDED.last_ping;
$$;

REVOKE ALL ON FUNCTION public.touch_keepalive() FROM PUBLIC, authenticated;
GRANT EXECUTE ON FUNCTION public.touch_keepalive() TO anon;
