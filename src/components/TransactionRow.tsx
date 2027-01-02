import { useMoney } from '../hooks/useMoney'
import { stripInstallmentSuffix } from '../lib/installments'
import { applyRefunds } from '../lib/refunds'
import type { Expense } from '../services/supabase'
import { useDataStore } from '../stores/dataStore'
import { useUIStore } from '../stores/uiStore'
import { IconTile } from './ui/card'

const TYPES = {
  income: { icon: '📥', label: 'Ingreso' },
  savings: { icon: '💎', label: 'Ahorro' },
  transfer: { icon: '🔁', label: 'Transferencia propia, no suma' },
} as const

/** One transaction in a list. Tapping it opens it. */
export function TransactionRow({ expense }: { expense: Expense }) {
  const categories = useDataStore((s) => s.categories)
  const accounts = useDataStore((s) => s.importData?.accounts)
  const { refunded, targets } = useDataStore((s) => applyRefunds(s.expenses))
  const setEntry = useUIStore((s) => s.setEntry)
  const { value, format } = useMoney()

  const type = expense.transaction_type
  const category = categories.find((c) => c.id === expense.category_id)
  const isUncategorized = type === 'expense' && !category
  const paidBack = refunded.get(expense.id)
  const refundOf = targets.get(expense.id)
  const icon = refundOf ? '↩️' : type === 'expense' ? (category?.icon ?? '❔') : type === 'income' && expense.is_salary ? '💰' : TYPES[type].icon
  const label = refundOf ? `Devolución de ${stripInstallmentSuffix(refundOf.description)}` : type === 'expense' ? (category?.name ?? 'Elegir categoría') : type === 'income' && expense.is_salary ? 'Sueldo' : TYPES[type].label
  const account = accounts?.find((a) => a.id === expense.account_id)?.name
  const details = [
    label,
    type !== 'transfer' && (account ?? (expense.payment_method === 'credit' && 'Crédito')),
    !!paidBack && `te devolvieron ${format(Math.round(value(expense) * (paidBack / expense.amount_cents)))}`,
    expense.is_installment && `cuota ${expense.installment_number} de ${expense.total_installments}`,
  ].filter(Boolean)
  const tone = type === 'income' ? 'text-success' : type === 'transfer' ? 'text-muted-foreground' : ''

  return (
    <button onClick={() => setEntry(expense)} className="w-full flex items-center gap-3 py-2 text-left rounded-xl">
      <IconTile>{icon}</IconTile>
      <span className="flex-1 min-w-0">
        <span className="block font-medium leading-snug line-clamp-2 break-words">{stripInstallmentSuffix(expense.description)}</span>
        <span className={`block text-[13px] ${isUncategorized ? 'text-warning' : 'text-muted-foreground'}`}>{details.join(', ')}</span>
      </span>
      <span className={`font-semibold whitespace-nowrap ${tone}`}>
        {type === 'income' ? '+' : ''}
        {format(value(expense))}
      </span>
    </button>
  )
}
