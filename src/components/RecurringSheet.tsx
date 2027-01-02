import { useState } from 'react'
import { Pause, Play, Plus, Trash2 } from 'lucide-react'
import type { RecurringInput } from '../lib/api'
import { toPeriod, type RecurringTransaction } from '../lib/recurring'
import { formatAmountInput, formatCurrency, parseAmountInput, toAmountInput } from '../lib/utils'
import { sanitizeDescription } from '../lib/validation'
import { useDataStore } from '../stores/dataStore'
import { useToastStore } from '../stores/toastStore'
import { useUserStore } from '../stores/userStore'
import { Button } from './ui/button'
import { Card, IconTile } from './ui/card'
import { Chip, Segmented } from './ui/choice'
import { Input } from './ui/input'
import { Sheet } from './ui/sheet'

const TYPES = [
  ['expense', 'Gasto'],
  ['income', 'Ingreso'],
  ['savings', 'Ahorro'],
] as const

/** List, add, edit, pause and delete recurring transactions. */
export function RecurringSheet({ onClose }: { onClose: () => void }) {
  const { recurring, categories } = useDataStore()
  const [editing, setEditing] = useState<RecurringTransaction | 'new' | null>(null)

  if (editing) return <RecurringForm initial={editing === 'new' ? null : editing} onDone={() => setEditing(null)} />

  return (
    <Sheet
      title="Gastos fijos"
      onClose={onClose}
      aside={
        <Button variant="secondary" onClick={() => setEditing('new')}>
          <Plus /> Agregar
        </Button>
      }
    >
      <p className="mb-4 text-muted-foreground">Alquiler, servicios, suscripciones, sueldo. Cada mes aparecen en Inicio para confirmarlos.</p>
      {recurring.length > 0 && (
        <Card>
          {recurring.map((item) => {
            const category = categories.find((c) => c.id === item.category_id)
            const type = item.transaction_type
            return (
              <button key={item.id} onClick={() => setEditing(item)} className={`w-full flex items-center gap-3 py-2 text-left rounded-lg ${item.active ? '' : 'opacity-60'}`}>
                <IconTile>{type === 'income' ? '📥' : type === 'savings' ? '💎' : (category?.icon ?? '❔')}</IconTile>
                <span className="flex-1 min-w-0">
                  <span className="block font-medium break-words">{item.description}</span>
                  <span className="block text-[13px] text-muted-foreground">
                    {item.active ? `Día ${item.day_of_month}` : 'En pausa'}, {type === 'expense' ? (category?.name ?? 'sin categoría') : TYPES.find(([t]) => t === type)![1]}
                  </span>
                </span>
                <span className="font-semibold whitespace-nowrap">{formatCurrency(item.amount_cents, item.currency, true)}</span>
              </button>
            )
          })}
        </Card>
      )}
    </Sheet>
  )
}

function RecurringForm({ initial, onDone }: { initial: RecurringTransaction | null; onDone: () => void }) {
  const { categories, addRecurring, updateRecurring, removeRecurring } = useDataStore()
  const { user } = useUserStore()
  const [type, setType] = useState<RecurringTransaction['transaction_type']>(initial?.transaction_type ?? 'expense')
  const [description, setDescription] = useState(initial?.description ?? '')
  const [amount, setAmount] = useState(initial ? toAmountInput(initial.amount_cents) : '')
  const [currency, setCurrency] = useState<'ARS' | 'USD'>(initial?.currency ?? 'ARS')
  const [categoryId, setCategoryId] = useState(initial?.category_id ?? '')
  const [paymentMethod, setPaymentMethod] = useState<'debit' | 'credit'>(initial?.payment_method ?? 'debit')
  const [isSalary, setIsSalary] = useState(initial?.is_salary ?? false)
  const [day, setDay] = useState(String(initial?.day_of_month ?? new Date().getDate()))
  const [saving, setSaving] = useState(false)

  const isExpense = type === 'expense'
  const dayNumber = parseInt(day)
  const isValid =
    description.trim().length > 0 &&
    parseAmountInput(amount) > 0 &&
    (!isExpense || categoryId !== '') &&
    dayNumber >= 1 &&
    dayNumber <= 31

  const handleSave = async () => {
    if (!isValid || !user) return
    const input: RecurringInput = {
      description: sanitizeDescription(description),
      amount_cents: parseAmountInput(amount),
      currency: isExpense ? currency : 'ARS',
      transaction_type: type,
      category_id: isExpense ? categoryId : null,
      payment_method: isExpense ? paymentMethod : 'debit',
      is_salary: type === 'income' && isSalary,
      day_of_month: dayNumber,
      start_period: initial?.start_period ?? toPeriod(new Date()),
      skipped_periods: initial?.skipped_periods ?? [],
      active: initial?.active ?? true,
    }
    setSaving(true)
    try {
      if (initial) await updateRecurring(initial.id, input)
      else await addRecurring(user.id, input)
      useToastStore.getState().addToast(initial ? 'Gasto fijo actualizado' : 'Gasto fijo agregado', 'success')
      onDone()
    } catch {
      // The store already showed the error
    } finally {
      setSaving(false)
    }
  }

  const run = async (action: () => Promise<void>) => {
    setSaving(true)
    try {
      await action()
      onDone()
    } catch {
      // The store already showed the error
    } finally {
      setSaving(false)
    }
  }

  const remove = () => {
    if (!confirm(`¿Eliminar "${initial!.description}"? Los meses ya confirmados quedan registrados.`)) return
    void run(() => removeRecurring(initial!.id))
  }

  return (
    <Sheet
      title={initial ? 'Editar gasto fijo' : 'Nuevo gasto fijo'}
      onClose={onDone}
      busy={saving}
      aside={
        initial && (
          <div className="flex gap-2">
            <Button
              variant="secondary"
              size="icon"
              aria-label={initial.active ? 'Pausar' : 'Reanudar'}
              disabled={saving}
              onClick={() => run(() => updateRecurring(initial.id, { active: !initial.active }))}
            >
              {initial.active ? <Pause /> : <Play />}
            </Button>
            <Button variant="destructive" size="icon" aria-label="Eliminar" disabled={saving} onClick={remove}>
              <Trash2 />
            </Button>
          </div>
        )
      }
      footer={
        <Button size="lg" className="w-full" onClick={handleSave} disabled={!isValid || saving}>
          {saving ? 'Guardando...' : 'Guardar'}
        </Button>
      }
    >
      <div className="space-y-5">
        <Segmented label="Tipo" value={type} options={TYPES} onChange={setType} />
        <Input
          aria-label="Descripción"
          value={description}
          onChange={(e) => setDescription(e.target.value)}
          placeholder={isExpense ? 'Alquiler, luz, internet...' : '¿En qué?'}
          autoComplete="off"
        />
        <div className="grid grid-cols-[1fr_7rem] gap-3">
          <label className="space-y-1.5">
            <span className="block text-[13px] text-muted-foreground">Monto habitual, en {isExpense && currency === 'USD' ? 'dólares' : 'pesos'}</span>
            <Input inputMode="decimal" value={amount} onChange={(e) => setAmount(formatAmountInput(e.target.value))} placeholder="0" />
          </label>
          <label className="space-y-1.5">
            <span className="block text-[13px] text-muted-foreground">Día del mes</span>
            <Input type="number" inputMode="numeric" min={1} max={31} value={day} onChange={(e) => setDay(e.target.value)} />
          </label>
        </div>
        <p className="-mt-3 text-[13px] text-muted-foreground">Podés ajustar el monto cada mes al confirmarlo.</p>

        {isExpense && (
          <div className="flex flex-wrap gap-2" role="radiogroup" aria-label="Categoría">
            {categories.map((c) => (
              <Chip key={c.id} radio selected={c.id === categoryId} onClick={() => setCategoryId(c.id)}>
                {c.icon} {c.name}
              </Chip>
            ))}
          </div>
        )}
        <div className="flex flex-wrap gap-2">
          {isExpense && (
            <>
              <Chip selected={paymentMethod === 'credit'} onClick={() => setPaymentMethod(paymentMethod === 'credit' ? 'debit' : 'credit')}>
                Con crédito
              </Chip>
              <Chip selected={currency === 'USD'} onClick={() => setCurrency(currency === 'USD' ? 'ARS' : 'USD')}>
                En dólares
              </Chip>
            </>
          )}
          {type === 'income' && (
            <Chip selected={isSalary} onClick={() => setIsSalary(!isSalary)}>
              Es sueldo
            </Chip>
          )}
        </div>
      </div>
    </Sheet>
  )
}
