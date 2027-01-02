import type { Category, Expense } from '../services/supabase'
import { aggregateByCategory, type CategorySpend } from './categoryAggregation'
import { isInMonth, parseExpenseDate } from './dateBuckets'

// From here on there's still time to slow down
const NEAR_LIMIT = 0.8

export type BudgetAlert = CategorySpend & { budgetCents: number }

/**
 * Categories close to their monthly limit or past it, the most used up first.
 * Limits are in pesos, so this is too. Pass the expenses without refunds (see lib/refunds).
 */
export function budgetAlerts(totals: Expense[], categories: Category[], budgets: Record<string, number>, month: Date): BudgetAlert[] {
  return aggregateByCategory(totals, categories, (e) => e.transaction_type === 'expense' && isInMonth(parseExpenseDate(e.date), month))
    .flatMap((c) => (budgets[c.categoryId] > 0 ? [{ ...c, budgetCents: budgets[c.categoryId] }] : []))
    .filter((c) => c.totalCents >= c.budgetCents * NEAR_LIMIT)
    .sort((a, b) => b.totalCents / b.budgetCents - a.totalCents / a.budgetCents)
}
