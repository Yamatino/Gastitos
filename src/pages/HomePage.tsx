import { format, subMonths } from 'date-fns'
import { es } from 'date-fns/locale'
import { Eye, EyeOff, FileDown, Tag } from 'lucide-react'
import type { ReactNode } from 'react'
import { MonthHeader } from '../components/MonthHeader'
import { RecurringPendingList } from '../components/RecurringPendingList'
import { TransactionRow } from '../components/TransactionRow'
import { Button } from '../components/ui/button'
import { Card } from '../components/ui/card'
import { useMoney } from '../hooks/useMoney'
import { useMonth } from '../hooks/useMonth'
import { NO_CATEGORY } from '../lib/categoryAggregation'
import { isInMonth, parseExpenseDate, toDateKey } from '../lib/dateBuckets'
import { accountsToImport, longDay } from '../lib/importStatus'
import { percentChange, summarizeMonth } from '../lib/monthStats'
import { getPendingRecurring } from '../lib/recurring'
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
  const expenses = useDataStore((s) => s.expenses)
  const { toggleHideTotalAmount, toggleShowUsd } = useUserStore()
  const { value, format: money, showUsd, hidden } = useMoney()

  const s = summarizeMonth(applyRefunds(expenses).totals, month, value)
  const left = s.income - s.spent - s.savings
  const change = percentChange(s.spentToDate, s.previousSpent)
  const previousName = format(subMonths(month, 1), 'MMMM', { locale: es })
  const percent = Math.round(Math.abs(change ?? 0))
  const isLess = (change ?? 0) < 0
  // With more spent than earned, the bar shows how the spending splits
  const whole = Math.max(s.income, s.spent + s.savings)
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
            aria-label={`Gastos ${share(s.spent)}%, ahorro ${share(s.savings)}%, disponible ${share(Math.max(left, 0))}%`}
            className="flex gap-[3px] h-3.5 rounded-[7px] overflow-hidden"
          >
            {s.spent > 0 && <span className="bg-brand rounded-sm" style={{ flexGrow: s.spent, flexBasis: 0 }} />}
            {s.savings > 0 && <span className="bg-success rounded-sm" style={{ flexGrow: s.savings, flexBasis: 0 }} />}
            {left > 0 && <span className="bg-accent rounded-sm" style={{ flexGrow: left, flexBasis: 0 }} />}
          </div>
          <dl className="grid grid-cols-[repeat(3,auto)] justify-between gap-2">
            <Figure label="Ingresos">{money(s.income)}</Figure>
            <Figure label="Ahorro" tone="text-success">{money(s.savings)}</Figure>
            <Figure label={left < 0 ? 'Te pasaste' : 'Te queda'} tone={left < 0 ? 'text-warning' : undefined}>{money(Math.abs(left))}</Figure>
          </dl>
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
