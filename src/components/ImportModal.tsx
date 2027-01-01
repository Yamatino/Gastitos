import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { addDays, format } from 'date-fns'
import { es } from 'date-fns/locale'
import { Check, FileDown, FileUp, Lock, TriangleAlert, X } from 'lucide-react'
import { useDataStore } from '../stores/dataStore'
import { useUIStore } from '../stores/uiStore'
import { useUserStore } from '../stores/userStore'
import { fetchImportData, fetchRatesSince, saveImport, showErrorAlert, undoImport } from '../lib/api'
import { parseExpenseDate, toDateKey } from '../lib/dateBuckets'
import { orderCategoriesByUsage } from '../lib/entrySuggestions'
import { allowedTypes, buildImportPayload, buildImportPlan, type Decision, type ImportPlan, type PlannedMovement } from '../lib/importPlan'
import { parseStatement, PROVIDERS, StatementError, type Statement } from '../lib/statements'
import { formatCurrency } from '../lib/utils'
import type { Account, Category, ImportRecord } from '../services/supabase'
import { Button } from './ui/button'

type ImportData = Awaited<ReturnType<typeof fetchImportData>>
type Review = { fileName: string; statement: Statement; account: Account | null; plan: ImportPlan; missingFrom: string | null }
type Result = { importId: string; accountName: string; periodEnd: string; added: number; matched: number; transfers: number }

const shortDate = (date: string) => format(parseExpenseDate(date), 'd MMM', { locale: es })
const longDate = (date: string) => format(parseExpenseDate(date), "d 'de' MMMM", { locale: es })
const money = (cents: number) => formatCurrency(Math.abs(cents), 'ARS', true)
const plural = (count: number, one: string, many: string) => `${count} ${count === 1 ? one : many}`

interface ImportModalProps {
  isOpen: boolean
  onClose: () => void
}

/** Import a bank or Mercado Pago statement: choose the file, review it, save it. */
export function ImportModal({ isOpen, onClose }: ImportModalProps) {
  // Mounted only while open, so every import starts from a clean state
  return isOpen ? <ImportDialog onClose={onClose} /> : null
}

function ImportDialog({ onClose }: { onClose: () => void }) {
  const user = useUserStore((s) => s.user)
  const { expenses, categories, fetchExpenses } = useDataStore()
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
      setData(await fetchImportData(userId))
    } catch (error) {
      console.error('Error loading import data:', error)
      setLoadFailed(true)
    }
  }, [userId])

  useEffect(() => {
    void loadData()
  }, [loadData])

  const openFile = async (file: File) => {
    if (!data) return
    setFileError(null)
    try {
      const statement = parseStatement(await file.text())
      const account = data.accounts.find((a) => a.provider === statement.provider) ?? null
      const last = data.imports
        .filter((i) => i.account_id === account?.id)
        .reduce<string | null>((end, i) => (!end || i.period_end > end ? i.period_end : end), null)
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
        }),
        missingFrom: nextDay && statement.periodStart > nextDay ? nextDay : null,
      })
    } catch (error) {
      if (!(error instanceof StatementError)) console.error('Error reading statement:', error)
      setFileError(error instanceof StatementError ? error.message : 'No pudimos leer el archivo.')
    }
  }

  const save = async (decisions: Map<string, Decision>, notManual: Set<string>, remember: Set<string>) => {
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
        decisions,
        notManual,
        remember,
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

  return (
    <div className="fixed inset-0 z-50 flex items-end sm:items-center justify-center p-0 sm:p-4">
      <div className="absolute inset-0 bg-black/50 backdrop-blur-sm" />
      <div
        role="dialog"
        aria-modal="true"
        aria-labelledby="import-title"
        className="relative bg-card w-full max-w-lg max-h-[94vh] flex flex-col rounded-t-3xl sm:rounded-3xl shadow-2xl overflow-hidden border border-border"
      >
        <div className="flex items-center justify-between p-4 border-b border-border shrink-0">
          <div className="flex items-center gap-2">
            <FileDown className="w-5 h-5 text-primary" />
            <h2 id="import-title" className="text-xl font-bold text-foreground">
              {review ? 'Revisar movimientos' : result ? 'Importación lista' : 'Importar movimientos'}
            </h2>
          </div>
          <button onClick={onClose} disabled={busy} className="p-2 hover:bg-muted rounded-full transition-colors" aria-label="Cerrar">
            <X className="w-5 h-5 text-muted-foreground" />
          </button>
        </div>

        {review ? (
          <ReviewStep review={review} busy={busy} onBack={() => setReview(null)} onSave={save} />
        ) : result ? (
          <DoneStep result={result} busy={busy} onClose={onClose} onAnother={() => setResult(null)} onUndo={() => undo(result.importId)} />
        ) : (
          <StartStep data={data} loadFailed={loadFailed} fileError={fileError} busy={busy} onRetry={loadData} onFile={openFile} onUndo={undo} />
        )}
      </div>
    </div>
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
      <div className="p-6 text-center space-y-4">
        <p className="text-foreground">No pudimos cargar tus importaciones.</p>
        <Button onClick={onRetry}>Reintentar</Button>
      </div>
    )
  }

  return (
    <div className="p-4 overflow-y-auto space-y-5">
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
        className="w-full py-8 flex flex-col items-center gap-2 border-2 border-dashed border-primary/40 rounded-2xl text-primary hover:bg-primary/10 transition-colors disabled:opacity-50"
      >
        <FileUp className="w-8 h-8" />
        <span className="font-semibold text-foreground">Elegir archivo</span>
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
      <h3 className="font-semibold text-foreground mb-1">Importaciones anteriores</h3>
      <ul className="divide-y divide-border">
        {data.imports.map((i) => (
          <li key={i.id} className="flex items-center gap-3 py-3">
            <div className="flex-1 min-w-0">
              <p className="font-medium text-foreground">{describe(i)}</p>
              <p className="text-xs text-muted-foreground">
                {shortDate(i.period_start)} al {shortDate(i.period_end)} · {plural(i.imported_count, 'movimiento', 'movimientos')}
              </p>
            </div>
            {latest.has(i.id) && (
              <Button variant="outline" size="sm" disabled={busy} onClick={() => onUndo(i.id)}>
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
  onSave: (decisions: Map<string, Decision>, notManual: Set<string>, remember: Set<string>) => void
}) {
  const { statement, plan, account, missingFrom } = review
  const { expenses, categories } = useDataStore()
  const orderedCategories = useMemo(() => orderCategoriesByUsage(categories, expenses), [categories, expenses])
  const [decisions, setDecisions] = useState(() => new Map(plan.movements.map((m) => [m.key, m.suggestion])))
  const [notManual, setNotManual] = useState<Set<string>>(new Set())
  const [chosenTexts, setChosenTexts] = useState<Set<string>>(new Set())
  const [remember, setRemember] = useState(true)

  // Sections follow the suggestion, not the choice, so rows don't jump while choosing
  const sections = useMemo(() => {
    const rest = plan.movements.filter((m) => !m.manual)
    const where = (test: (m: PlannedMovement) => boolean) => groupByText(rest.filter(test))
    return {
      manual: plan.movements.filter((m) => m.manual),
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
  const pending = sections.undecided.filter((g) => g.movements.some((m) => choiceOf(m).type === 'expense' && !choiceOf(m).categoryId)).length
  const total = plan.movements.filter((m) => isMatched(m) || choiceOf(m).type !== 'skip').length + plan.yields.length

  const groupList = (groups: Group[]) => (
    <ul className="divide-y divide-border">
      {groups.map((group) => (
        <GroupRow key={group.key} group={group} categories={orderedCategories} choiceOf={choiceOf} onDecide={decide} />
      ))}
    </ul>
  )

  return (
    <>
      <div className="p-4 overflow-y-auto space-y-4 flex-1">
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

        {sections.manual.length > 0 && (
          <Section title="Parece que ya los cargaste" hint="Los que sean el mismo quedan como los escribiste vos, sin duplicarse.">
            <ul className="divide-y divide-border">
              {sections.manual.map((m) => (
                <li key={m.key} className="py-3 space-y-2">
                  <RowHeading name={m.name} amount={m.cents} detail={shortDate(m.date)} />
                  <p className="text-xs text-muted-foreground">
                    Cargaste “{m.manual!.description}” el {shortDate(m.manual!.date)} por {money(m.manual!.amount_cents)}
                  </p>
                  <div className="grid grid-cols-2 gap-2" role="group" aria-label={`${m.name}, ${shortDate(m.date)}`}>
                    {[false, true].map((other) => (
                      <Button
                        key={String(other)}
                        variant="outline"
                        size="sm"
                        aria-pressed={notManual.has(m.key) === other}
                        className={notManual.has(m.key) === other ? 'border-primary text-primary dark:border-primary' : 'text-muted-foreground'}
                        onClick={() =>
                          setNotManual((current) => {
                            const next = new Set(current)
                            if (other) next.add(m.key)
                            else next.delete(m.key)
                            return next
                          })
                        }
                      >
                        {other ? 'Es otro' : 'Es el mismo'}
                      </Button>
                    ))}
                  </div>
                  {notManual.has(m.key) && (
                    <DecisionSelect label={`Qué es ${m.name}`} cents={m.cents} value={choiceOf(m)} categories={orderedCategories} onChange={(d) => decide([m], d, false)} />
                  )}
                </li>
              ))}
            </ul>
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

      <div className="p-4 border-t border-border shrink-0 space-y-2">
        {pending > 0 && <p className="text-xs text-muted-foreground text-center">Lo que no elijas queda “Sin categoría”.</p>}
        <div className="flex gap-2">
          <Button variant="outline" size="lg" onClick={onBack} disabled={busy}>
            Volver
          </Button>
          <Button size="lg" className="flex-1" disabled={busy || total === 0} onClick={() => onSave(decisions, notManual, remember ? chosenTexts : new Set())}>
            {busy ? 'Importando...' : total === 0 ? 'No hay movimientos nuevos' : `Importar ${plural(total, 'movimiento', 'movimientos')}`}
          </Button>
        </div>
      </div>
    </>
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
    <details open={!collapsed} className="rounded-2xl bg-secondary px-4 py-3">
      <summary className="font-semibold text-foreground cursor-pointer">
        {title}
        {count && <span className="text-muted-foreground font-normal"> · {count.reduce((sum, g) => sum + g.movements.length, 0)}</span>}
      </summary>
      {hint && <p className="text-xs text-muted-foreground mt-1">{hint}</p>}
      {children}
    </details>
  )
}

function RowHeading({ name, amount, detail }: { name: string; amount: number; detail: string }) {
  return (
    <div className="flex justify-between gap-3">
      <div className="min-w-0">
        <p className="font-medium text-foreground break-words">{name}</p>
        <p className="text-xs text-muted-foreground">{detail}</p>
      </div>
      <p className={`font-semibold font-amount whitespace-nowrap ${amount > 0 ? 'text-success' : 'text-foreground'}`}>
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
      <DecisionSelect label={`Qué es ${name}`} cents={cents} value={isMixed ? null : first} categories={categories} onChange={(d) => onDecide(movements, d, true)} />
      {movements.length > 1 && (
        <button type="button" aria-expanded={showEach} onClick={() => setShowEach(!showEach)} className="text-xs text-primary hover:underline">
          {showEach ? 'Ocultar' : 'Elegir uno por uno'}
        </button>
      )}
      {showEach && (
        <ul className="space-y-2 pl-3 border-l-2 border-border">
          {movements.map((m) => (
            <li key={m.key} className="space-y-1">
              <p className="flex justify-between gap-3 text-sm text-foreground">
                <span>{shortDate(m.date)}</span>
                <span className="font-amount">{money(m.cents)}</span>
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
      className={`w-full px-3 py-2 bg-background border rounded-xl text-sm focus:outline-none focus:ring-2 focus:ring-primary ${
        isUnset ? 'border-primary/60 text-muted-foreground' : 'border-input text-foreground'
      }`}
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
  const { setActiveTab, setSelectedMonth, setSelectedYear } = useUIStore()
  const showMonth = () => {
    const end = parseExpenseDate(result.periodEnd)
    setSelectedMonth(end.getMonth())
    setSelectedYear(end.getFullYear())
    setActiveTab('gastos')
    onClose()
  }

  return (
    <div className="p-6 overflow-y-auto space-y-5">
      <div className="flex items-center gap-4">
        <span className="w-12 h-12 shrink-0 rounded-2xl bg-success/20 flex items-center justify-center">
          <Check className="w-7 h-7 text-success" />
        </span>
        <p className="text-lg font-bold text-foreground">
          {result.accountName} está al día hasta el {longDate(result.periodEnd)}
        </p>
      </div>
      <dl className="divide-y divide-border">
        {(
          [
            ['Gastos e ingresos nuevos', result.added],
            ['Transferencias propias', result.transfers],
            ['Unidos con lo que ya tenías', result.matched],
          ] as const
        ).map(([label, count]) => (
          <div key={label} className="flex justify-between items-baseline py-3">
            <dt className="text-foreground">{label}</dt>
            <dd className="text-xl font-bold text-foreground">{count}</dd>
          </div>
        ))}
      </dl>
      <p className="text-sm text-muted-foreground">Si volvés a importar el mismo archivo, no se duplica nada.</p>
      <div className="grid gap-2">
        <Button size="lg" onClick={showMonth} disabled={busy}>
          Ver mis gastos
        </Button>
        <Button size="lg" variant="outline" onClick={onAnother} disabled={busy}>
          Importar otra cuenta
        </Button>
        <Button variant="ghost" onClick={onUndo} disabled={busy} className="text-muted-foreground">
          Deshacer importación
        </Button>
      </div>
    </div>
  )
}
