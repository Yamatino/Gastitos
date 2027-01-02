import type { Category, Expense } from '../services/supabase'

/** Stands for "no category" where a category id is expected */
export const NO_CATEGORY = 'none'

export type CategorySpend = {
  categoryId: string
  name: string
  icon: string
  color: string
  totalCents: number
}

/**
 * Sums expenses matching `predicate`, grouped by category, sorted desc.
 * `getValue` picks what to sum (default: amount_cents in ARS).
 */
export function aggregateByCategory(
  expenses: Expense[],
  categories: Category[],
  predicate: (e: Expense) => boolean,
  getValue: (e: Expense) => number = (e) => e.amount_cents
): CategorySpend[] {
  const totals = new Map<string, number>()
  expenses.filter(predicate).forEach((e) => {
    const id = e.category_id ?? NO_CATEGORY
    totals.set(id, (totals.get(id) || 0) + getValue(e))
  })

  return Array.from(totals.entries())
    .map(([categoryId, totalCents]) => {
      const cat = categories.find((c) => c.id === categoryId)
      return {
        categoryId,
        name: cat?.name || 'Sin categoría',
        icon: cat?.icon || '❔',
        color: cat?.color || '#8b90a0',
        totalCents,
      }
    })
    .sort((a, b) => b.totalCents - a.totalCents)
}
