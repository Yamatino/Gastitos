// @vitest-environment node
// Runs supabase/schema.sql on a real (in-memory) Postgres, so it can't silently
// stop working for a new project again.
import { readFileSync } from 'node:fs'
import { PGlite } from '@electric-sql/pglite'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'

const USER = '00000000-0000-4000-8000-000000000001'
const OTHER = '00000000-0000-4000-8000-000000000002'

// The parts of Supabase the schema relies on
const SUPABASE_STUB = `
  CREATE ROLE anon; CREATE ROLE authenticated;
  ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT ALL ON TABLES TO anon, authenticated;
  ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT ALL ON FUNCTIONS TO anon, authenticated;
  CREATE SCHEMA auth; GRANT USAGE ON SCHEMA auth TO anon, authenticated;
  CREATE TABLE auth.users (id UUID PRIMARY KEY);
  CREATE FUNCTION auth.uid() RETURNS UUID LANGUAGE sql AS $$ SELECT NULLIF(current_setting('test.uid', true), '')::uuid $$;
`

describe('supabase/schema.sql', () => {
  let db: PGlite
  const as = async (role: string, uid: string) => {
    await db.exec(`RESET ROLE; SELECT set_config('test.uid', '${uid}', false); SET ROLE ${role};`)
  }

  beforeAll(async () => {
    db = new PGlite()
    await db.exec(SUPABASE_STUB)
    await db.exec(readFileSync('supabase/schema.sql', 'utf8'))
    await db.exec(`INSERT INTO auth.users VALUES ('${USER}'), ('${OTHER}')`)
  }, 30_000)
  afterAll(() => db.close())

  it('keeps each user to their own rows', async () => {
    await as('authenticated', USER)
    await db.exec(`INSERT INTO expenses (user_id, description, amount_cents, date) VALUES ('${USER}', 'Pan', 150050, '2026-12-01')`)
    expect((await db.query('SELECT * FROM expenses')).rows).toHaveLength(1)
    await as('authenticated', OTHER)
    expect((await db.query('SELECT * FROM expenses')).rows).toHaveLength(0)
    await as('anon', '')
    expect((await db.query('SELECT * FROM expenses')).rows).toHaveLength(0)
  })

  it('creates installments that add up to the purchase', async () => {
    await as('authenticated', USER)
    const { rows } = await db.query<{ id: string }>(`INSERT INTO categories (user_id, name) VALUES ('${USER}', 'Hogar') RETURNING id`)
    await db.query(`SELECT create_installments('${USER}', 'TV', 100000, 'ARS', 1500, 66, '${rows[0].id}', 3, '2026-11-05', 10)`)
    const plan = await db.query<{ date: string; amount: number }>(
      `SELECT date::text, amount_cents::int AS amount FROM expenses WHERE is_installment ORDER BY date`
    )
    expect(plan.rows.map((r) => r.date)).toEqual(['2026-11-10', '2026-12-10', '2027-01-10'])
    expect(plan.rows.reduce((sum, r) => sum + r.amount, 0)).toBe(100000)
  })

  it('lets the keep-alive job write its timestamp and nothing else', async () => {
    await as('anon', '')
    await db.query('SELECT touch_keepalive()')
    await db.query('SELECT touch_keepalive()')
    await expect(db.query('SELECT * FROM keepalive')).rejects.toThrow(/permission denied/)
    await expect(db.query(`UPDATE keepalive SET last_ping = NOW()`)).rejects.toThrow(/permission denied/)
    await as('authenticated', USER)
    await expect(db.query('SELECT touch_keepalive()')).rejects.toThrow(/permission denied/)
    await db.exec('RESET ROLE')
    expect((await db.query('SELECT * FROM keepalive')).rows).toHaveLength(1)
  })
})
