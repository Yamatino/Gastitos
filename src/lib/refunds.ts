// Money that came back for an expense: a shop's refund, or a friend paying their part.
// It keeps its own row, but totals count it as less spending instead of as income.
import { addDays } from 'date-fns'
import type { Expense } from '../services/supabase'
import { parseExpenseDate, toDateKey } from './dateBuckets'

export type Refunds = {
  /** The rows to add up: expenses without what came back, and no refund counted as income */
  totals: Expense[]
  /** Cents that came back, by expense id */
  refunded: Map<string, number>
  /** The expense each refund belongs to, by refund id */
  targets: Map<string, Expense>
}

// Paid back later, or a friend sending their part a few days before
const DAYS_BEFORE = 60
const DAYS_AFTER = 7

const withAmount = (e: Expense, cents: number): Expense => ({
  ...e,
  amount_cents: cents,
  // The same share in dollars, so getting half back is half in both currencies
  usd_amount_cents: e.usd_amount_cents && Math.round(e.usd_amount_cents * (cents / e.amount_cents)),
})

// The list is replaced on every change, so each one is worked out once
const cache = new WeakMap<Expense[], Refunds>()

export function applyRefunds(expenses: Expense[]): Refunds {
  const cached = cache.get(expenses)
  if (cached) return cached

  const refunded = new Map<string, number>()
  const targets = new Map<string, Expense>()
  // What a refund leaves as income: only when more came back than was spent
  const leftover = new Map<string, number>()
  const refunds = expenses.filter((e) => e.refund_of && e.transaction_type === 'income')
  if (refunds.length > 0) {
    const byId = new Map(expenses.map((e) => [e.id, e]))
    for (const refund of refunds) {
      const target = byId.get(refund.refund_of!)
      // Without its expense (deleted, or no longer one) it's ordinary income
      if (target?.transaction_type !== 'expense') continue
      const before = refunded.get(target.id) ?? 0
      const applied = Math.min(-refund.amount_cents, target.amount_cents - before)
      targets.set(refund.id, target)
      refunded.set(target.id, before + applied)
      leftover.set(refund.id, refund.amount_cents + applied)
    }
  }

  const totals = expenses.flatMap((e) => {
    const change = leftover.get(e.id) ?? (refunded.has(e.id) ? e.amount_cents - refunded.get(e.id)! : null)
    if (change === null) return [e]
    return change === 0 ? [] : [withAmount(e, change)]
  })
  const result = { totals, refunded, targets }
  cache.set(expenses, result)
  return result
}

/** Expenses a payment of `cents` could be paying back, newest first. Always has the one already chosen. */
export function refundCandidates(
  expenses: Expense[],
  refund: { id?: string; cents: number; date: string; chosenId: string | null }
): Expense[] {
  if (!refund.date) return expenses.filter((e) => e.id === refund.chosenId)
  const day = parseExpenseDate(refund.date)
  const from = toDateKey(addDays(day, -DAYS_BEFORE))
  const to = toDateKey(addDays(day, DAYS_AFTER))
  const { refunded } = applyRefunds(expenses.filter((e) => e.id !== refund.id))
  return expenses
    .filter(
      (e) =>
        e.id === refund.chosenId ||
        (e.transaction_type === 'expense' && e.date >= from && e.date <= to && e.amount_cents - (refunded.get(e.id) ?? 0) >= Math.max(refund.cents, 1))
    )
    .sort((a, b) => b.date.localeCompare(a.date))
}
