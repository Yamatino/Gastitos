import { addDays, differenceInCalendarDays, format, startOfMonth } from 'date-fns'
import { es } from 'date-fns/locale'
import type { ImportData } from './api'
import { parseExpenseDate } from './dateBuckets'

// A statement ends on its last movement, often a few days before the month does
const DAYS_WITHOUT_MOVEMENTS = 5

/** Last day covered by an account's imports ('YYYY-MM-DD'), or null if there are none. */
export function importedUntil(data: ImportData, accountId: string | undefined): string | null {
  return data.imports
    .filter((i) => i.account_id === accountId)
    .reduce<string | null>((end, i) => (!end || i.period_end > end ? i.period_end : end), null)
}

/** Accounts whose imports don't reach the end of last month. */
export function accountsToImport(data: ImportData, today: Date = new Date()) {
  const lastMonthEnd = addDays(startOfMonth(today), -1)
  return data.accounts.flatMap((account) => {
    const until = importedUntil(data, account.id)
    return until && differenceInCalendarDays(lastMonthEnd, parseExpenseDate(until)) > DAYS_WITHOUT_MOVEMENTS ? [{ account, until }] : []
  })
}

export const longDay = (date: string) => format(parseExpenseDate(date), "d 'de' MMMM", { locale: es })
