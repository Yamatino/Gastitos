import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { addDays, format } from 'date-fns'
import { es } from 'date-fns/locale'
import { Check, FileUp, Lock, TriangleAlert } from 'lucide-react'
import { useDataStore } from '../stores/dataStore'
import { useUIStore } from '../stores/uiStore'
import { useUserStore } from '../stores/userStore'
import { fetchRatesSince, saveImport, showErrorAlert, undoImport, type ImportData } from '../lib/api'
import { parseExpenseDate, toDateKey } from '../lib/dateBuckets'
import { orderCategoriesByUsage } from '../lib/entrySuggestions'
import { importedUntil, longDay } from '../lib/importStatus'
import { allowedTypes, billDecision, buildImportPayload, buildImportPlan, type Decision, type ImportPlan, type PlannedMovement } from '../lib/importPlan'
import { parseStatement, PROVIDERS, StatementError, type Statement } from '../lib/statements'
import { formatCurrency } from '../lib/utils'
import type { Account, Category, ImportRecord } from '../services/supabase'
import { Button } from './ui/button'
import { Sheet } from './ui/sheet'

type Review = { fileName: string; statement: Statement; account: Account | null; plan: ImportPlan; missingFrom: string | null }
/** What the user chose in the review */
type Choices = { decisions: Map<string, Decision>; notManual: Set<string>; notBill: Set<string>; remember: Set<string> }
type Result = { importId: string; accountName: string; periodEnd: string; added: number; matched: number; transfers: number }

const shortDate = (date: string) => format(parseExpenseDate(date), 'd MMM', { locale: es })
const money = (cents: number) => formatCurrency(Math.abs(cents), 'ARS', true)
const plural = (count: number, one: string, many: string) => `${count} ${count === 1 ? one : many}`

/** Import a bank or Mercado Pago statement: choose the file, review it, save it. Mount it only while open. */
export function ImportSheet({ onClose }: { onClose: () => void }) {
  const user = useUserStore((s) => s.user)
  const exchangeRate = useUserStore((s) => s.exchangeRate)
  const { expenses, categories, recurring, fetchExpenses, loadImportData } = useDataStore()
  // Loaded again on every opening: another device may have imported since
  const [data, setData] = useState<ImportData | null>(null)
  const [loadFailed, setLoadFailed] = useState(false)
  const [fileError, setFileError] = useState<string | null>(null)
  const [review, setReview] = useState<Review | null>(null)
  const [result, setResult] = useState<Result | null>(null)
  const [busy, setBusy] = useState(false)
  const userId = user?.id

  const loadData = useCallback(async () => {
    if (!userId) return
    setLoadFailed(false)
    try {
      setData(await loadImportData(userId))
    } catch (error) {
      console.error('Error loading import data:', error)
      setLoadFailed(true)
    }
  }, [userId, loadImportData])

  useEffect(() => {
    void loadData()
  }, [loadData])

  const openFile = async (file: File) => {
    if (!data) return
    setFileError(null)
    try {
      const statement = parseStatement(await file.text())
      const account = data.accounts.find((a) => a.provider === statement.provider) ?? null
      const last = importedUntil(data, account?.id)
      const nextDay = last && toDateKey(addDays(parseExpenseDate(last), 1))
      setReview({
        fileName: file.name,
        statement,
        account,
        plan: buildImportPlan({
          statement,
          accountId: account?.id ?? null,
          expenses,
          categories,
          rules: data.rules,
          ownerName: user?.user_metadata?.full_name,
          recurring,
          exchangeRate,
        }),
        missingFrom: nextDay && statement.periodStart > nextDay ? nextDay : null,
      })
    } catch (error) {
      if (!(error instanceof StatementError)) console.error('Error reading statement:', error)
      setFileError(error instanceof StatementError ? error.message : 'No pudimos leer el archivo.')
    }
  }

  const save = async (choices: Choices) => {
    if (!review || !userId) return
    setBusy(true)
    try {
      const { statement, plan, account, fileName } = review
      const provider = PROVIDERS[statement.provider]
      let rateFor
      try {
        rateFor = await fetchRatesSince(statement.periodStart)
      } catch (error) {
        console.error('Error fetching exchange rates:', error)
        showErrorAlert(new Error('No se pudo obtener la cotización del dólar de esos días. No se importó nada; intentá de nuevo.'), 'Error al importar')
        return
      }
      const payload = buildImportPayload({
        account: account ? { id: account.id } : { id: null, ...provider, provider: statement.provider },
        fileName,
        statement,
        plan,
        ...choices,
        rateFor,
      })
      const saved = await saveImport(payload)
      const transfers = payload.rows.filter((r) => r.transaction_type === 'transfer').length
      setResult({
        importId: saved.import_id,
        accountName: account?.name ?? provider.name,
        periodEnd: statement.periodEnd,
        added: saved.inserted - transfers,
        matched: saved.matched,
        transfers,
      })
      setReview(null)
      await Promise.all([fetchExpenses(userId), loadData()])
    } catch (error) {
      console.error('Error saving import:', error)
      // It may have been saved anyway. Trying again is safe: nothing is saved twice.
      showErrorAlert(error, 'No pudimos confirmar la importación. Podés repetirla: no se duplica nada')
      await Promise.all([fetchExpenses(userId), loadData()])
      setReview(null)
    } finally {
      setBusy(false)
    }
  }

  const undo = async (importId: string) => {
    if (!userId) return
    if (!confirm('¿Deshacer esta importación? Se borran los movimientos que agregó, incluso los que hayas editado. Lo que habías cargado a mano queda.')) return
    setBusy(true)
    try {
      await undoImport(importId)
      setResult(null)
    } catch (error) {
      console.error('Error undoing import:', error)
      showErrorAlert(error, 'Error al deshacer la importación')
    } finally {
      await Promise.all([fetchExpenses(userId), loadData()])
      setBusy(false)
    }
  }

  if (review) return <ReviewStep review={review} busy={busy} onBack={() => setReview(null)} onSave={save} />
  if (result) {
    return <DoneStep result={result} busy={busy} onClose={onClose} onAnother={() => setResult(null)} onUndo={() => undo(result.importId)} />
  }
  return (
    <Sheet title="Importar movimientos" onClose={onClose} busy={busy}>
      <StartStep data={data} loadFailed={loadFailed} fileError={fileError} busy={busy} onRetry={loadData} onFile={openFile} onUndo={undo} />
    </Sheet>
  )
}

function StartStep({ data, loadFailed, fileError, busy, onRetry, onFile, onUndo }: {
  data: ImportData | null
  loadFailed: boolean
  fileError: string | null
  busy: boolean
  onRetry: () => void
  onFile: (file: File) => void
  onUndo: (importId: string) => void
}) {
  const input = useRef<HTMLInputElement>(null)

  if (loadFailed) {
    return (
      <div className="py-6 text-center space-y-4">
        <p className="text-foreground">No pudimos cargar tus importaciones.</p>
        <Button onClick={onRetry}>Reintentar</Button>
      </div>
    )
  }

  return (
    <div className="space-y-5">
      <input
        ref={input}
        type="file"
        accept=".csv,text/csv"
        aria-label="Archivo de movimientos"
        className="sr-only"
        tabIndex={-1}
        onChange={(e) => {
          const file = e.target.files?.[0]
          // Lets the same file be chosen again
          e.target.value = ''
          if (file) onFile(file)
        }}
      />
      <button
        onClick={() => input.current?.click()}
        disabled={!data || busy}
        className="w-full min-h-44 flex flex-col items-center justify-center gap-2 border-2 border-dashed border-input rounded-[20px] text-brand hover:bg-card transition-colors disabled:opacity-50"
      >
        <FileUp className="w-8 h-8" />
        <span className="text-[17px] font-semibold text-foreground">Elegir archivo</span>
        <span className="text-sm text-muted-foreground">CSV de Banco Nación o Mercado Pago</span>
      </button>

      {fileError && (
        <p role="alert" className="text-sm text-destructive">
          {fileError}
        </p>
      )}

      <div className="text-sm text-muted-foreground space-y-2">
        <p className="flex gap-2">
          <Lock className="w-4 h-4 shrink-0 mt-0.5" />
          El archivo se lee en tu dispositivo. Solo se guardan los movimientos que confirmes.
        </p>
        <p>
          En Banco Nación, descargá “Últimos movimientos”. En Mercado Pago, el resumen de cuenta, que empieza con
          “account_statement”.
        </p>
      </div>

      {data && data.imports.length > 0 && <PastImports data={data} busy={busy} onUndo={onUndo} />}
    </div>
  )
}

function PastImports({ data, busy, onUndo }: { data: ImportData; busy: boolean; onUndo: (importId: string) => void }) {
  // Only the latest of each account can be undone: later ones build on it
  const latest = new Set(data.accounts.map((a) => data.imports.find((i) => i.account_id === a.id)?.id))
  const describe = (i: ImportRecord) => data.accounts.find((a) => a.id === i.account_id)?.name ?? 'Cuenta'

  return (
    <section>
      <h3 className="text-[17px] font-semibold mb-1">Importaciones anteriores</h3>
      <ul className="divide-y divide-border">
        {data.imports.map((i) => (
          <li key={i.id} className="flex items-center gap-3 py-3">
            <div className="flex-1 min-w-0">
              <p className="font-medium text-foreground">{describe(i)}</p>
              <p className="text-[13px] text-muted-foreground">
                {shortDate(i.period_start)} al {shortDate(i.period_end)} · {plural(i.imported_count, 'movimiento', 'movimientos')}
              </p>
            </div>
            {latest.has(i.id) && (
              <Button variant="secondary" disabled={busy} onClick={() => onUndo(i.id)}>
                Deshacer
              </Button>
            )}
          </li>
        ))}
      </ul>
    </section>
  )
}

type Group = { key: string; name: string; movements: PlannedMovement[]; total: number }

/** One group per merchant or person, so each is decided once. Largest first. */
function groupByText(movements: PlannedMovement[]): Group[] {
  const groups = new Map<string, Group>()
  for (const m of movements) {
    // Money in and money out have different options, so they never share a group
    const key = `${m.cents < 0 ? 'out' : 'in'}:${m.text}`
    const group = groups.get(key) ?? { key, name: m.name, movements: [], total: 0 }
    group.movements.push(m)
    group.total += Math.abs(m.cents)
    groups.set(key, group)
  }
  return Array.from(groups.values()).sort((a, b) => b.total - a.total)
}

function ReviewStep({ review, busy, onBack, onSave }: {
  review: Review
  busy: boolean
  onBack: () => void
  onSave: (choices: Choices) => void
}) {
  const { statement, plan, account, missingFrom } = review
  const { expenses, categories } = useDataStore()
  const orderedCategories = useMemo(() => orderCategoriesByUsage(categories, expenses), [categories, expenses])
  const [decisions, setDecisions] = useState(() => new Map(plan.movements.map((m) => [m.key, m.suggestion])))
  // When the amounts are only similar it's taken as another one: that can't lose an expense
  const [notManual, setNotManual] = useState(() => new Set(plan.movements.filter((m) => m.manual && !m.manualIsSure).map((m) => m.key)))
  const [notBill, setNotBill] = useState(() => new Set(plan.movements.filter((m) => m.bill && !m.billIsSure).map((m) => m.key)))
  const [chosenTexts, setChosenTexts] = useState<Set<string>>(new Set())
  const [remember, setRemember] = useState(true)

  // Sections follow the suggestion, not the choice, so rows don't jump while choosing
  const sections = useMemo(() => {
    // A tip is shown with its order
    const rest = plan.movements.filter((m) => !m.manual && !m.tipOf && !m.bill)
    const where = (test: (m: PlannedMovement) => boolean) => groupByText(rest.filter(test))
    return {
      manual: plan.movements.filter((m) => m.manual && m.manualIsSure),
      similar: plan.movements.filter((m) => m.manual && !m.manualIsSure),
      bills: plan.movements.filter((m) => m.bill && !m.manual),
      undecided: where((m) => m.suggestion.type === 'expense' && !m.suggestion.categoryId),
      expenses: where((m) => m.suggestion.type === 'savings' || (m.suggestion.type === 'expense' && !!m.suggestion.categoryId)),
      income: where((m) => m.suggestion.type === 'income'),
      transfers: where((m) => m.suggestion.type === 'transfer'),
      cancelled: where((m) => m.suggestion.type === 'skip'),
    }
  }, [plan])

  const decide = (movements: PlannedMovement[], decision: Decision, wholeGroup: boolean) => {
    setDecisions((current) => {
      const next = new Map(current)
      movements.forEach((m) => next.set(m.key, decision))
      return next
    })
    // A choice for one movement among several is an exception, not a rule
    if (wholeGroup) setChosenTexts((current) => new Set(current).add(movements[0].text))
  }

  const choiceOf = (m: PlannedMovement) => decisions.get(m.key) ?? m.suggestion
  const isMatched = (m: PlannedMovement) => !!m.manual && !notManual.has(m.key)
  const tips = new Map(plan.movements.flatMap((m) => (m.tipOf ? [[m.tipOf, m] as const] : [])))
  const lacksCategory = (m: PlannedMovement) => choiceOf(m).type === 'expense' && !choiceOf(m).categoryId
  const pending = sections.undecided.filter((g) => g.movements.some(lacksCategory)).length
  const isAnyUnset = pending > 0 || [...sections.manual, ...sections.similar, ...sections.bills].some((m) => !isMatched(m) && lacksCategory(m))
  const total =
    plan.movements.filter((m) => {
      if (!m.tipOf) return isMatched(m) || choiceOf(m).type !== 'skip'
      const order = plan.movements.find((o) => o.key === m.tipOf)!
      return !isMatched(order) && choiceOf(order).type !== 'skip'
    }).length + plan.yields.length

  const groupList = (groups: Group[]) => (
    <ul className="divide-y divide-border">
      {groups.map((group) => (
        <GroupRow key={group.key} group={group} categories={orderedCategories} choiceOf={choiceOf} onDecide={decide} />
      ))}
    </ul>
  )

  const manualList = (movements: PlannedMovement[]) => (
    <ul className="divide-y divide-border">
      {movements.map((m) => {
        const tip = tips.get(m.key)
        return (
          <li key={m.key} className="py-3 space-y-2">
            <RowHeading name={m.name} amount={m.cents + (tip?.cents ?? 0)} detail={`${shortDate(m.date)}${tip ? `, con ${money(tip.cents)} de propina` : ''}`} />
            <p className="text-[13px] text-muted-foreground">
              Cargaste “{m.manual!.description}” el {shortDate(m.manual!.date)} por {money(m.manual!.amount_cents)}
            </p>
            <SameOrOther movement={m} isOther={notManual.has(m.key)} onChange={(other) => setNotManual((current) => withKey(current, m.key, other))} />
            {notManual.has(m.key) && (
              <DecisionSelect label={`Qué es ${m.name}`} cents={m.cents} value={choiceOf(m)} categories={orderedCategories} onChange={(d) => decide([m], d, false)} />
            )}
          </li>
        )
      })}
    </ul>
  )

  const billList = (
    <ul className="divide-y divide-border">
      {sections.bills.map((m) => (
        <li key={m.key} className="py-3 space-y-2">
          <RowHeading name={m.name} amount={m.cents} detail={shortDate(m.date)} />
          <p className="text-[13px] text-muted-foreground">
            “{m.bill!.recurring.description}”, que vence el {longDay(m.bill!.dueDate)}
          </p>
          <SameOrOther
            movement={m}
            isOther={notBill.has(m.key)}
            onChange={(other) => {
              setNotBill((current) => withKey(current, m.key, other))
              if (!other) decide([m], billDecision(m.bill!), false)
            }}
          />
          <DecisionSelect label={`Qué es ${m.name}`} cents={m.cents} value={choiceOf(m)} categories={orderedCategories} onChange={(d) => decide([m], d, false)} />
        </li>
      ))}
    </ul>
  )

  return (
    <Sheet
      title="Revisar movimientos"
      onClose={onBack}
      busy={busy}
      keepOpen
      footer={
        <>
          {isAnyUnset && <p className="mb-2 text-[13px] text-muted-foreground text-center">Lo que no elijas queda “Sin categoría”.</p>}
          <Button size="lg" className="w-full" disabled={busy || total === 0} onClick={() => onSave({ decisions, notManual, notBill, remember: remember ? chosenTexts : new Set() })}>
            {busy ? 'Importando...' : total === 0 ? 'No hay movimientos nuevos' : `Importar ${plural(total, 'movimiento', 'movimientos')}`}
          </Button>
        </>
      }
    >
      <div className="space-y-4">
        <p className="text-sm text-muted-foreground">
          <span className="font-semibold text-foreground">{account?.name ?? PROVIDERS[statement.provider].name}</span>, {shortDate(statement.periodStart)} al{' '}
          {shortDate(statement.periodEnd)}. {plural(statement.movements.length, 'movimiento', 'movimientos')} en el archivo
          {plan.alreadyImported > 0 && `, ${plan.alreadyImported} ya importados`}.
        </p>

        {!statement.balanced && (
          <Notice>Los saldos del archivo no cierran: puede faltar algún movimiento. Si podés, descargalo de nuevo.</Notice>
        )}
        {missingFrom && (
          <Notice>
            Faltan los días del {shortDate(missingFrom)} al {shortDate(toDateKey(addDays(parseExpenseDate(statement.periodStart), -1)))}, salvo que no
            hayas tenido movimientos.
          </Notice>
        )}

        {sections.undecided.length > 0 && (
          <Section title={pending === 0 ? 'Categorías completas' : pending === 1 ? 'Falta 1 categoría' : `Faltan ${pending} categorías`}>
            {groupList(sections.undecided)}
            <label className="flex items-center gap-2 pt-3 text-sm text-foreground cursor-pointer">
              <input type="checkbox" checked={remember} onChange={(e) => setRemember(e.target.checked)} className="w-4 h-4 accent-primary" />
              Recordar lo que elija para la próxima
            </label>
          </Section>
        )}

        {sections.similar.length > 0 && (
          <Section title="¿Es el mismo gasto?" hint="Cargaste algo por un monto parecido. Si es el mismo, queda como lo escribiste vos, con tu monto.">
            {manualList(sections.similar)}
          </Section>
        )}
        {sections.manual.length > 0 && (
          <Section title="Parece que ya los cargaste" hint="Los que sean el mismo quedan como los escribiste vos, sin duplicarse.">
            {manualList(sections.manual)}
          </Section>
        )}

        {sections.bills.length > 0 && (
          <Section title="Gastos fijos" hint="Los que sean el mismo quedan confirmados, así no te los pedimos de nuevo en Inicio.">
            {billList}
          </Section>
        )}

        {sections.expenses.length > 0 && (
          <Section title="Gastos con categoría" count={sections.expenses} collapsed>
            {groupList(sections.expenses)}
          </Section>
        )}
        {sections.income.length > 0 && (
          <Section title="Ingresos" count={sections.income} collapsed>
            {groupList(sections.income)}
          </Section>
        )}
        {sections.transfers.length > 0 && (
          <Section title="Transferencias propias" count={sections.transfers} hint="Plata entre tus cuentas y pagos de tarjeta. No suman como gasto." collapsed>
            {groupList(sections.transfers)}
          </Section>
        )}
        {sections.cancelled.length > 0 && (
          <Section title="Pagos devueltos" count={sections.cancelled} hint="Se cobraron y se devolvieron, así que no se importan." collapsed>
            {groupList(sections.cancelled)}
          </Section>
        )}
        {plan.yields.length > 0 && (
          <p className="text-sm text-muted-foreground px-1">
            Además, {money(plan.yields.reduce((sum, y) => sum + y.cents, 0))} de rendimientos, agrupados por mes como ingreso.
          </p>
        )}
      </div>
    </Sheet>
  )
}

const withKey = (keys: Set<string>, key: string, isIn: boolean) => {
  const next = new Set(keys)
  if (isIn) next.add(key)
  else next.delete(key)
  return next
}

/** Whether a movement is what the app thinks it is. */
function SameOrOther({ movement, isOther, onChange }: { movement: PlannedMovement; isOther: boolean; onChange: (isOther: boolean) => void }) {
  return (
    <div className="grid grid-cols-2 gap-2" role="group" aria-label={`${movement.name}, ${shortDate(movement.date)}`}>
      {[false, true].map((other) => (
        <button
          key={String(other)}
          type="button"
          aria-pressed={isOther === other}
          className={`min-h-11 rounded-xl border-[1.5px] bg-muted text-sm font-semibold ${isOther === other ? 'border-brand text-brand' : 'border-transparent'}`}
          onClick={() => onChange(other)}
        >
          {other ? 'Es otro' : 'Es el mismo'}
        </button>
      ))}
    </div>
  )
}

function Notice({ children }: { children: React.ReactNode }) {
  return (
    <p className="flex gap-2 p-3 rounded-xl bg-warning/10 text-sm text-foreground">
      <TriangleAlert className="w-4 h-4 shrink-0 mt-0.5 text-warning" />
      <span>{children}</span>
    </p>
  )
}

function Section({ title, hint, count, collapsed = false, children }: {
  title: string
  hint?: string
  count?: Group[]
  collapsed?: boolean
  children: React.ReactNode
}) {
  return (
    <details open={!collapsed} className="rounded-[20px] bg-card px-4 py-3">
      <summary className="py-1 text-[17px] font-semibold">
        {title}
        {count && <span className="text-muted-foreground font-normal"> · {count.reduce((sum, g) => sum + g.movements.length, 0)}</span>}
      </summary>
      {hint && <p className="text-[13px] text-muted-foreground mt-1">{hint}</p>}
      {children}
    </details>
  )
}

function RowHeading({ name, amount, detail }: { name: string; amount: number; detail: string }) {
  return (
    <div className="flex justify-between gap-3">
      <div className="min-w-0">
        <p className="font-medium text-foreground break-words">{name}</p>
        <p className="text-[13px] text-muted-foreground">{detail}</p>
      </div>
      <p className={`font-semibold whitespace-nowrap ${amount > 0 ? 'text-success' : 'text-foreground'}`}>
        {amount > 0 ? '+' : ''}
        {money(amount)}
      </p>
    </div>
  )
}

const sameDecision = (a: Decision, b: Decision) => a.type === b.type && a.categoryId === b.categoryId

function GroupRow({ group, categories, choiceOf, onDecide }: {
  group: Group
  categories: Category[]
  choiceOf: (m: PlannedMovement) => Decision
  onDecide: (movements: PlannedMovement[], decision: Decision, wholeGroup: boolean) => void
}) {
  const [showEach, setShowEach] = useState(false)
  const { movements, name } = group
  const first = choiceOf(movements[0])
  const isMixed = movements.some((m) => !sameDecision(choiceOf(m), first))
  const cents = movements[0].cents

  return (
    <li className="py-3 space-y-2">
      <RowHeading
        name={name}
        amount={movements.reduce((sum, m) => sum + m.cents, 0)}
        detail={movements.length === 1 ? shortDate(movements[0].date) : `${movements.length} movimientos`}
      />
      {movements.some((m) => m.refundOfKey && choiceOf(m).type === 'income') && (
        <p className="text-[13px] text-muted-foreground">Se descuenta del gasto que te devolvieron.</p>
      )}
      <DecisionSelect label={`Qué es ${name}`} cents={cents} value={isMixed ? null : first} categories={categories} onChange={(d) => onDecide(movements, d, true)} />
      {movements.length > 1 && (
        <button type="button" aria-expanded={showEach} onClick={() => setShowEach(!showEach)} className="min-h-11 text-[13px] font-semibold text-brand">
          {showEach ? 'Ocultar' : 'Elegir uno por uno'}
        </button>
      )}
      {showEach && (
        <ul className="space-y-2 pl-3 border-l-2 border-border">
          {movements.map((m) => (
            <li key={m.key} className="space-y-1">
              <p className="flex justify-between gap-3 text-sm text-foreground">
                <span>{shortDate(m.date)}</span>
                <span>{money(m.cents)}</span>
              </p>
              <DecisionSelect label={`Qué es ${name}, ${shortDate(m.date)}, ${money(m.cents)}`} cents={m.cents} value={choiceOf(m)} categories={categories} onChange={(d) => onDecide([m], d, false)} />
            </li>
          ))}
        </ul>
      )}
    </li>
  )
}

const TYPE_LABELS = { income: 'Ingreso', savings: 'Ahorro', transfer: 'Transferencia propia', skip: 'No importar' } as const

/** Category for an expense, or what else the movement is. A null value means the group has mixed choices. */
function DecisionSelect({ label, cents, value, categories, onChange }: {
  label: string
  cents: number
  value: Decision | null
  categories: Category[]
  onChange: (decision: Decision) => void
}) {
  const isUnset = value?.type === 'expense' && !value.categoryId
  const otherTypes = allowedTypes(cents).filter((t) => t !== 'expense')

  return (
    <select
      aria-label={label}
      value={value ? `${value.type}:${value.categoryId ?? ''}` : 'mixed'}
      onChange={(e) => {
        const [type, categoryId] = e.target.value.split(':')
        onChange({ type: type as Decision['type'], categoryId: categoryId || null })
      }}
      className={`w-full min-h-11 px-3 bg-background border rounded-xl text-base ${isUnset ? 'border-warning text-muted-foreground' : 'border-input'}`}
    >
      {!value && (
        <option value="mixed" disabled>
          Varias opciones
        </option>
      )}
      {cents < 0 && (
        <>
          <option value="expense:">Elegir categoría</option>
          <optgroup label="Categorías">
            {categories.map((c) => (
              <option key={c.id} value={`expense:${c.id}`}>
                {c.icon} {c.name}
              </option>
            ))}
          </optgroup>
        </>
      )}
      <optgroup label={cents < 0 ? 'No es un gasto' : 'Qué es'}>
        {otherTypes.map((type) => (
          <option key={type} value={`${type}:`}>
            {TYPE_LABELS[type as keyof typeof TYPE_LABELS]}
          </option>
        ))}
      </optgroup>
    </select>
  )
}

function DoneStep({ result, busy, onClose, onAnother, onUndo }: {
  result: Result
  busy: boolean
  onClose: () => void
  onAnother: () => void
  onUndo: () => void
}) {
  const { setScreen, showMonth } = useUIStore()
  const openMonth = () => {
    showMonth(parseExpenseDate(result.periodEnd))
    setScreen('inicio')
    onClose()
  }

  return (
    <Sheet
      title="Importación lista"
      plain
      onClose={onClose}
      busy={busy}
      footer={
        <div className="grid gap-2">
          <Button size="lg" onClick={openMonth} disabled={busy}>
            Ver mi mes
          </Button>
          <Button size="lg" variant="secondary" onClick={onAnother} disabled={busy}>
            Importar otra cuenta
          </Button>
          <Button variant="ghost" onClick={onUndo} disabled={busy}>
            Deshacer importación
          </Button>
        </div>
      }
    >
      <div className="space-y-6 py-4">
        <span className="w-[76px] h-[76px] rounded-3xl bg-success text-success-foreground flex items-center justify-center">
          <Check className="w-10 h-10" />
        </span>
        <p className="text-[32px] leading-[1.1] font-bold tracking-[-0.02em]">
          {result.accountName} está al día hasta el {longDay(result.periodEnd)}
        </p>
        <dl className="divide-y divide-border">
          {(
            [
              ['Gastos e ingresos nuevos', result.added],
              ['Transferencias propias', result.transfers],
              ['Unidos con lo que ya tenías', result.matched],
            ] as const
          ).map(([label, count]) => (
            <div key={label} className="flex justify-between items-baseline py-3">
              <dt>{label}</dt>
              <dd className="text-[22px] font-bold">{count}</dd>
            </div>
          ))}
        </dl>
        <p className="text-muted-foreground">Si volvés a importar el mismo archivo, no se duplica nada.</p>
      </div>
    </Sheet>
  )
}
