import { clsx, type ClassValue } from "clsx"
import { twMerge } from "tailwind-merge"

export function cn(...inputs: ClassValue[]) {
  return twMerge(clsx(inputs))
}

/** Formats cents. hideZeroCents drops a ",00" ending (used where space is tight). */
export function formatCurrency(amount: number, currency: string = "ARS", hideZeroCents: boolean = false): string {
  const formatter = new Intl.NumberFormat("es-AR", {
    style: "currency",
    currency: currency,
    minimumFractionDigits: hideZeroCents && amount % 100 === 0 ? 0 : 2,
  })
  return formatter.format(amount / 100)
}

/**
 * USD cents for a transaction at the rate of the day it happened (stored on the row),
 * so past months don't shift every time the peso moves. Future-dated rows (upcoming
 * installments) use today's rate, since their real rate isn't known yet.
 */
export function toUsdCents(
  expense: { amount_cents: number; usd_amount_cents: number | null; exchange_rate: number | null; date: string },
  currentRate: number,
  todayKey: string
): number {
  const arsCents = Math.abs(expense.amount_cents)
  if (expense.date > todayKey) return Math.round(arsCents / currentRate)
  if (expense.usd_amount_cents != null) return Math.abs(expense.usd_amount_cents)
  if (expense.exchange_rate && expense.exchange_rate > 0) return Math.round(arsCents / expense.exchange_rate)
  return Math.round(arsCents / currentRate)
}

/**
 * Formats an amount while it's typed: dots for thousands and a comma for centavos.
 * "1234567,5" -> "1.234.567,5". A dot typed at the end counts as the comma, because
 * that's what the decimal key of most keyboards writes.
 */
export function formatAmountInput(text: string): string {
  const [whole, ...decimals] = text.replace(/\.$/, ',').split(',')
  const grouped = whole.replace(/\D/g, '').replace(/^0+(?=\d)/, '').replace(/\B(?=(\d{3})+(?!\d))/g, '.')
  if (decimals.length === 0) return grouped
  return `${grouped || '0'},${decimals.join('').replace(/\D/g, '').slice(0, 2)}`
}

/** Reads an amount input as cents ("1.234,5" -> 123450; empty -> 0). */
export function parseAmountInput(text: string): number {
  const [whole, decimals = ''] = text.replace(/[^\d,]/g, '').split(',')
  return Number(whole) * 100 + Number(decimals.slice(0, 2).padEnd(2, '0'))
}

/** Fills an amount input from saved cents, keeping the centavos ("1.234,50"). */
export function toAmountInput(cents: number): string {
  const absolute = Math.abs(cents)
  const decimals = absolute % 100
  return formatAmountInput(`${Math.floor(absolute / 100)}${decimals ? `,${String(decimals).padStart(2, '0')}` : ''}`)
}
