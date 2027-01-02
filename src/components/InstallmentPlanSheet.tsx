import { format } from 'date-fns'
import { es } from 'date-fns/locale'
import { Trash2 } from 'lucide-react'
import { useMoney } from '../hooks/useMoney'
import { parseExpenseDate } from '../lib/dateBuckets'
import { deleteWithUndo } from '../lib/deleteWithUndo'
import { isInstallmentPending, stripInstallmentSuffix } from '../lib/installments'
import type { Expense } from '../services/supabase'
import { useDataStore } from '../stores/dataStore'
import { Button } from './ui/button'
import { Card } from './ui/card'
import { Sheet } from './ui/sheet'

/** A purchase in installments: every payment, and deleting the whole plan. */
export function InstallmentPlanSheet({ expense, onClose }: { expense: Expense; onClose: () => void }) {
  const expenses = useDataStore((s) => s.expenses)
  const category = useDataStore((s) => s.categories.find((c) => c.id === expense.category_id))
  const { value, format: money } = useMoney()
  const plan = expenses
    .filter((e) => e.id === expense.id || (!!expense.installment_group_id && e.installment_group_id === expense.installment_group_id))
    .sort((a, b) => (a.installment_number ?? 0) - (b.installment_number ?? 0))
  const name = stripInstallmentSuffix(expense.description)

  const remove = () => {
    if (!confirm(`¿Eliminar "${name}"? Se borran todas sus cuotas, también las de meses anteriores.`)) return
    onClose()
    void deleteWithUndo(plan, 'Cuotas eliminadas')
  }

  return (
    <Sheet
      title={name}
      onClose={onClose}
      footer={
        <Button variant="destructive" size="lg" className="w-full" onClick={remove}>
          <Trash2 /> Eliminar todas las cuotas
        </Button>
      }
    >
      <p className="mb-4 text-muted-foreground">
        {category ? `${category.icon} ${category.name}. ` : ''}
        {money(plan.reduce((sum, e) => sum + value(e), 0))} en {plan.length} cuotas.
      </p>
      <Card>
        <ol>
          {plan.map((e) => (
            <li key={e.id} aria-current={e.id === expense.id || undefined} className="flex justify-between gap-3 py-2 aria-[current]:text-brand">
              <span>
                Cuota {e.installment_number}
                <span className="text-[13px] text-muted-foreground">
                  {' '}
                  {format(parseExpenseDate(e.date), 'd MMM yyyy', { locale: es })}
                  {isInstallmentPending(e) ? '' : ', pagada'}
                </span>
              </span>
              <span className="font-semibold whitespace-nowrap">{money(value(e))}</span>
            </li>
          ))}
        </ol>
      </Card>
    </Sheet>
  )
}
