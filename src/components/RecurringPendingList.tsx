import { useState } from 'react'
import { format } from 'date-fns'
import { es } from 'date-fns/locale'
import { CalendarCheck } from 'lucide-react'
import { useDataStore } from '../stores/dataStore'
import { useUserStore } from '../stores/userStore'
import { useToastStore } from '../stores/toastStore'
import { fetchExchangeRate } from '../lib/api'
import { parseExpenseDate } from '../lib/dateBuckets'
import { getPendingRecurring, type PendingRecurring } from '../lib/recurring'
import { formatAmountInput, parseAmountInput, toAmountInput } from '../lib/utils'
import { Button } from './ui/button'

// Rows shown before "Ver todos"
const PREVIEW_COUNT = 3

/** Recurring transactions due this month (and missed recent months), each confirmed with one tap. */
export function RecurringPendingList() {
  const { recurring, expenses } = useDataStore()
  const [showAll, setShowAll] = useState(false)

  const pending = getPendingRecurring(recurring, expenses)
  const visible = showAll ? pending : pending.slice(0, PREVIEW_COUNT)

  return (
    <>
      {visible.map((p) => (
        <PendingRow key={`${p.recurring.id}:${p.period}`} pending={p} />
      ))}
      {pending.length > PREVIEW_COUNT && (
        <Button variant="ghost" onClick={() => setShowAll(!showAll)} className="w-full">
          {showAll ? 'Ver menos' : `Ver todos (${pending.length})`}
        </Button>
      )}
    </>
  )
}

function PendingRow({ pending }: { pending: PendingRecurring }) {
  const { recurring, dueDate, isOverdue } = pending
  const { confirmRecurring, skipRecurring } = useDataStore()
  const { user, exchangeRate, exchangeRateAvailable, setExchangeRate } = useUserStore()
  // Starts at the template amount; editable for bills that change month to month
  const [amount, setAmount] = useState(() => toAmountInput(recurring.amount_cents))
  const [busy, setBusy] = useState(false)

  const isUsd = recurring.currency === 'USD'
  const dueLabel = format(parseExpenseDate(dueDate), "d 'de' MMMM", { locale: es })

  const handleConfirm = async () => {
    if (!user) return
    const amountCents = parseAmountInput(amount)
    if (amountCents <= 0) return
    setBusy(true)
    try {
      // The rate is stored on the transaction, so don't record one with the placeholder
      let rate = exchangeRate
      if (!exchangeRateAvailable) {
        const fresh = await fetchExchangeRate()
        if (fresh === null) {
          useToastStore.getState().addToast('No se pudo obtener la cotización del dólar. Revisá tu conexión e intentá de nuevo.')
          return
        }
        setExchangeRate(fresh)
        rate = fresh
      }
      await confirmRecurring(pending, amountCents, rate, user.id)
      useToastStore.getState().addToast(`${recurring.description} registrado`, 'success')
    } catch {
      // The store already showed the error
    } finally {
      setBusy(false)
    }
  }

  const handleSkip = async () => {
    setBusy(true)
    try {
      await skipRecurring(pending)
    } catch {
      // The store already showed the error
    } finally {
      setBusy(false)
    }
  }

  return (
    <div className="py-2">
      <div className="flex items-center gap-3">
        <CalendarCheck className="shrink-0 w-5 h-5 text-warning" />
        <div className="flex-1 min-w-0">
          <p className="font-medium break-words">{recurring.description}</p>
          <p className="text-[13px] text-muted-foreground">
            {recurring.transaction_type === 'income' ? 'Ingreso fijo' : recurring.transaction_type === 'savings' ? 'Ahorro fijo' : 'Gasto fijo'},{' '}
            {isOverdue ? 'venció' : 'vence'} el {dueLabel}
          </p>
        </div>
      </div>
      <div className="flex flex-wrap items-center gap-2 mt-2 min-[420px]:pl-8">
        {/* Never narrower than its number: on a small phone the buttons go below instead */}
        <div className="relative flex-1 text-base" style={{ minWidth: `calc(${amount.length}ch + ${isUsd ? 3.5 : 2.5}rem)` }}>
          <span className="absolute left-3 top-1/2 -translate-y-1/2 text-sm text-muted-foreground">
            {isUsd ? 'US$' : '$'}
          </span>
          <input
            type="text"
            inputMode="decimal"
            aria-label={`Monto de ${recurring.description}`}
            value={amount}
            onChange={(e) => setAmount(formatAmountInput(e.target.value))}
            className={`w-full min-h-11 ${isUsd ? 'pl-11' : 'pl-7'} pr-2 bg-background border border-input rounded-xl text-base`}
          />
        </div>
        <div className="flex gap-2 ml-auto">
          <Button variant="ghost" onClick={handleSkip} disabled={busy} className="px-2">
            Omitir
          </Button>
          <Button variant="secondary" onClick={handleConfirm} disabled={busy || parseAmountInput(amount) <= 0}>
            Confirmar
          </Button>
        </div>
      </div>
    </div>
  )
}
