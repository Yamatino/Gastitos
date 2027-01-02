import { describe, expect, it } from 'vitest'
import { applyRefunds, refundCandidates } from '../lib/refunds'
import type { Expense } from '../services/supabase'

const row = (over: Partial<Expense>) =>
  ({ id: 'dinner', description: 'Cena', amount_cents: 40000, usd_amount_cents: 40, date: '2026-12-10', transaction_type: 'expense', ...over }) as Expense
const back = (over: Partial<Expense> = {}) => row({ id: 'back', transaction_type: 'income', amount_cents: -20000, usd_amount_cents: -18, refund_of: 'dinner', ...over })
const totals = (...rows: Expense[]) => applyRefunds(rows).totals.map((e) => [e.id, e.amount_cents, e.usd_amount_cents])

describe('applyRefunds', () => {
  it('takes the same share off in pesos and dollars, and is not income', () => {
    expect(totals(row({}), back())).toEqual([['dinner', 20000, 20]])
  })

  it('adds up several refunds, and drops an expense paid back whole', () => {
    expect(totals(row({}), back(), back({ id: 'b2', amount_cents: -5000 }))).toEqual([['dinner', 15000, 15]])
    expect(totals(row({}), back({ amount_cents: -40000 }))).toEqual([])
  })

  it('leaves as income what came back beyond the expense', () => {
    expect(totals(row({}), back({ amount_cents: -50000, usd_amount_cents: -50 }))).toEqual([['back', -10000, -10]])
  })

  it('is ordinary income without its expense', () => {
    expect(totals(back())).toEqual([['back', -20000, -18]])
    expect(totals(row({ transaction_type: 'savings' }), back())).toHaveLength(2)
  })
})

it('offers recent expenses with enough left to pay back, and always the chosen one', () => {
  const rows = [row({}), row({ id: 'small', amount_cents: 1000 }), row({ id: 'old', date: '2026-06-01' }), back()]
  const ids = (cents: number, chosenId: string | null = null) =>
    refundCandidates(rows, { id: 'back', cents, date: '2026-12-12', chosenId }).map((e) => e.id)
  expect(ids(20000)).toEqual(['dinner'])
  expect(ids(50000)).toEqual([])
  expect(ids(20000, 'old')).toEqual(['dinner', 'old'])
})
