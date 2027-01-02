import { toDateKey } from '../lib/dateBuckets'
import type { Valuer } from '../lib/monthStats'
import { formatCurrency, toUsdCents } from '../lib/utils'
import { useUserStore } from '../stores/userStore'

const HIDDEN = '••••••'

/** How amounts are shown everywhere: in pesos or dollars, or hidden. */
export function useMoney() {
  const { showUsd, hideTotalAmount, exchangeRate } = useUserStore()
  const todayKey = toDateKey()
  // USD uses each transaction's own rate (see toUsdCents)
  const value: Valuer = (e) => (showUsd ? toUsdCents(e, exchangeRate, todayKey) : Math.abs(e.amount_cents))
  const format = (cents: number, currency: 'ARS' | 'USD' = showUsd ? 'USD' : 'ARS') =>
    hideTotalAmount ? HIDDEN : formatCurrency(cents, currency, true)
  return { value, format, showUsd, hidden: hideTotalAmount }
}
