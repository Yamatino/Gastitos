import { useMemo, useRef, useState } from 'react'
import { addMonths, format, isSameMonth, startOfMonth } from 'date-fns'
import { es } from 'date-fns/locale'
import { Calendar, CreditCard, FileDown, Trash2, Wallet } from 'lucide-react'
import { useMonth } from '../hooks/useMonth'
import { fetchExchangeRate } from '../lib/api'
import { parseExpenseDate, toDateKey } from '../lib/dateBuckets'
import { deleteWithUndo } from '../lib/deleteWithUndo'
import { buildDescriptionIndex, categoryForDescription, lastUsedCategoryId, orderCategoriesByUsage, suggestDescriptions } from '../lib/entrySuggestions'
import { installmentBaseDate } from '../lib/installments'
import { refundCandidates } from '../lib/refunds'
import { formatAmountInput, formatCurrency, parseAmountInput, toAmountInput } from '../lib/utils'
import { sanitizeDescription } from '../lib/validation'
import type { Expense } from '../services/supabase'
import { useDataStore } from '../stores/dataStore'
import { useToastStore } from '../stores/toastStore'
import { useUIStore } from '../stores/uiStore'
import { useUserStore } from '../stores/userStore'
import { Button } from './ui/button'
import { Chip, Segmented } from './ui/choice'
import { Input } from './ui/input'
import { Sheet } from './ui/sheet'

type Type = Expense['transaction_type']

const TYPE_LABELS: Record<Type, string> = { expense: 'Gasto', income: 'Ingreso', savings: 'Ahorro', transfer: 'Transferencia' }
const KEYS = ['1', '2', '3', '4', '5', '6', '7', '8', '9', ',', '0', '⌫']
const KEY_NAMES: Record<string, string> = { ',': 'Coma', '⌫': 'Borrar' }
// Category chips shown before "Otras"
const CATEGORIES_PREVIEW = 6
const MAX_INSTALLMENTS = 24
// Sanity cap ($100.000 millones). Amounts are BIGINT in the database, so this is
// far below any storage limit and well inside JS's safe-integer range.
const MAX_AMOUNT_CENTS = 10_000_000_000_000

/** What a saved transaction can be turned into. A statement says which way the money went. */
function typesFor(editing: Expense | null): Type[] {
  if (!editing) return ['expense', 'income', 'savings']
  if (!editing.account_id || editing.original_currency === 'USD') return [editing.transaction_type]
  return editing.amount_cents >= 0 ? ['expense', 'savings', 'transfer'] : ['income', 'transfer']
}

/** Add a transaction, or edit `editing`. Mount it only while open. */
export function EntrySheet({ editing, onClose }: { editing: Expense | null; onClose: () => void }) {
  const { user, exchangeRate, exchangeRateAvailable, setExchangeRate, billingDay } = useUserStore()
  const { addExpense, addInstallments, updateExpense, addRecurring, expenses, categories } = useDataStore()
  const { setIsImportOpen, showMonth } = useUIStore()
  const month = useMonth()
  const amountInput = useRef<HTMLInputElement>(null)

  const savedInUsd = editing?.original_currency === 'USD' && editing.original_amount_cents != null
  const savedCents = editing ? Math.abs(savedInUsd ? editing.original_amount_cents! : editing.amount_cents) : 0
  const defaultCategoryId = () => lastUsedCategoryId(expenses, categories) ?? ''

  const [type, setType] = useState<Type>(editing?.transaction_type ?? 'expense')
  const [amount, setAmount] = useState(editing ? toAmountInput(savedCents) : '')
  const [description, setDescription] = useState(editing?.description ?? '')
  const [categoryId, setCategoryId] = useState(() => (editing ? (editing.category_id ?? '') : defaultCategoryId()))
  // Once the user taps a category, typing a description no longer changes it
  const [pickedCategory, setPickedCategory] = useState(!!editing)
  const [date, setDate] = useState(() => editing?.date ?? toDateKey())
  const [currency, setCurrency] = useState<'ARS' | 'USD'>(savedInUsd ? 'USD' : 'ARS')
  const [payment, setPayment] = useState<Expense['payment_method']>(editing?.payment_method ?? 'debit')
  const [installments, setInstallments] = useState(1)
  const [isSalary, setIsSalary] = useState(editing?.is_salary ?? false)
  // Income only: the expense this money pays back
  const [refundOf, setRefundOf] = useState<string | null>(editing?.refund_of ?? null)
  // Also saves it as a recurring transaction
  const [repeatMonthly, setRepeatMonthly] = useState(false)
  const [showMore, setShowMore] = useState(savedInUsd || !!editing?.refund_of)
  const [showAllCategories, setShowAllCategories] = useState(false)
  const [saving, setSaving] = useState(false)

  const types = typesFor(editing)
  const isExpense = type === 'expense'
  const isUsd = isExpense && currency === 'USD'
  const cents = parseAmountInput(amount)
  // Statements are always in pesos
  const canBeUsd = !editing?.account_id || savedInUsd
  const hasMore = type === 'income' || (isExpense && canBeUsd) || (type === 'savings' && !editing)
  // A salary or something that repeats every month isn't money coming back
  const canBeRefund = type === 'income' && !isSalary && !repeatMonthly
  const refundable = canBeRefund && showMore ? refundCandidates(expenses, { id: editing?.id, cents, date, chosenId: refundOf }) : []
  const savedRefundOf = editing?.refund_of ?? null
  const finalRefundOf = canBeRefund ? refundOf : null
  const toast = useToastStore((s) => s.addToast)

  // Learned from past entries: description suggestions and category order
  const index = useMemo(() => buildDescriptionIndex(expenses, type), [expenses, type])
  const ordered = useMemo(() => orderCategoriesByUsage(categories, expenses), [categories, expenses])
  const suggestions = suggestDescriptions(index, description)
  const preview = ordered.slice(0, CATEGORIES_PREVIEW)
  const selected = ordered.find((c) => c.id === categoryId)
  const chips = showAllCategories || ordered.length <= CATEGORIES_PREVIEW + 1 ? ordered : selected && !preview.includes(selected) ? [...preview, selected] : preview

  const changeType = (next: Type) => {
    setType(next)
    if (editing) return
    setCategoryId(next === 'expense' ? defaultCategoryId() : '')
    setPickedCategory(false)
    setRepeatMonthly(false)
    setInstallments(1)
  }

  const describe = (text: string) => {
    setDescription(text)
    // A description used before brings back its usual category (unless one was tapped)
    const remembered = isExpense && !pickedCategory && categoryForDescription(index, text)
    if (remembered && categories.some((c) => c.id === remembered)) setCategoryId(remembered)
  }

  const pressKey = (key: string) => setAmount((current) => formatAmountInput(key === '⌫' ? current.slice(0, -1) : current + key))

  const nextMonth = toDateKey(addMonths(startOfMonth(new Date()), 1))
  const firstInstallment = installmentBaseDate(date, billingDay)

  /** What's stored for an amount, at a given rate. Income is negative. */
  const amountFields = (rate: number) => {
    const arsCents = isUsd ? Math.round(cents * rate) : cents
    const usdCents = isUsd ? cents : Math.round(cents / rate)
    const sign = type === 'income' || (type === 'transfer' && editing!.amount_cents < 0) ? -1 : 1
    return {
      amount_cents: sign * arsCents,
      usd_amount_cents: sign * usdCents,
      currency: 'ARS',
      exchange_rate: rate,
    }
  }

  const saveEdit = async (cleanDescription: string) => {
    const amountChanged = cents !== savedCents || isUsd !== savedInUsd
    await updateExpense(editing!.id, {
      description: cleanDescription,
      date,
      transaction_type: type,
      category_id: isExpense ? categoryId || null : null,
      payment_method: payment,
      is_salary: type === 'income' && isSalary,
      // Keeps the rate it was saved with: using today's would change old months
      ...(amountChanged && {
        ...amountFields(editing!.exchange_rate || exchangeRate),
        original_currency: isUsd ? ('USD' as const) : null,
        original_amount_cents: isUsd ? cents : null,
      }),
      ...(finalRefundOf !== savedRefundOf && { refund_of: finalRefundOf }),
      // No longer one side of a transfer
      ...(type !== 'transfer' && editing!.transfer_group_id && { transfer_group_id: null }),
    })
  }

  const saveNew = async (cleanDescription: string, userId: string) => {
    let rate = exchangeRate
    if (!exchangeRateAvailable) {
      const fresh = await fetchExchangeRate()
      if (fresh === null) {
        toast('No se pudo obtener la cotización del dólar. Revisá tu conexión e intentá de nuevo.')
        return false
      }
      setExchangeRate(fresh)
      rate = fresh
    }
    const fields = amountFields(rate)

    if (isExpense && installments > 1) {
      await addInstallments({
        userId,
        description: cleanDescription,
        amountCents: fields.amount_cents,
        currency: 'ARS',
        exchangeRate: rate,
        usdAmountCents: fields.usd_amount_cents,
        categoryId,
        installmentCount: installments,
        baseDate: firstInstallment,
        billingDay,
      })
      return true
    }

    const shared = {
      transaction_type: type as 'expense' | 'income' | 'savings',
      category_id: isExpense ? categoryId : null,
      payment_method: isExpense ? payment : ('debit' as const),
      is_salary: type === 'income' && isSalary,
    }
    // The template goes first, so this entry can be tied to it as this month's
    // confirmation and the month isn't listed again as pending
    const period = date.slice(0, 7)
    const recurring = repeatMonthly
      ? await addRecurring(userId, {
          ...shared,
          description: cleanDescription,
          amount_cents: cents,
          currency: isUsd ? 'USD' : 'ARS',
          day_of_month: Number(date.slice(8)),
          start_period: period,
          skipped_periods: [],
          active: true,
        })
      : null
    await addExpense({
      ...shared,
      ...fields,
      ...(recurring && { recurring_id: recurring.id, recurring_period: period }),
      ...(finalRefundOf && { refund_of: finalRefundOf }),
      user_id: userId,
      description: cleanDescription,
      original_currency: isUsd ? 'USD' : undefined,
      original_amount_cents: isUsd ? cents : undefined,
      date,
      is_installment: false,
      status: 'paid',
      installment_group_id: null,
      installment_number: null,
      total_installments: null,
      installment_amount_cents: null,
    })
    return true
  }

  /** It may have gone to a month that isn't on screen. */
  const confirmSaved = () => {
    const saved = parseExpenseDate(installments > 1 ? firstInstallment : date)
    if (isSameMonth(saved, month)) return toast('Guardado', 'success')
    toast(`Guardado en ${format(saved, 'MMMM', { locale: es })}`, 'success', { action: { label: 'Ver', onClick: () => showMonth(saved) } })
  }

  const save = async (e: React.FormEvent) => {
    e.preventDefault()
    const cleanDescription = sanitizeDescription(description)
    if (!user || saving) return
    if (cents <= 0) return toast('Falta el monto')
    if ((isUsd ? cents * exchangeRate : cents) > MAX_AMOUNT_CENTS) return toast('El monto es demasiado grande')
    if (!cleanDescription) return toast('Falta la descripción')
    if (!date) return toast('Falta la fecha')
    if (isExpense && !categoryId && !editing) return toast('Elegí una categoría')

    setSaving(true)
    try {
      if (editing) await saveEdit(cleanDescription)
      else if (!(await saveNew(cleanDescription, user.id))) return
      onClose()
      confirmSaved()
    } catch (error) {
      // The store already showed it
      console.error('Error saving transaction:', error)
    } finally {
      setSaving(false)
    }
  }

  const remove = () => {
    onClose()
    void deleteWithUndo([editing!], 'Movimiento eliminado')
  }

  return (
    <Sheet
      title={editing ? 'Editar movimiento' : 'Carga rápida'}
      plain={!editing}
      onClose={onClose}
      busy={saving}
      keepOpen
      initialFocus={editing ? undefined : amountInput}
      aside={
        editing ? (
          <Button variant="destructive" size="icon" onClick={remove} disabled={saving} aria-label="Eliminar">
            <Trash2 />
          </Button>
        ) : (
          <Button
            variant="secondary"
            onClick={() => {
              onClose()
              setIsImportOpen(true)
            }}
          >
            <FileDown /> Importar archivo
          </Button>
        )
      }
      footer={
        <div className="space-y-2">
          {/* Only for touch: with a mouse there's a real keyboard */}
          <div className="hidden pointer-coarse:grid grid-cols-3 gap-1.5">
            {KEYS.map((key) => (
              <button
                key={key}
                type="button"
                aria-label={KEY_NAMES[key] ?? key}
                onClick={() => pressKey(key)}
                className="min-h-12 rounded-[14px] bg-muted text-[22px] font-medium active:bg-accent touch-manipulation"
              >
                {key}
              </button>
            ))}
          </div>
          <Button type="submit" form="entry-form" size="lg" disabled={saving} className="w-full">
            {saving ? 'Guardando...' : 'Guardar'}
          </Button>
        </div>
      }
    >
      <form id="entry-form" onSubmit={save} className="space-y-3">
        {types.length > 1 && <Segmented label="Tipo" value={type} options={types.map((t) => [t, TYPE_LABELS[t]] as const)} onChange={changeType} />}

        <label className={`flex items-baseline justify-center gap-2 py-2 font-bold tracking-[-0.03em] ${amount.length > 11 ? 'text-3xl' : 'text-[44px]'} leading-tight`}>
          <span>{isUsd ? 'US$' : '$'}</span>
          {/* The hidden copy makes the field exactly as wide as the number, so it stays centred */}
          <span className="inline-grid min-w-0">
            <span aria-hidden="true" className="col-start-1 row-start-1 invisible whitespace-pre pr-1">
              {amount || '0'}
            </span>
            <input
              ref={amountInput}
              size={1}
              // The keypad below replaces the phone's keyboard; a real one still works
              inputMode="none"
              autoComplete="off"
              aria-label={`Monto en ${isUsd ? 'dólares' : 'pesos'}`}
              placeholder="0"
              value={amount}
              onChange={(e) => setAmount(formatAmountInput(e.target.value))}
              className="col-start-1 row-start-1 w-full min-w-0 bg-transparent outline-none placeholder:text-muted-foreground"
            />
          </span>
        </label>

        <Input
          aria-label="Descripción"
          placeholder="¿En qué?"
          autoComplete="off"
          enterKeyHint="done"
          value={description}
          onChange={(e) => describe(e.target.value)}
          className="text-[17px] font-medium"
        />
        {suggestions.length > 0 && !editing && (
          <div className="flex gap-2 overflow-x-auto [scrollbar-width:none]" aria-label="Sugerencias">
            {suggestions.map((s) => (
              <button
                key={s.description}
                type="button"
                onClick={() => describe(s.description)}
                className="shrink-0 min-h-10 px-3 rounded-xl bg-muted text-sm hover:bg-accent"
              >
                {s.description}
              </button>
            ))}
          </div>
        )}

        {isExpense && (
          <div className="flex flex-wrap gap-2" role="radiogroup" aria-label="Categoría">
            {chips.map((c) => (
              <Chip
                key={c.id}
                radio
                selected={c.id === categoryId}
                onClick={() => {
                  setCategoryId(c.id)
                  setPickedCategory(true)
                }}
              >
                {c.icon} {c.name}
              </Chip>
            ))}
            {chips.length < ordered.length && (
              <Button variant="ghost" onClick={() => setShowAllCategories(true)} type="button">
                Otras
              </Button>
            )}
          </div>
        )}

        <div className="flex gap-2">
          {isExpense && (
            <Button
              type="button"
              variant="secondary"
              className="flex-1"
              aria-label={`Pagado con ${payment === 'debit' ? 'débito' : 'crédito'}. Cambiar`}
              onClick={() => {
                setPayment(payment === 'debit' ? 'credit' : 'debit')
                setInstallments(1)
              }}
            >
              {payment === 'debit' ? <Wallet /> : <CreditCard />}
              {payment === 'debit' ? 'Débito' : 'Crédito'}
            </Button>
          )}
          <DateButton date={date} onChange={setDate} />
          {hasMore && (
            <Button type="button" variant="secondary" className="flex-1" aria-expanded={showMore} onClick={() => setShowMore(!showMore)}>
              Más
            </Button>
          )}
        </div>

        {showMore && hasMore && (
          <div className="space-y-3">
            <div className="flex flex-wrap gap-2">
              {isExpense && !editing && (
                <Chip
                  selected={installments > 1}
                  onClick={() => {
                    setInstallments(installments > 1 ? 1 : 2)
                    setPayment('credit')
                    setRepeatMonthly(false)
                  }}
                >
                  En cuotas
                </Chip>
              )}
              {isExpense && canBeUsd && (
                <Chip selected={isUsd} onClick={() => setCurrency(isUsd ? 'ARS' : 'USD')}>
                  En dólares
                </Chip>
              )}
              {type === 'income' && (
                <Chip selected={isSalary} onClick={() => setIsSalary(!isSalary)}>
                  Es sueldo
                </Chip>
              )}
              {type === 'income' && (
                <Chip selected={date === nextMonth} onClick={() => setDate(date === nextMonth ? toDateKey() : nextMonth)}>
                  Cuenta para el mes que viene
                </Chip>
              )}
              {!editing && installments === 1 && (
                <Chip selected={repeatMonthly} onClick={() => setRepeatMonthly(!repeatMonthly)}>
                  Cada mes
                </Chip>
              )}
            </div>
            {refundable.length > 0 && (
              <label className="block space-y-1.5">
                <span className="block text-[13px] text-muted-foreground">¿Te devolvieron plata de un gasto? Se descuenta de lo que gastaste.</span>
                <select
                  value={refundOf ?? ''}
                  onChange={(e) => setRefundOf(e.target.value || null)}
                  className="w-full min-h-12 px-3 rounded-[14px] border border-input bg-card text-base"
                >
                  <option value="">No, es un ingreso</option>
                  {refundable.map((e) => (
                    <option key={e.id} value={e.id}>
                      {format(parseExpenseDate(e.date), 'd MMM', { locale: es })}, {e.description}, {formatCurrency(e.amount_cents, 'ARS', true)}
                    </option>
                  ))}
                </select>
              </label>
            )}
            {installments > 1 && (
              <div className="flex items-center gap-3">
                <select
                  aria-label="Cantidad de cuotas"
                  value={installments}
                  onChange={(e) => setInstallments(Number(e.target.value))}
                  className="min-h-12 px-3 rounded-[14px] border border-input bg-card text-base font-semibold"
                >
                  {Array.from({ length: MAX_INSTALLMENTS - 1 }, (_, i) => i + 2).map((n) => (
                    <option key={n} value={n}>
                      {n} cuotas
                    </option>
                  ))}
                </select>
                <p className="text-[13px] text-muted-foreground">
                  {cents > 0 && `De ${formatCurrency(Math.floor(cents / installments), isUsd ? 'USD' : 'ARS', true)}. `}
                  La primera, el {format(parseExpenseDate(`${firstInstallment.slice(0, 7)}-${String(billingDay).padStart(2, '0')}`), "d 'de' MMMM", { locale: es })}.
                </p>
              </div>
            )}
            {repeatMonthly && <p className="text-[13px] text-muted-foreground">Cada mes te lo vamos a mostrar en Inicio para confirmarlo.</p>}
          </div>
        )}
      </form>
    </Sheet>
  )
}

/** Looks like a button; tapping it opens the device's own date picker. */
function DateButton({ date, onChange }: { date: string; onChange: (date: string) => void }) {
  const label = !date ? 'Fecha' : date === toDateKey() ? 'Hoy' : format(parseExpenseDate(date), date.slice(0, 4) === toDateKey().slice(0, 4) ? 'd MMM' : 'd MMM yy', { locale: es })
  return (
    <div className="relative flex-1 min-h-11 rounded-xl bg-muted hover:bg-accent focus-within:outline-2 focus-within:outline-ring">
      <span aria-hidden="true" className="absolute inset-0 flex items-center justify-center gap-2 text-sm font-semibold pointer-events-none">
        <Calendar className="w-[18px] h-[18px]" />
        {label}
      </span>
      <input
        type="date"
        aria-label="Fecha"
        value={date}
        onChange={(e) => onChange(e.target.value)}
        onClick={(e) => e.currentTarget.showPicker?.()}
        className="absolute inset-0 w-full h-full opacity-0 cursor-pointer"
      />
    </div>
  )
}
