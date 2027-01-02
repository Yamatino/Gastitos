import { format, subMonths } from 'date-fns'
import { es } from 'date-fns/locale'
import { Eye, EyeOff, FileDown, Tag } from 'lucide-react'
import type { ReactNode } from 'react'
import { MonthHeader } from '../components/MonthHeader'
import { RecurringPendingList } from '../components/RecurringPendingList'
import { TransactionRow } from '../components/TransactionRow'
import { Button } from '../components/ui/button'
import { Card, IconTile } from '../components/ui/card'
import { useMoney } from '../hooks/useMoney'
import { useMonth } from '../hooks/useMonth'
import { budgetAlerts } from '../lib/budgets'
import { NO_CATEGORY } from '../lib/categoryAggregation'
import { isInMonth, parseExpenseDate, toDateKey } from '../lib/dateBuckets'
import { accountsToImport, longDay } from '../lib/importStatus'
import { percentChange, summarizeMonth } from '../lib/monthStats'
import { expectedBills, getPendingRecurring } from '../lib/recurring'
import { applyRefunds } from '../lib/refunds'
import { useDataStore } from '../stores/dataStore'
import { useUIStore } from '../stores/uiStore'
import { useUserStore } from '../stores/userStore'

const RECENT_COUNT = 5

export function HomePage() {
  const expenses = useDataStore((s) => s.expenses)
  const showMovements = useUIStore((s) => s.showMovements)
  const month = useMonth()
  const todayKey = toDateKey()
  const inMonth = expenses.filter((e) => isInMonth(parseExpenseDate(e.date), month))
  // Newest first, leaving out installments still to come
  const recent = inMonth
    .filter((e) => e.date <= todayKey)
    .sort((a, b) => b.date.localeCompare(a.date) || b.created_at.localeCompare(a.created_at))
    .slice(0, RECENT_COUNT)

  return (
    <div className="space-y-4">
      <MonthHeader />
      <MonthSummary month={month} />
      <TodoCard month={month} />
      {isInMonth(new Date(), month) && <BudgetWarnings month={month} />}
      <Card
        title="Últimos movimientos"
        aside={
          inMonth.length > 0 && (
            <Button variant="ghost" onClick={() => showMovements()} className="-mr-3.5">
              Ver todos
            </Button>
          )
        }
      >
        {recent.length > 0 ? (
          recent.map((e) => <TransactionRow key={e.id} expense={e} />)
        ) : (
          <p className="py-4 text-muted-foreground">Todavía no hay movimientos en este mes.</p>
        )}
      </Card>
    </div>
  )
}

function MonthSummary({ month }: { month: Date }) {
  const { expenses, recurring } = useDataStore()
  const { toggleHideTotalAmount, toggleShowUsd, exchangeRate } = useUserStore()
  const { value, format: money, showUsd, hidden } = useMoney()

  const today = new Date()
  const s = summarizeMonth(applyRefunds(expenses).totals, month, value, today, expectedBills(recurring, expenses, month, exchangeRate, today))
  const left = s.available
  // Nothing was overspent yet, but the bills still to come don't fit
  const isShortForBills = left < 0 && left + s.pendingBills >= 0
  const leftLabel = isShortForBills ? 'Te falta' : left < 0 ? 'Te pasaste' : s.isCurrentMonth ? 'Podés gastar' : 'Te queda'
  // Whole pesos: centavos are noise in an estimate
  const perDay = s.availablePerDay && (showUsd ? s.availablePerDay : Math.floor(s.availablePerDay / 100) * 100)
  const change = percentChange(s.spentToDate, s.previousSpent)
  const previousName = format(subMonths(month, 1), 'MMMM', { locale: es })
  const percent = Math.round(Math.abs(change ?? 0))
  const isLess = (change ?? 0) < 0
  // With more spent than earned, the bar shows how the spending splits
  const whole = Math.max(s.income, s.spent + s.savings + s.pendingBills)
  const share = (part: number) => Math.round((part / whole) * 100)

  return (
    <section className="px-1 pb-2 space-y-3.5">
      <div className="flex items-center justify-between">
        <span className="text-muted-foreground">{s.isFutureMonth ? 'Ya comprometido' : 'Gastaste'}</span>
        <div className="flex gap-2">
          <Button variant="secondary" size="icon" onClick={toggleHideTotalAmount} aria-label={hidden ? 'Mostrar montos' : 'Ocultar montos'}>
            {hidden ? <EyeOff /> : <Eye />}
          </Button>
          <Button variant="secondary" onClick={toggleShowUsd} aria-label={`Montos en ${showUsd ? 'dólares' : 'pesos'}. Cambiar moneda`}>
            {showUsd ? 'USD' : 'ARS'}
          </Button>
        </div>
      </div>
      <p className="text-[clamp(1.75rem,10.5vw,2.75rem)] leading-none font-bold tracking-[-0.03em]">{money(s.spent)}</p>
      {change !== null && !s.isFutureMonth && (
        <p className={`font-medium ${percent === 0 ? 'text-muted-foreground' : isLess ? 'text-success' : 'text-warning'}`}>
          {percent === 0 ? 'Lo mismo' : `${percent}% ${isLess ? 'menos' : 'más'}`} que en {previousName}
          {s.isCurrentMonth && ' a esta altura'}
        </p>
      )}
      {s.income > 0 && (
        <>
          <div
            role="img"
            aria-label={`Gastos ${share(s.spent)}%, ahorro ${share(s.savings)}%, ${s.pendingBills > 0 ? `gastos fijos por pagar ${share(s.pendingBills)}%, ` : ''}disponible ${share(Math.max(left, 0))}%`}
            className="flex gap-[3px] h-3.5 rounded-[7px] overflow-hidden"
          >
            {s.spent > 0 && <span className="bg-brand rounded-sm" style={{ flexGrow: s.spent, flexBasis: 0 }} />}
            {s.savings > 0 && <span className="bg-success rounded-sm" style={{ flexGrow: s.savings, flexBasis: 0 }} />}
            {s.pendingBills > 0 && <span className="bg-brand/45 rounded-sm" style={{ flexGrow: s.pendingBills, flexBasis: 0 }} />}
            {left > 0 && <span className="bg-accent rounded-sm" style={{ flexGrow: left, flexBasis: 0 }} />}
          </div>
          <dl className="grid grid-cols-[repeat(3,auto)] justify-between gap-2">
            <Figure label="Ingresos">{money(s.income)}</Figure>
            <Figure label="Ahorro" tone="text-success">{money(s.savings)}</Figure>
            <Figure label={leftLabel} tone={left < 0 ? 'text-warning' : undefined}>{money(Math.abs(left))}</Figure>
          </dl>
          {(!!perDay || s.pendingBills > 0) && (
            <p className="text-[13px] text-muted-foreground">
              {[
                perDay && `Son ${money(perDay)} por día hasta fin de mes.`,
                s.pendingBills > 0 && `Ya descontamos ${money(s.pendingBills)} de gastos fijos por pagar.`,
              ]
                .filter(Boolean)
                .join(' ')}
            </p>
          )}
        </>
      )}
    </section>
  )
}

function Figure({ label, tone = 'text-muted-foreground', children }: { label: string; tone?: string; children: ReactNode }) {
  return (
    <div>
      <dt className={`text-[13px] ${tone}`}>{label}</dt>
      <dd className="text-[15px] font-semibold whitespace-nowrap">{children}</dd>
    </div>
  )
}

/** What needs the user: statements to import, expenses without category, bills to confirm. */
function TodoCard({ month }: { month: Date }) {
  const { importData, recurring, expenses } = useDataStore()
  const { setIsImportOpen, showMovements } = useUIStore()
  const { value, format: money } = useMoney()

  const toImport = importData ? accountsToImport(importData) : []
  const hasNoImports = importData?.imports.length === 0
  const uncategorized = applyRefunds(expenses).totals.filter(
    (e) => e.transaction_type === 'expense' && !e.category_id && isInMonth(parseExpenseDate(e.date), month)
  )
  const pending = getPendingRecurring(recurring, expenses)
  if (toImport.length + uncategorized.length + pending.length === 0 && !hasNoImports) return null

  const importButton = (
    <Button variant="secondary" onClick={() => setIsImportOpen(true)}>
      Importar
    </Button>
  )

  return (
    <Card title="Para resolver">
      {hasNoImports && (
        <Todo icon={<FileDown />} title="Importá tus movimientos" detail="De Banco Nación o Mercado Pago" action={importButton} />
      )}
      {toImport.map(({ account, until }) => (
        <Todo key={account.id} icon={<FileDown />} title={`Importar ${account.name}`} detail={`Está al día hasta el ${longDay(until)}`} action={importButton} />
      ))}
      {uncategorized.length > 0 && (
        <Todo
          icon={<Tag />}
          title={`${uncategorized.length} ${uncategorized.length === 1 ? 'gasto' : 'gastos'} sin categoría`}
          detail={`${uncategorized.length === 1 ? 'Es de' : 'Suman'} ${money(uncategorized.reduce((sum, e) => sum + value(e), 0))}`}
          action={
            <Button variant="secondary" onClick={() => showMovements({ categoryIds: [NO_CATEGORY] })}>
              Ver
            </Button>
          }
        />
      )}
      <RecurringPendingList />
    </Card>
  )
}

/** Categories close to this month's limit or past it, while there's still time to slow down. */
function BudgetWarnings({ month }: { month: Date }) {
  const { expenses, categories } = useDataStore()
  const budgets = useUserStore((s) => s.budgets)
  const showMovements = useUIStore((s) => s.showMovements)
  const { format: money } = useMoney()
  const alerts = budgetAlerts(applyRefunds(expenses).totals, categories, budgets, month)
  if (alerts.length === 0) return null

  return (
    <Card title="Presupuestos">
      {alerts.map((c) => {
        const left = c.budgetCents - c.totalCents
        const limit = money(c.budgetCents, 'ARS')
        return (
          <button key={c.categoryId} onClick={() => showMovements({ categoryIds: [c.categoryId] })} className="w-full flex items-center gap-3 py-2 text-left rounded-xl">
            <IconTile>{c.icon}</IconTile>
            <span className="flex-1 min-w-0">
              <span className="block font-medium">{c.name}</span>
              <span className={`block text-[13px] ${left < 0 ? 'text-warning' : 'text-muted-foreground'}`}>
                {left < 0 ? `${money(-left, 'ARS')} por encima de ${limit}` : left === 0 ? `Llegaste al límite de ${limit}` : `Te quedan ${money(left, 'ARS')} de ${limit}`}
              </span>
            </span>
          </button>
        )
      })}
    </Card>
  )
}

function Todo({ icon, title, detail, action }: { icon: ReactNode; title: string; detail: string; action: ReactNode }) {
  return (
    <div className="flex items-center gap-3 py-2">
      <span className="shrink-0 text-warning [&_svg]:w-5 [&_svg]:h-5">{icon}</span>
      <div className="flex-1 min-w-0">
        <p className="font-medium">{title}</p>
        <p className="text-[13px] text-muted-foreground">{detail}</p>
      </div>
      {action}
    </div>
  )
}
