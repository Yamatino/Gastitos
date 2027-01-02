import { useState } from 'react'
import { format } from 'date-fns'
import { es } from 'date-fns/locale'
import { Search, SlidersHorizontal } from 'lucide-react'
import { MonthHeader } from '../components/MonthHeader'
import { TransactionRow } from '../components/TransactionRow'
import { Button } from '../components/ui/button'
import { Card } from '../components/ui/card'
import { Chip } from '../components/ui/choice'
import { Input } from '../components/ui/input'
import { useMoney } from '../hooks/useMoney'
import { useMonth } from '../hooks/useMonth'
import { NO_CATEGORY } from '../lib/categoryAggregation'
import { isInMonth, parseExpenseDate } from '../lib/dateBuckets'
import { applyRefunds } from '../lib/refunds'
import { countActiveFilters, EMPTY_FILTERS, matchesFilters } from '../lib/transactionFilters'
import { formatAmountInput, parseAmountInput, toAmountInput } from '../lib/utils'
import type { Expense } from '../services/supabase'
import { useDataStore } from '../stores/dataStore'
import { useUIStore } from '../stores/uiStore'

const TYPE_TABS = [
  [null, 'Todos'],
  ['expense', 'Gastos'],
  ['income', 'Ingresos'],
  ['savings', 'Ahorro'],
  ['transfer', 'Transferencias'],
] as const

// Keeps a search through years of history quick to draw
const MAX_ROWS = 200

const plain = (text: string) => text.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase()

export function MovementsPage() {
  const expenses = useDataStore((s) => s.expenses)
  const categories = useDataStore((s) => s.categories)
  const { searchQuery, setSearchQuery, filters, setFilters } = useUIStore()
  const { value, format: money } = useMoney()
  const month = useMonth()
  // The type has its own buttons, so it isn't counted here
  const extraFilters = countActiveFilters({ ...filters, types: [] })
  const [showFilters, setShowFilters] = useState(false)

  // A search looks through every month: a match in another one would seem lost otherwise
  const query = plain(searchQuery.trim())
  const categoryName = (e: Expense) => categories.find((c) => c.id === e.category_id)?.name ?? ''
  const matches = expenses
    .filter((e) => (query ? plain(`${e.description} ${categoryName(e)}`).includes(query) : isInMonth(parseExpenseDate(e.date), month)))
    .filter((e) => matchesFilters(e, filters))
    .sort((a, b) => b.date.localeCompare(a.date) || b.created_at.localeCompare(a.created_at))
  const visible = matches.slice(0, MAX_ROWS)
  const matchIds = new Set(matches.map((e) => e.id))
  const spent = applyRefunds(expenses)
    .totals.filter((e) => e.transaction_type === 'expense' && matchIds.has(e.id))
    .reduce((sum, e) => sum + value(e), 0)

  const days = new Map<string, Expense[]>()
  visible.forEach((e) => days.set(e.date, [...(days.get(e.date) ?? []), e]))

  return (
    <div className="space-y-4">
      <MonthHeader />

      <div className="flex gap-2">
        <div className="relative flex-1">
          <Search className="absolute left-3.5 top-1/2 -translate-y-1/2 w-[18px] h-[18px] text-muted-foreground" />
          <Input
            type="search"
            aria-label="Buscar movimientos"
            placeholder="Buscar en todos los meses"
            value={searchQuery}
            onChange={(e) => setSearchQuery(e.target.value)}
            className="pl-11"
          />
        </div>
        <Button
          variant="secondary"
          onClick={() => setShowFilters(!showFilters)}
          aria-expanded={showFilters}
          aria-label={`Filtros${extraFilters > 0 ? `, ${extraFilters} en uso` : ''}`}
          className={`min-h-12 min-w-12 rounded-[14px] ${extraFilters > 0 ? 'text-brand' : ''}`}
        >
          <SlidersHorizontal />
          {extraFilters > 0 && extraFilters}
        </Button>
      </div>

      <div role="group" aria-label="Tipo de movimiento" className="flex gap-1.5 overflow-x-auto -mx-4 px-4 py-0.5 [scrollbar-width:none]">
        {TYPE_TABS.map(([type, label]) => {
          const isOn = type ? filters.types.includes(type) : filters.types.length === 0
          return (
            <button
              key={label}
              aria-pressed={isOn}
              onClick={() => setFilters({ ...filters, types: type ? [type] : [] })}
              className={`flex-auto min-h-11 px-2.5 rounded-xl text-[13px] font-semibold whitespace-nowrap ${
                isOn ? 'bg-primary text-primary-foreground' : 'bg-card text-muted-foreground hover:bg-muted'
              }`}
            >
              {label}
            </button>
          )
        })}
      </div>

      {showFilters && <FilterPanel />}

      {(query || extraFilters > 0) && matches.length > 0 && (
        <p className="text-[13px] text-muted-foreground">
          {matches.length} {matches.length === 1 ? 'movimiento' : 'movimientos'}
          {spent > 0 && `, ${money(spent)} en gastos`}
          {extraFilters > 0 && (
            <button onClick={() => setFilters(EMPTY_FILTERS)} className="ml-2 py-2 font-semibold text-brand">
              Quitar filtros
            </button>
          )}
        </p>
      )}

      {visible.length === 0 ? (
        <div className="py-8 text-center text-muted-foreground">
          <p>{query || extraFilters > 0 || filters.types.length > 0 ? 'No encontramos movimientos así.' : 'Todavía no hay movimientos en este mes.'}</p>
          {extraFilters > 0 && (
            <Button variant="ghost" onClick={() => setFilters(EMPTY_FILTERS)} className="mt-2">
              Quitar filtros
            </Button>
          )}
        </div>
      ) : (
        <div className="space-y-3.5">
          {Array.from(days, ([date, rows]) => (
            <section key={date}>
              <h2 className="text-[13px] font-medium text-muted-foreground first-letter:uppercase">
                {format(parseExpenseDate(date), query ? "EEEE d 'de' MMMM 'de' yyyy" : 'EEEE d', { locale: es })}
              </h2>
              {rows.map((e) => (
                <TransactionRow key={e.id} expense={e} />
              ))}
            </section>
          ))}
          {matches.length > MAX_ROWS && (
            <p className="text-center text-[13px] text-muted-foreground">Se muestran los {MAX_ROWS} más recientes. Escribí algo más para encontrar el resto.</p>
          )}
        </div>
      )}
    </div>
  )
}

function FilterPanel() {
  const categories = useDataStore((s) => s.categories)
  const { filters, setFilters } = useUIStore()
  const toggleCategory = (id: string) =>
    setFilters({
      ...filters,
      categoryIds: filters.categoryIds.includes(id) ? filters.categoryIds.filter((c) => c !== id) : [...filters.categoryIds, id],
    })

  return (
    <Card>
      <div className="space-y-4">
        <div className="flex flex-wrap gap-2" role="group" aria-label="Categoría">
          {[...categories, { id: NO_CATEGORY, icon: '❔', name: 'Sin categoría' }].map((c) => (
            <Chip key={c.id} selected={filters.categoryIds.includes(c.id)} onClick={() => toggleCategory(c.id)}>
              {c.icon} {c.name}
            </Chip>
          ))}
        </div>
        <div className="flex gap-2" role="group" aria-label="Forma de pago">
          {([['debit', 'Débito'], ['credit', 'Crédito']] as const).map(([payment, label]) => (
            <Chip key={payment} selected={filters.payment === payment} onClick={() => setFilters({ ...filters, payment: filters.payment === payment ? null : payment })}>
              {label}
            </Chip>
          ))}
        </div>
        <div className="grid grid-cols-2 gap-2">
          <AmountLimit label="Desde" cents={filters.minCents} onChange={(minCents) => setFilters({ ...filters, minCents })} />
          <AmountLimit label="Hasta" cents={filters.maxCents} onChange={(maxCents) => setFilters({ ...filters, maxCents })} />
        </div>
      </div>
    </Card>
  )
}

function AmountLimit({ label, cents, onChange }: { label: string; cents: number | null; onChange: (cents: number | null) => void }) {
  const [text, setText] = useState(cents === null ? '' : toAmountInput(cents))
  // Cleared from outside ("Quitar filtros")
  const shown = cents === null ? '' : text
  return (
    <Input
      inputMode="decimal"
      aria-label={`Monto ${label.toLowerCase()}, en pesos`}
      placeholder={`${label} $`}
      value={shown}
      onChange={(e) => {
        const next = formatAmountInput(e.target.value)
        setText(next)
        onChange(next ? parseAmountInput(next) : null)
      }}
    />
  )
}
