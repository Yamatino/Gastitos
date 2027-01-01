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

  const insertId = async (sql: string) => (await db.query<{ id: string }>(sql)).rows[0].id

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

  it('skips movements already imported, and keeps them when the import record goes', async () => {
    await as('authenticated', USER)
    const account = await insertId(`INSERT INTO accounts (name, kind) VALUES ('Banco', 'bank') RETURNING id`)
    const batch = await insertId(
      `INSERT INTO imports (account_id, file_name, period_start, period_end, row_count, imported_count)
       VALUES ('${account}', 'dic.csv', '2026-12-01', '2026-12-31', 1, 1) RETURNING id`
    )
    const importRow = `INSERT INTO expenses (user_id, description, amount_cents, date, account_id, import_id, external_key)
      VALUES ('${USER}', 'Kiosco', 5000, '2026-12-03', '${account}', '${batch}', 'ref-1')`
    await db.query(importRow)
    await expect(db.query(importRow)).rejects.toThrow(/expenses_account_external_key/)
    // The form the API uses to skip them
    await db.query(`${importRow} ON CONFLICT (account_id, external_key) DO NOTHING`)
    await expect(db.query(`DELETE FROM accounts WHERE id = '${account}'`)).rejects.toThrow(/foreign key/)
    await db.query(`DELETE FROM imports WHERE id = '${batch}'`)
    const { rows } = await db.query(`SELECT account_id, import_id FROM expenses WHERE external_key = 'ref-1'`)
    expect(rows).toEqual([{ account_id: account, import_id: null }])
  })

  it("does not let a row point at another user's account or category", async () => {
    await as('authenticated', USER)
    const account = await insertId(`INSERT INTO accounts (name, kind) VALUES ('Billetera', 'wallet') RETURNING id`)
    const category = await insertId(`INSERT INTO categories (user_id, name) VALUES ('${USER}', 'Bar') RETURNING id`)
    await as('authenticated', OTHER)
    expect((await db.query('SELECT * FROM accounts')).rows).toHaveLength(0)
    await expect(
      db.query(`INSERT INTO expenses (user_id, description, amount_cents, date, account_id) VALUES ('${OTHER}', 'x', 1, '2026-12-01', '${account}')`)
    ).rejects.toThrow(/foreign key/)
    await expect(
      db.query(`INSERT INTO category_rules (pattern, category_id) VALUES ('bar', '${category}')`)
    ).rejects.toThrow(/foreign key/)
    await as('anon', '')
    await expect(db.query('SELECT * FROM accounts')).rejects.toThrow(/permission denied/)
  })

  it('accepts transfers in both directions, and links only transfers', async () => {
    await as('authenticated', USER)
    const add = (type: string, cents: number, group: string) =>
      db.query(`INSERT INTO expenses (user_id, description, amount_cents, date, transaction_type, transfer_group_id)
        VALUES ('${USER}', 'Entre cuentas', ${cents}, '2026-12-05', '${type}', ${group})`)
    await add('transfer', 5000, `'${OTHER}'`)
    await add('transfer', -5000, `'${OTHER}'`)
    await expect(add('expense', 5000, `'${OTHER}'`)).rejects.toThrow(/check_transfer_group/)
    await expect(add('expense', -5000, 'NULL')).rejects.toThrow(/check_amount_cents_sign/)
    await expect(add('income', 5000, 'NULL')).rejects.toThrow(/check_amount_cents_sign/)
  })

  it('remembers a category per merchant, and forgets it with the category', async () => {
    await as('authenticated', USER)
    const category = await insertId(`INSERT INTO categories (user_id, name) VALUES ('${USER}', 'Café') RETURNING id`)
    const rule = `INSERT INTO category_rules (pattern, category_id) VALUES ('pago café', '${category}')`
    await db.query(rule)
    await expect(db.query(rule)).rejects.toThrow(/duplicate key/)
    await expect(db.query(`INSERT INTO category_rules (pattern) VALUES ('sin categoría')`)).rejects.toThrow(/check constraint/)
    await db.query(`DELETE FROM categories WHERE id = '${category}'`)
    expect((await db.query('SELECT * FROM category_rules')).rows).toHaveLength(0)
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
