import { getDaysInMonth, isAfter, startOfMonth, subMonths } from 'date-fns'
import type { Expense } from '../services/supabase'
import { isInMonth, parseExpenseDate, toDateKey } from './dateBuckets'

/** What to sum for each transaction: ARS cents, or USD cents at its own rate. */
export type Valuer = (e: Expense) => number

// Projections before this many days are mostly noise
const MIN_DAYS_FOR_PROJECTION = 3

export type MonthSummary = {
  isCurrentMonth: boolean
  isFutureMonth: boolean
  /** All of the month's expenses, including installments billed later this month */
  spent: number
  /** Expenses up to today (the whole month once it's over); compare this with previousSpent */
  spentToDate: number
  income: number
  savings: number
  /**
   * Previous month's spending to compare against. For the month in progress
   * it only counts up to the same day, so a half-finished month isn't
   * compared to a whole one.
   */
  previousSpent: number
  /** Expected month-end spending; only for the current month, after a few days */
  projected: number | null
  /** Fixed bills still to be paid this month; 0 in any other */
  pendingBills: number
  /** Income left after spending, savings and those bills. Negative when it isn't enough. */
  available: number
  /** `available` split over the days left, today included; only for the current month */
  availablePerDay: number | null
}

const sum = (list: Expense[], value: Valuer) => list.reduce((acc, e) => acc + value(e), 0)

function expensesIn(expenses: Expense[], monthStart: Date, type: Expense['transaction_type']) {
  return expenses.filter((e) => e.transaction_type === type && isInMonth(parseExpenseDate(e.date), monthStart))
}

/** Previous month's expenses, cut at today's day-of-month when `monthStart` is the current month. */
function comparablePrevious(expenses: Expense[], monthStart: Date, today: Date): Expense[] {
  const previous = expensesIn(expenses, subMonths(monthStart, 1), 'expense')
  if (!isInMonth(today, monthStart)) return previous
  return previous.filter((e) => parseExpenseDate(e.date).getDate() <= today.getDate())
}

export function summarizeMonth(
  expenses: Expense[],
  monthStart: Date,
  value: Valuer,
  today: Date = new Date(),
  /** Fixed bills of this month not confirmed yet (see expectedBills) */
  pendingBills: Expense[] = []
): MonthSummary {
  const monthExpenses = expensesIn(expenses, monthStart, 'expense')
  const isCurrentMonth = isInMonth(today, monthStart)
  const isFutureMonth = isAfter(monthStart, startOfMonth(today))
  const daysInMonth = getDaysInMonth(monthStart)
  const todayKey = toDateKey(today)

  let projected: number | null = null

  if (isCurrentMonth) {
    const daysElapsed = today.getDate()
    if (daysElapsed >= MIN_DAYS_FOR_PROJECTION) {
      // Installments, fixed bills and future-dated entries happen once a month;
      // only everyday spending is extrapolated from the pace so far
      const isKnown = (e: Expense) => e.is_installment || !!e.recurring_id || e.date > todayKey
      const known = monthExpenses.filter(isKnown)
      const variable = monthExpenses.filter((e) => !isKnown(e))
      projected = (sum(variable, value) / daysElapsed) * daysInMonth + sum(known, value) + sum(pendingBills, value)
    }
  }

  const spent = sum(monthExpenses, value)
  const income = sum(expensesIn(expenses, monthStart, 'income'), value)
  const savings = sum(expensesIn(expenses, monthStart, 'savings'), value)
  const bills = isCurrentMonth ? sum(pendingBills, value) : 0
  const available = income - spent - savings - bills

  return {
    isCurrentMonth,
    isFutureMonth,
    spent,
    spentToDate: isCurrentMonth ? sum(monthExpenses.filter((e) => e.date <= todayKey), value) : sum(monthExpenses, value),
    income,
    savings,
    previousSpent: sum(comparablePrevious(expenses, monthStart, today), value),
    projected,
    pendingBills: bills,
    available,
    availablePerDay: isCurrentMonth && available > 0 ? Math.floor(available / (daysInMonth - today.getDate() + 1)) : null,
  }
}

/** Percentage change, or null when there's nothing to compare against. */
export function percentChange(current: number, previous: number): number | null {
  if (previous <= 0) return null
  return ((current - previous) / previous) * 100
}
