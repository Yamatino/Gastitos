import { describe, expect, it } from 'vitest'
import { buildImportPayload, buildImportPlan, weekdaysApart, type Decision } from '../lib/importPlan'
import type { RecurringTransaction } from '../lib/recurring'
import type { Movement, Statement } from '../lib/statements'
import type { Category, CategoryRule, Expense } from '../services/supabase'

const movement = (over: Partial<Movement>): Movement => ({
  key: 'k1', date: '2026-12-09', text: 'Pago Cafe Luna', name: 'Cafe Luna', kind: 'purchase', cents: -500000, ...over,
})
const statementOf = (...movements: Movement[]): Statement => ({
  provider: 'mercadopago', movements, periodStart: '2026-12-01', periodEnd: '2026-12-31', openingCents: 0, closingCents: 0, balanced: true,
})
const expense = (over: Partial<Expense>): Expense => ({
  id: 'e1', user_id: 'u', description: 'Algo', amount_cents: 500000, currency: 'ARS', exchange_rate: 1000, usd_amount_cents: 500,
  category_id: 'c1', payment_method: 'debit', is_installment: false, installment_group_id: null, installment_number: null,
  total_installments: null, installment_amount_cents: null, date: '2026-12-09', status: 'paid', created_at: '', updated_at: '',
  transaction_type: 'expense', is_salary: false, ...over,
})
const categories = [{ id: 'c1', name: 'Salidas' }, { id: 'c2', name: 'Hogar' }] as Category[]
const planFor = (movements: Movement[], expenses: Expense[] = [], rules: CategoryRule[] = [], ownerName?: string) =>
  buildImportPlan({ statement: statementOf(...movements), accountId: 'mp', expenses, categories, rules, ownerName })
const payloadFor = (movements: Movement[], expenses: Expense[] = [], choices: [string, Decision][] = [], remember: string[] = [], notManual: string[] = []) => {
  const statement = statementOf(...movements)
  return buildImportPayload({
    account: { id: 'mp' }, fileName: 'dic.csv', statement, plan: planFor(movements, expenses), decisions: new Map(choices),
    notManual: new Set(notManual), notBill: new Set(), remember: new Set(remember), rateFor: () => 1000,
  })
}

it('counts only weekdays between two dates, in either order', () => {
  expect(weekdaysApart('2026-12-05', '2026-12-09')).toBe(3) // Saturday to Wednesday
  expect(weekdaysApart('2026-12-09', '2026-12-05')).toBe(3)
  expect(weekdaysApart('2026-12-05', '2026-12-06')).toBe(0)
})

describe('entries made by hand', () => {
  const manualOf = (m: Partial<Movement>, e: Partial<Expense>) => planFor([movement(m)], [expense(e)]).movements[0].manual

  it('finds them with another name, a rounded amount or a nearby date', () => {
    expect(manualOf({}, {})).not.toBeNull()
    expect(manualOf({ cents: -498000 }, {})).not.toBeNull()
    expect(manualOf({}, { date: '2026-12-05' })).not.toBeNull()
  })

  it('leaves out other amounts, far dates, installments, the opposite sign and already imported rows', () => {
    expect(manualOf({ cents: -440000 }, {})).toBeNull()
    expect(manualOf({}, { date: '2026-12-01' })).toBeNull()
    expect(manualOf({}, { is_installment: true })).toBeNull()
    expect(manualOf({ cents: 500000 }, {})).toBeNull()
    expect(manualOf({}, { account_id: 'bank' })).toBeNull()
  })

  it('never takes a credit card purchase for a movement of the same amount', () => {
    const card = expense({ payment_method: 'credit' })
    expect(planFor([movement({})], [card]).movements[0].manual).toBeNull()
    expect(payloadFor([movement({})], [card])).toMatchObject({ rows: [{ external_key: 'k1' }], matches: [] })
    // The debit one is still found when both have the same amount
    expect(planFor([movement({})], [card, expense({ id: 'debit' })]).movements[0].manual?.id).toBe('debit')
  })

  it('never takes a transfer or card payment for an expense of the same amount', () => {
    expect(manualOf({ kind: 'own' }, {})).toBeNull()
    expect(manualOf({ kind: 'card' }, {})).toBeNull()
  })

  it('finds a salary recorded in the following month', () => {
    const salary = { transaction_type: 'income', is_salary: true, amount_cents: -500000, date: '2027-01-01' } as const
    expect(manualOf({ kind: 'salary', cents: 500000, date: '2026-12-18' }, salary)).not.toBeNull()
    expect(manualOf({ kind: 'received', cents: 500000, date: '2026-12-18' }, salary)).toBeNull()
  })

  it('only asks about amounts up to 10% apart', () => {
    const sureOf = (cents: number) => planFor([movement({ cents })], [expense({})]).movements[0]
    expect(sureOf(-498000)).toMatchObject({ manual: { id: 'e1' }, manualIsSure: true })
    expect(sureOf(-460000)).toMatchObject({ manual: { id: 'e1' }, manualIsSure: false })
  })

  it('uses each entry once, for the closest amount', () => {
    const plan = planFor([movement({ key: 'near', cents: -498000 }), movement({ key: 'exact' })], [expense({})])
    expect(plan.movements.map((m) => [m.key, !!m.manual])).toEqual([['near', false], ['exact', true]])
  })
})

describe('an order and its tip', () => {
  const order = movement({ key: 'order', text: 'CPRA PEDIDOS*CAFE LUNA', cents: -460000 })
  const tip = movement({ key: 'tip', text: 'CPRA PEDIDOS*PROPINA', cents: -40000 })

  it('match one entry for both, and importing the file again adds nothing', () => {
    const plan = planFor([order, tip], [expense({})])
    expect(plan.movements.map((m) => [m.manual?.id, m.manualIsSure, m.tipOf])).toEqual([['e1', true, null], [undefined, false, 'order']])
    expect(payloadFor([order, tip], [expense({})])).toMatchObject({ rows: [], matches: [{ expense_id: 'e1', external_key: 'order' }] })
    const saved = expense({ account_id: 'mp', external_key: 'order', matched: true })
    expect(planFor([order, tip], [saved])).toMatchObject({ movements: [], alreadyImported: 2 })
  })

  it('are both added with the same category when the entry is another expense', () => {
    const { rows } = payloadFor([order, tip], [expense({})], [['order', { type: 'expense', categoryId: 'c2' }]], [], ['order'])
    expect(rows.map((r) => [r.external_key, r.category_id])).toEqual([['order', 'c2'], ['tip', 'c2']])
  })

  it('stay apart when the entry has only the order', () => {
    const plan = planFor([order, tip], [expense({ amount_cents: 460000 })])
    expect(plan.movements.map((m) => [m.manual?.id, m.tipOf])).toEqual([['e1', null], [undefined, null]])
    const saved = expense({ account_id: 'mp', external_key: 'order', matched: true, amount_cents: 460000 })
    expect(planFor([order, tip], [saved]).movements.map((m) => m.key)).toEqual(['tip'])
  })
})

describe('suggestions', () => {
  const suggested = (m: Partial<Movement>, rules: CategoryRule[] = [], owner?: string, past: Expense[] = []) =>
    planFor([movement(m)], past, rules, owner).movements[0].suggestion
  const past = [expense({ description: 'cafe luna', category_id: 'c2', date: '2026-01-05' })]

  it('reuses the category of a past entry contained in the name', () => {
    expect(suggested({ name: 'Cafe Luna Centro' }, [], undefined, past)).toEqual({ type: 'expense', categoryId: 'c2' })
    expect(suggested({ name: 'Cafe Lunar' }, [], undefined, past)).toEqual({ type: 'expense', categoryId: null })
  })

  it('puts a remembered choice first, unless it makes no sense for the amount', () => {
    const rule: CategoryRule = { pattern: 'pago cafe luna', transaction_type: 'expense', category_id: 'c1' }
    expect(suggested({}, [rule], undefined, past)).toEqual({ type: 'expense', categoryId: 'c1' })
    expect(suggested({ cents: 500000, kind: 'received' }, [rule])).toEqual({ type: 'income', categoryId: null })
  })

  it("recognizes transfers to the user's own name", () => {
    expect(suggested({ kind: 'sent', name: 'Juana Inés PÉREZ' }, [], 'Juana Perez').type).toBe('transfer')
    expect(suggested({ kind: 'sent', name: 'Juana Gómez' }, [], 'Juana Perez').type).toBe('expense')
    expect(suggested({ kind: 'sent', name: 'Juana Gómez' }, [], 'Juana').type).toBe('expense')
  })

  it('leaves out a payment refunded in full', () => {
    const plan = planFor([movement({ key: '9:-100', cents: -100 }), movement({ key: '9:100', cents: 100, kind: 'refund' }), movement({})])
    expect(plan.movements.map((m) => m.suggestion.type)).toEqual(['skip', 'skip', 'expense'])
  })

  it('finds the other side of a transfer in another account', () => {
    const other = expense({ id: 'out', account_id: 'bank', transaction_type: 'transfer', amount_cents: 500000, date: '2026-12-11' })
    const incoming = movement({ kind: 'own', cents: 500000 })
    expect(planFor([incoming], [other]).movements[0].counterpart?.id).toBe('out')
    expect(planFor([incoming], [{ ...other, account_id: 'mp' }]).movements[0].counterpart).toBeNull()
  })
})

describe('daily interest', () => {
  const day = (date: string, cents: number) => movement({ key: date, date, cents, kind: 'yield' })

  it('adds only the days an earlier file did not have', () => {
    const first = planFor([day('2026-12-01', 100), day('2026-12-02', 200)]).yields[0]
    expect(first).toMatchObject({ key: 'yield:2026-12-01', cents: 300, date: '2026-12-02' })
    const saved = expense({ account_id: 'mp', external_key: first.key, amount_cents: -300, statement_text: first.text })
    const next = planFor([day('2026-12-02', 200), day('2026-12-03', 50)], [saved])
    expect(next.yields).toEqual([{ key: 'yield:2026-12-03', cents: 50, count: 1, date: '2026-12-03', text: 'Rendimientos, días 03' }])
    expect(next.alreadyImported).toBe(1)
    expect(planFor([day('2026-12-01', 100)], [saved])).toMatchObject({ yields: [], alreadyImported: 1 })
  })
})

describe('fixed bills', () => {
  const rent: RecurringTransaction = {
    id: 'r1', user_id: 'u', description: 'Expensas', amount_cents: 500000, currency: 'ARS', transaction_type: 'expense', category_id: 'c2',
    payment_method: 'debit', is_salary: false, day_of_month: 10, start_period: '2026-12', skipped_periods: [], active: true, created_at: '',
  }
  const today = new Date(2026, 11, 31)
  const input = (movements: Movement[], expenses: Expense[] = [], recurring = [rent]) =>
    ({ statement: statementOf(...movements), accountId: 'mp', expenses, categories, rules: [], recurring, exchangeRate: 1000, today })
  const planned = (m: Partial<Movement>, expenses: Expense[] = [], recurring = [rent]) =>
    buildImportPlan(input([movement(m)], expenses, recurring)).movements[0]
  const payload = (m: Partial<Movement>, expenses: Expense[] = [], notBill: string[] = [], choices: [string, Decision][] = []) => {
    const all = input([movement(m)], expenses)
    return buildImportPayload({
      account: { id: 'mp' }, fileName: 'dic.csv', statement: all.statement, plan: buildImportPlan(all), decisions: new Map(choices),
      notManual: new Set(), notBill: new Set(notBill), remember: new Set(), rateFor: () => 1000,
    })
  }

  it('are recognized by name even when the amount changed, and confirm their month', () => {
    const named = { name: 'Expensas Torre Sur', cents: -650000, date: '2026-12-03' }
    expect(planned(named)).toMatchObject({ billIsSure: true, bill: { period: '2026-12' }, suggestion: { type: 'expense', categoryId: 'c2' } })
    expect(payload(named).bills).toEqual([{ external_key: 'k1', recurring_id: 'r1', period: '2026-12' }])
    expect(payload(named, [], ['k1']).bills).toEqual([])
    expect(payload(named, [], [], [['k1', { type: 'skip', categoryId: null }]]).bills).toEqual([])
  })

  it('are only asked about when nothing but the amount fits', () => {
    expect(planned({})).toMatchObject({ billIsSure: false, bill: { period: '2026-12' } })
    expect(planned({ date: '2026-12-20' }).bill).toBeNull()
    expect(planned({ cents: -450000 }).bill).toBeNull()
    expect(planned({ kind: 'own' }).bill).toBeNull()
  })

  it('learn what the statement calls them, except for generic transfers', () => {
    const november = expense({ recurring_id: 'r1', recurring_period: '2026-11', account_id: 'mp', external_key: 'x', date: '2026-11-10', statement_text: 'Pago Cafe Luna' })
    expect(planned({ cents: -600000 }, [november]).billIsSure).toBe(true)
    expect(planned({ cents: -600000, kind: 'sent' }, [november]).bill).toBeNull()
  })

  it('are not added again when already confirmed with another amount', () => {
    const confirmed = expense({ description: 'Expensas', recurring_id: 'r1', recurring_period: '2026-12', date: '2026-12-10' })
    const plan = planned({ name: 'Expensas', cents: -650000, date: '2026-12-15' }, [confirmed])
    expect(plan).toMatchObject({ manual: { id: 'e1' }, manualIsSure: true, bill: null })
  })

  it('are confirmed when they match an entry typed by hand', () => {
    const typed = expense({ description: 'expensas dic' })
    expect(payload({ name: 'Expensas' }, [typed])).toMatchObject({ rows: [], matches: [{ expense_id: 'e1' }], bills: [{ recurring_id: 'r1' }] })
  })

  it('set in dollars use the current rate', () => {
    expect(planned({ name: 'Expensas', cents: -550000 }, [], [{ ...rent, currency: 'USD', amount_cents: 500 }]).billIsSure).toBe(true)
  })
})

describe('partial refunds', () => {
  const back = movement({ key: '9:200', cents: 200, kind: 'refund', text: 'Devolución de pago X' })

  it('point at their payment, from this file or an earlier one', () => {
    expect(payloadFor([movement({ key: '9:-500', cents: -500 }), back]).refunds).toEqual([{ external_key: '9:200', payment_key: '9:-500' }])
    const saved = expense({ account_id: 'mp', external_key: '9:-500', amount_cents: 500 })
    expect(payloadFor([back], [saved]).refunds).toEqual([{ external_key: '9:200', payment_key: '9:-500' }])
    expect(payloadFor([back]).refunds).toEqual([])
  })
})

describe('payload', () => {
  it('stores money out as positive and money in as negative, with the rate of the day', () => {
    const { rows } = payloadFor([movement({}), movement({ key: 'k2', cents: 300000, kind: 'salary', text: 'Haberes' })])
    expect(rows.map((r) => [r.transaction_type, r.amount_cents, r.usd_amount_cents, r.is_salary])).toEqual([
      ['expense', 500000, 500, false],
      ['income', -300000, -300, true],
    ])
  })

  it('ties a hand-entered match instead of adding it, unless the user says it is another', () => {
    const matched = payloadFor([movement({})], [expense({})])
    expect([matched.rows.length, matched.matches.length]).toEqual([0, 1])
    const separate = payloadFor([movement({})], [expense({})], [], [], ['k1'])
    expect([separate.rows.length, separate.matches.length]).toEqual([1, 0])
  })

  it('skips what the user leaves out, and remembers only real choices', () => {
    const skip = payloadFor([movement({})], [], [['k1', { type: 'skip', categoryId: null }]], ['Pago Cafe Luna'])
    expect([skip.rows, skip.rules]).toEqual([[], []])
    const chosen = payloadFor([movement({})], [], [['k1', { type: 'expense', categoryId: 'c2' }]], ['Pago Cafe Luna'])
    expect(chosen.rules).toEqual([{ pattern: 'pago cafe luna', transaction_type: 'expense', category_id: 'c2' }])
    expect(payloadFor([movement({})], [], [], ['Pago Cafe Luna']).rules).toEqual([])
  })
})
