import type { Category, Expense } from '../services/supabase'
import { toDateKey } from './dateBuckets'
import { applyRefunds } from './refunds'
import { toUsdCents } from './utils'

const TYPE_LABELS: Record<Expense['transaction_type'], string> = {
  expense: 'Gasto',
  income: 'Ingreso',
  savings: 'Ahorro',
  transfer: 'Transferencia',
}

// Quotes what needs it, so commas or line breaks in a description don't shift the columns
const quote = (value: string) => (/[",\r\n]/.test(value) ? `"${value.replace(/"/g, '""')}"` : value)

export function buildCsv(expenses: Expense[], categories: Category[], exchangeRate: number): string {
  const headers = ['Fecha', 'Descripción', 'Categoría', 'Monto (ARS)', 'Monto (USD)', 'Método de Pago', 'Tipo']
  const todayKey = toDateKey()
  const { targets } = applyRefunds(expenses)
  const rows = expenses.map((e) => [
    e.date,
    e.description,
    categories.find((c) => c.id === e.category_id)?.name ?? 'Sin categoría',
    (Math.abs(e.amount_cents) / 100).toFixed(2),
    (toUsdCents(e, exchangeRate, todayKey) / 100).toFixed(2),
    e.payment_method === 'credit' ? 'Crédito' : 'Débito',
    targets.has(e.id) ? 'Devolución' : e.transaction_type === 'income' && e.is_salary ? 'Salario' : TYPE_LABELS[e.transaction_type],
  ])
  return [headers, ...rows].map((row) => row.map(quote).join(',')).join('\r\n')
}

export function downloadCsv(csv: string): void {
  // The BOM makes Excel read the file as UTF-8
  const url = URL.createObjectURL(new Blob(['\ufeff' + csv], { type: 'text/csv;charset=utf-8;' }))
  const link = document.createElement('a')
  link.href = url
  link.download = `gastitos_${toDateKey()}.csv`
  link.click()
  URL.revokeObjectURL(url)
}
