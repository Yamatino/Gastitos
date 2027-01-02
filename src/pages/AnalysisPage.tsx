import { useState } from 'react'
import { format, subMonths } from 'date-fns'
import { es } from 'date-fns/locale'
import { BudgetsSheet } from '../components/BudgetsSheet'
import { MonthHeader } from '../components/MonthHeader'
import { Button } from '../components/ui/button'
import { Card, IconTile } from '../components/ui/card'
import { useMoney } from '../hooks/useMoney'
import { useMonth } from '../hooks/useMonth'
import { aggregateByCategory, NO_CATEGORY } from '../lib/categoryAggregation'
import { getTrailingMonths, getUpcomingMonths, isInMonth, parseExpenseDate, sumInMonth, toDateKey } from '../lib/dateBuckets'
import { getActiveInstallmentGroups, isInstallmentPending } from '../lib/installments'
import { summarizeMonth } from '../lib/monthStats'
import { expectedBills } from '../lib/recurring'
import { applyRefunds } from '../lib/refunds'
import { toUsdCents } from '../lib/utils'
import { useDataStore } from '../stores/dataStore'
import { useUIStore } from '../stores/uiStore'
import { useUserStore } from '../stores/userStore'

const BAR_HEIGHT = 110
// Installment plans listed before "Ver todas"
const PLANS_PREVIEW = 3

export function AnalysisPage() {
  return (
    <div className="space-y-4">
      <MonthHeader />
      <Trend />
      <Categories />
      <SavingsGoal />
      <Installments />
    </div>
  )
}

/** The month in a sentence, next to the five before it. */
function Trend() {
  const { expenses: saved, recurring } = useDataStore()
  const exchangeRate = useUserStore((s) => s.exchangeRate)
  const showMonth = useUIStore((s) => s.showMonth)
  const { value, format: money, showUsd, hidden } = useMoney()
  const month = useMonth()

  const all = applyRefunds(saved).totals
  const today = new Date()
  const s = summarizeMonth(all, month, value, today, expectedBills(recurring, saved, month, exchangeRate, today))
  const difference = s.spentToDate - s.previousSpent
  const previousName = format(subMonths(month, 1), 'MMMM', { locale: es })
  const headline = s.isFutureMonth
    ? `Ya tenés ${money(s.spent)} comprometidos`
    : s.previousSpent === 0 || difference === 0
      ? `Gastaste ${money(s.spent)}`
      : `Gastaste ${money(Math.abs(difference))} ${difference < 0 ? 'menos' : 'más'} que en ${previousName}${s.isCurrentMonth ? ' a esta altura' : ''}`

  const expenses = all.filter((e) => e.transaction_type === 'expense')
  const months = getTrailingMonths(6, month).map((m) => ({ ...m, total: sumInMonth(expenses, (e) => e.date, m.monthStart, value) }))
  const highest = Math.max(...months.map((m) => m.total), 1)
  const unit = showUsd ? 100 : 100_000
  const short = (cents: number) => (hidden ? '•••' : Math.round(cents / unit).toLocaleString('es-AR'))

  return (
    <section className="px-1">
      <p className="mb-4 text-2xl leading-tight font-semibold tracking-[-0.01em]">{headline}</p>
      <div className="grid grid-cols-6 gap-2 items-end">
        {months.map((m, i) => {
          const isShown = i === months.length - 1
          return (
            <button
              key={m.key}
              onClick={() => showMonth(m.monthStart)}
              aria-label={`${format(m.monthStart, 'MMMM', { locale: es })}: ${money(m.total)}`}
              aria-current={isShown || undefined}
              className={`text-center rounded-lg ${isShown ? 'font-bold' : 'text-muted-foreground'}`}
            >
              <span className="block mb-1 text-xs">{short(m.total)}</span>
              <span className={`block rounded-lg ${isShown ? 'bg-brand' : 'bg-muted'}`} style={{ height: Math.max((m.total / highest) * BAR_HEIGHT, 4) }} />
              <span className="block mt-1.5 text-[13px] font-normal">{m.label}</span>
            </button>
          )
        })}
      </div>
      <p className="mt-2 text-[13px] text-muted-foreground">
        {showUsd ? 'En dólares' : 'En miles de pesos'}
        {s.projected !== null && `. A este ritmo, el mes cierra en ${money(Math.round(s.projected / 100) * 100)}`}
      </p>
    </section>
  )
}

function Categories() {
  const { expenses, categories } = useDataStore()
  const budgets = useUserStore((s) => s.budgets)
  const showMovements = useUIStore((s) => s.showMovements)
  const { value, format: money } = useMoney()
  const month = useMonth()
  const [showBudgets, setShowBudgets] = useState(false)

  const monthExpenses = applyRefunds(expenses).totals.filter((e) => e.transaction_type === 'expense' && isInMonth(parseExpenseDate(e.date), month))
  const rows = aggregateByCategory(monthExpenses, categories, () => true, value)
  // Budgets are set in pesos, whatever currency is on screen
  const spentArs = new Map(aggregateByCategory(monthExpenses, categories, () => true).map((c) => [c.categoryId, c.totalCents]))
  const total = rows.reduce((sum, c) => sum + c.totalCents, 0)

  return (
    <Card
      title="Categorías"
      aside={
        <Button variant="secondary" onClick={() => setShowBudgets(true)}>
          Presupuestos
        </Button>
      }
    >
      {rows.length === 0 && <p className="py-3 text-muted-foreground">No hay gastos en este mes.</p>}
      {rows.map((c) => {
        const budget = budgets[c.categoryId]
        const spent = spentArs.get(c.categoryId) ?? 0
        const isOver = !!budget && spent > budget
        const percent = Math.round((c.totalCents / total) * 100)
        const share = `${percent < 1 ? 'Menos del 1' : percent}% del total`
        const detail = isOver ? `${money(spent - budget, 'ARS')} por encima de ${money(budget, 'ARS')}` : budget ? `de ${money(budget, 'ARS')}` : share
        return (
          <button key={c.categoryId} onClick={() => showMovements({ categoryIds: [c.categoryId] })} className="block w-full py-2.5 text-left rounded-lg">
            <span className="flex justify-between gap-3">
              <span className="font-medium">
                {c.icon} {c.name}
              </span>
              <span className="font-semibold whitespace-nowrap">{money(c.totalCents)}</span>
            </span>
            <span className="block h-2 mt-1.5 mb-1 rounded bg-muted overflow-hidden">
              <span
                className="block h-full rounded"
                style={{ width: `${Math.min((budget ? spent / budget : c.totalCents / total) * 100, 100)}%`, backgroundColor: c.color }}
              />
            </span>
            <span className={`block text-[13px] ${isOver || c.categoryId === NO_CATEGORY ? 'text-warning' : 'text-muted-foreground'}`}>{detail}</span>
          </button>
        )
      })}
      {showBudgets && <BudgetsSheet onClose={() => setShowBudgets(false)} />}
    </Card>
  )
}

/** Only for those who set a goal in Ajustes. */
function SavingsGoal() {
  const expenses = useDataStore((s) => s.expenses)
  const { monthlySavingsGoalUSD: goal, exchangeRate } = useUserStore()
  const { format: money } = useMoney()
  const month = useMonth()
  if (goal <= 0) return null

  const savings = expenses.filter((e) => e.transaction_type === 'savings')
  const saved = sumInMonth(savings, (e) => e.date, month, (e) => toUsdCents(e, exchangeRate, toDateKey()))
  const isMet = saved >= goal * 100

  return (
    <Card title="Ahorro" aside={<span className="font-semibold">{money(saved, 'USD')}</span>}>
      <div className="h-2 mt-2 mb-1.5 rounded bg-muted overflow-hidden">
        <div className="h-full rounded bg-success" style={{ width: `${Math.min((saved / (goal * 100)) * 100, 100)}%` }} />
      </div>
      <p className={`text-[13px] ${isMet ? 'text-success' : 'text-muted-foreground'}`}>
        {isMet ? 'Llegaste a tu meta de' : 'de tu meta de'} {money(goal * 100, 'USD')}
      </p>
    </Card>
  )
}

/** What's still to be paid, from today on, whatever month is on screen. */
function Installments() {
  const expenses = useDataStore((s) => s.expenses)
  const categories = useDataStore((s) => s.categories)
  const setEntry = useUIStore((s) => s.setEntry)
  const { value, format: money } = useMoney()
  const [showAll, setShowAll] = useState(false)

  const pending = expenses.filter((e) => isInstallmentPending(e))
  const plans = getActiveInstallmentGroups(expenses)
  if (plans.length === 0) return null

  return (
    <Card title="Cuotas que vienen" aside={<span className="font-semibold">{money(pending.reduce((sum, e) => sum + value(e), 0))}</span>}>
      <dl className="grid grid-cols-2 min-[420px]:grid-cols-4 gap-2 my-3">
        {getUpcomingMonths(4).map((m) => (
          <div key={m.key} className="py-2.5 px-1 rounded-xl bg-muted text-center">
            <dt className="text-[13px] text-muted-foreground">{m.label}</dt>
            <dd className="text-sm font-semibold">{money(sumInMonth(pending, (e) => e.date, m.monthStart, value))}</dd>
          </div>
        ))}
      </dl>
      {(showAll ? plans : plans.slice(0, PLANS_PREVIEW)).map((plan) => {
        const next = pending.find((e) => e.installment_group_id === plan.groupId && e.installment_number === plan.currentNumber)
        return (
          <button key={plan.groupId} onClick={() => next && setEntry(next)} className="w-full flex items-center gap-3 py-2 text-left rounded-xl">
            <IconTile>{categories.find((c) => c.id === plan.categoryId)?.icon ?? '❔'}</IconTile>
            <span className="flex-1 min-w-0">
              <span className="block font-medium break-words">{plan.description}</span>
              <span className="block text-[13px] text-muted-foreground">
                {plan.paidCount} de {plan.totalInstallments} pagadas
              </span>
            </span>
            {next && <span className="font-semibold whitespace-nowrap">{money(value(next))}</span>}
          </button>
        )
      })}
      {plans.length > PLANS_PREVIEW && (
        <Button variant="ghost" onClick={() => setShowAll(!showAll)} className="w-full">
          {showAll ? 'Ver menos' : `Ver todas (${plans.length})`}
        </Button>
      )}
    </Card>
  )
}
