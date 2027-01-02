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

  it('saves an import whole, and undoing it brings everything back', async () => {
    await as('authenticated', OTHER)
    const category = await insertId(`INSERT INTO categories (user_id, name) VALUES ('${OTHER}', 'Comida') RETURNING id`)
    const manual = await insertId(
      `INSERT INTO expenses (user_id, description, amount_cents, date) VALUES ('${OTHER}', 'Cena', 1000, '2026-12-01') RETURNING id`
    )
    const bank = await insertId(`INSERT INTO accounts (name, kind) VALUES ('Banco', 'bank') RETURNING id`)
    const sent = await insertId(
      `INSERT INTO expenses (user_id, description, amount_cents, date, account_id, transaction_type)
       VALUES ('${OTHER}', 'A billetera', 900, '2026-12-02', '${bank}', 'transfer') RETURNING id`
    )
    const snapshot = async () => (await db.query(`SELECT to_jsonb(e) - 'updated_at' AS row FROM expenses e ORDER BY id`)).rows
    const before = await snapshot()

    const row = (key: string, over: object) => ({
      description: key, amount_cents: 500, exchange_rate: 1000, usd_amount_cents: 1, category_id: null, date: '2026-12-02',
      transaction_type: 'expense', is_salary: false, statement_text: key, external_key: key, transfer_with: null, ...over,
    })
    const save = async (rows: object[], rowCount = 3) => {
      const payload = {
        account: { id: null, name: 'Billetera', kind: 'wallet', provider: 'mercadopago' }, file_name: 'dic.csv',
        period_start: '2026-12-01', period_end: '2026-12-31', opening_balance_cents: 0, closing_balance_cents: 0, row_count: rowCount, rows,
        matches: [{ expense_id: manual, statement_text: 'Pago Cena', external_key: 'k3' }],
        rules: [{ pattern: 'k1', transaction_type: 'expense', category_id: category }],
      }
      return (await db.query<{ r: { import_id: string; inserted: number; matched: number } }>('SELECT save_import($1) AS r', [payload])).rows[0].r
    }

    // One bad row and nothing at all is saved, not even the account
    await expect(save([row('k1', {}), row('k2', { amount_cents: -500 })])).rejects.toThrow(/check_amount_cents_sign/)
    expect(await snapshot()).toEqual(before)
    expect((await db.query('SELECT * FROM accounts')).rows).toHaveLength(1)

    const saved = await save([
      row('k1', { category_id: category }),
      row('k2', { transaction_type: 'transfer', amount_cents: -900, transfer_with: sent }),
    ])
    expect(saved).toMatchObject({ inserted: 2, matched: 1 })
    const groups = await db.query<{ n: number }>(
      `SELECT count(*)::int AS n FROM expenses WHERE transfer_group_id IS NOT NULL GROUP BY transfer_group_id`
    )
    expect(groups.rows).toEqual([{ n: 2 }])

    // Another user can't undo it
    await as('authenticated', USER)
    await db.query(`SELECT undo_import('${saved.import_id}')`)
    await as('authenticated', OTHER)
    expect((await db.query('SELECT * FROM imports')).rows).toHaveLength(1)
    await db.query(`SELECT undo_import('${saved.import_id}')`)
    expect(await snapshot()).toEqual(before)
    await as('anon', '')
    await expect(db.query(`SELECT undo_import('${saved.import_id}')`)).rejects.toThrow(/permission denied/)
  })

  it('confirms fixed bills and ties refunds while importing', async () => {
    await as('authenticated', USER)
    const addBill = (name: string) =>
      insertId(`INSERT INTO recurring_transactions (description, amount_cents, day_of_month, start_period) VALUES ('${name}', 500, 5, '2026-12') RETURNING id`)
    const [rent, gym] = [await addBill('Alquiler'), await addBill('Gimnasio')]
    // Confirmed on another device while this statement was being reviewed
    await db.exec(`INSERT INTO expenses (user_id, description, amount_cents, date, recurring_id, recurring_period)
      VALUES ('${USER}', 'Gimnasio', 500, '2026-12-05', '${gym}', '2026-12')`)
    await as('authenticated', OTHER)
    const foreign = await addBill('Ajeno')
    await as('authenticated', USER)
    const row = (key: string, cents: number) => ({
      description: key, amount_cents: cents, exchange_rate: 1000, usd_amount_cents: 1, category_id: null, date: '2026-12-05',
      transaction_type: cents < 0 ? 'income' : 'expense', is_salary: false, statement_text: key, external_key: key, transfer_with: null,
    })
    const payload = {
      account: { id: null, name: 'Importada', kind: 'wallet', provider: 'mercadopago' }, file_name: 'dic.csv',
      period_start: '2026-12-01', period_end: '2026-12-31', opening_balance_cents: 0, closing_balance_cents: 0, row_count: 4,
      rows: [row('rent', 500), row('gym', 500), row('other', 500), row('back', -200)], matches: [], rules: [],
      bills: [['rent', rent], ['gym', gym], ['other', foreign]].map(([external_key, recurring_id]) => ({ external_key, recurring_id, period: '2026-12' })),
      refunds: [{ external_key: 'back', payment_key: 'rent' }],
    }
    const { rows } = await db.query<{ r: { import_id: string } }>('SELECT save_import($1) AS r', [payload])
    const saved = await db.query<{ external_key: string; recurring_id: string | null; refunds: string | null }>(
      `SELECT e.external_key, e.recurring_id, paid.external_key AS refunds FROM expenses e LEFT JOIN expenses paid ON paid.id = e.refund_of
       WHERE e.import_id = '${rows[0].r.import_id}' ORDER BY e.external_key`
    )
    expect(saved.rows).toEqual([
      { external_key: 'back', recurring_id: null, refunds: 'rent' },
      { external_key: 'gym', recurring_id: null, refunds: null },
      { external_key: 'other', recurring_id: null, refunds: null },
      { external_key: 'rent', recurring_id: rent, refunds: null },
    ])
    await expect(db.query(`UPDATE expenses SET refund_of = '${rent}' WHERE external_key = 'rent'`)).rejects.toThrow(/check_refund_income/)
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
