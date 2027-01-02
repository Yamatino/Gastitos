// Decides what to do with each movement of a statement before the user reviews it:
// skip what's already saved, spot what was entered by hand, recognize transfers
// between own accounts, and suggest a category from past choices.
import { addDays, differenceInCalendarDays, isWeekend } from 'date-fns'
import type { Category, CategoryRule, Expense } from '../services/supabase'
import { parseExpenseDate } from './dateBuckets'
import { buildDescriptionIndex, type DescriptionIndex } from './entrySuggestions'
import { dueDateFor, getPendingRecurring, type PendingRecurring, type RecurringTransaction } from './recurring'
import type { Movement, Statement } from './statements'

export type Decision = {
  type: Expense['transaction_type'] | 'skip'
  categoryId: string | null
}

export type PlannedMovement = Movement & {
  suggestion: Decision
  /** An entry made by hand that looks like this same movement */
  manual: Expense | null
  /** False when the amounts are only similar, so the user has to say if it's the same */
  manualIsSure: boolean
  /** Key of the order this tip belongs to, when `manual` was entered with both together */
  tipOf: string | null
  /** The other side of this transfer, already imported from another account */
  counterpart: Expense | null
  /** The fixed bill this payment settles, so it isn't asked for again */
  bill: PendingRecurring | null
  /** False when only the amount and date fit, so the user has to say */
  billIsSure: boolean
  /** Key of the payment this refund gives part of back */
  refundOfKey: string | null
}

/** The daily interest a file adds to one month, saved as a single row. */
export type YieldMonth = {
  key: string
  date: string
  cents: number
  /** How many daily movements it groups */
  count: number
  text: string
}

export type ImportPlan = {
  movements: PlannedMovement[]
  yields: YieldMonth[]
  alreadyImported: number
}

// Banks post on working days, so a weekend movement can show up days later. Three
// weekdays also covers a weekend followed by a holiday.
const MAX_WEEKDAYS_APART = 3
// Amounts typed by hand are often rounded
const MANUAL_TOLERANCE = 0.01
// Up to here it's worth asking whether they're the same
const POSSIBLE_TOLERANCE = 0.1
const MIN_TOLERANCE_CENTS = 100
// People record a salary in the month it's for, not the day it was paid
const MAX_SALARY_DAYS_APART = 31
// Bills are often paid well before or after the day they're due
const MAX_BILL_DAYS_APART = 15
// Nearer, when nothing but the amount says it's that bill
const MAX_POSSIBLE_BILL_DAYS_APART = 7
// A bill changes from month to month, but rarely doubles
const MAX_BILL_CHANGE = 2
// Shorter past descriptions match too many things to trust
const MIN_HISTORY_LENGTH = 4

/** How a statement text is remembered in category_rules. */
const rulePattern = (text: string) => text.toLowerCase().slice(0, 200).trim()

/** Weekdays after the earlier date, up to and including the later one. */
export function weekdaysApart(a: string, b: string): number {
  const [from, to] = a < b ? [a, b] : [b, a]
  const end = parseExpenseDate(to)
  let count = 0
  for (let day = addDays(parseExpenseDate(from), 1); day <= end && count <= MAX_WEEKDAYS_APART; day = addDays(day, 1)) {
    if (!isWeekend(day)) count++
  }
  return count
}

/** Which decisions make sense: money that came in can't be an expense, for example. */
export function allowedTypes(cents: number): Decision['type'][] {
  return cents < 0 ? ['expense', 'savings', 'transfer', 'skip'] : ['income', 'transfer', 'skip']
}

const words = (text: string) =>
  text.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase().split(/[^a-z0-9]+/).filter(Boolean)

/** True when every part of the account owner's name (at least two) is in the text. */
function isOwner(name: string, ownerName: string | undefined): boolean {
  const owner = words(ownerName ?? '')
  const found = new Set(words(name))
  return owner.length >= 2 && owner.every((w) => found.has(w))
}

/** Category last used for the same name, or for a past description contained in it. */
function categoryFromHistory(name: string, index: DescriptionIndex): string | null {
  const text = ` ${words(name).join(' ')} `
  let best: { length: number; categoryId: string | null } = { length: 0, categoryId: null }
  for (const [key, entry] of index) {
    const past = words(key).join(' ')
    if (entry.categoryId && past.length >= MIN_HISTORY_LENGTH && past.length > best.length && text.includes(` ${past} `)) {
      best = { length: past.length, categoryId: entry.categoryId }
    }
  }
  return best.categoryId
}

function suggest(
  m: Movement,
  rules: Map<string, CategoryRule>,
  index: DescriptionIndex,
  categoryIds: Set<string>,
  ownerName: string | undefined
): Decision {
  const rule = rules.get(rulePattern(m.text))
  if (rule && allowedTypes(m.cents).includes(rule.transaction_type)) {
    return { type: rule.transaction_type, categoryId: rule.category_id }
  }
  if (m.kind === 'own' || m.kind === 'card' || isOwner(m.name, ownerName)) return { type: 'transfer', categoryId: null }
  if (m.cents > 0) return { type: 'income', categoryId: null }
  const categoryId = categoryFromHistory(m.name, index)
  return { type: 'expense', categoryId: categoryId && categoryIds.has(categoryId) ? categoryId : null }
}

/** Keys of payments refunded in full within the same statement: both sides cancel out. */
function cancelledKeys(movements: Movement[]): Set<string> {
  const keys = new Set<string>()
  for (const refund of movements.filter((m) => m.kind === 'refund')) {
    const reference = refund.key.split(':')[0]
    const payment = movements.find((m) => m.cents === -refund.cents && m.key.split(':')[0] === reference && !keys.has(m.key))
    if (payment) keys.add(refund.key).add(payment.key)
  }
  return keys
}

/** Pairs each tip with its order ("PEDIDOSYA*PROPINA" and "PEDIDOSYA*CAFE LUNA"), by order key. */
function findTips(movements: Movement[]): Map<string, Movement> {
  const shop = (m: Movement) => m.text.split('*')[0].toLowerCase()
  const isTip = (m: Movement) => m.cents < 0 && /\*\s*propina\b/i.test(m.text)
  const tips = new Map<string, Movement>()
  for (const tip of movements.filter(isTip)) {
    const order = movements.find(
      (m) => m.text.includes('*') && m.cents < tip.cents && m.date === tip.date && shop(m) === shop(tip) && !isTip(m) && !tips.has(m.key)
    )
    if (order) tips.set(order.key, tip)
  }
  return tips
}

/** True when an entry's amount is closer to the order and its tip together than to the order alone. */
const includesTip = (amountCents: number, order: Movement, tip: Movement | undefined) =>
  !!tip && Math.abs(amountCents + order.cents + tip.cents) < Math.abs(amountCents + order.cents)

/** True when one name has the other whole: "Edesur" and "Pago Edesur Sa". */
function sharesName(a: string, b: string): boolean {
  const [short, long] = [words(a).join(' '), words(b).join(' ')].sort((x, y) => x.length - y.length)
  return short.length >= MIN_HISTORY_LENGTH && ` ${long} `.includes(` ${short} `)
}

type BillFit = 'sure' | 'possible' | null
/** How well a movement fits a fixed bill of `amountCents` (signed as saved: positive is money out). */
type FitBill = (m: Movement, bill: RecurringTransaction, amountCents: number) => BillFit

function billMatcher(expenses: Expense[]): FitBill {
  // What the statements called each bill in earlier months
  const texts = new Set(expenses.flatMap((e) => (e.recurring_id && e.statement_text ? [`${e.recurring_id}:${rulePattern(e.statement_text)}`] : [])))
  return (m, bill, amountCents) => {
    if (m.kind === 'own' || m.kind === 'card' || m.kind === 'refund' || amountCents > 0 !== m.cents < 0) return null
    const [low, high] = [Math.abs(amountCents), Math.abs(m.cents)].sort((a, b) => a - b)
    const isSameAmount = high - low <= Math.max(MIN_TOLERANCE_CENTS, high * MANUAL_TOLERANCE)
    const isKnownText = texts.has(`${bill.id}:${rulePattern(m.text)}`)
    // The bank words every transfer alike, so for those the text alone proves nothing
    const isNamed = sharesName(m.name, bill.description) || (isKnownText && m.kind === 'purchase')
    if ((isNamed && high <= low * MAX_BILL_CHANGE) || (isKnownText && isSameAmount)) return 'sure'
    return isSameAmount ? 'possible' : null
  }
}

const daysApart = (a: string, b: string) => Math.abs(differenceInCalendarDays(parseExpenseDate(a), parseExpenseDate(b)))

/** Pairs movements with the bills still to be confirmed, surest first and then closest date. */
function findBills(movements: Movement[], pending: PendingRecurring[], rate: number, fit: FitBill) {
  const pairs = movements.flatMap((m) =>
    pending.flatMap((bill) => {
      const { recurring } = bill
      const cents = recurring.amount_cents * (recurring.currency === 'USD' ? rate : 1)
      const result = fit(m, recurring, recurring.transaction_type === 'income' ? -cents : cents)
      const isSure = result === 'sure'
      const days = daysApart(m.date, bill.dueDate)
      return result && days <= (isSure ? MAX_BILL_DAYS_APART : MAX_POSSIBLE_BILL_DAYS_APART) ? [{ m, bill, isSure, days }] : []
    })
  )
  pairs.sort((a, b) => Number(b.isSure) - Number(a.isSure) || a.days - b.days)

  const found = new Map<string, { bill: PendingRecurring; isSure: boolean }>()
  const used = new Set<PendingRecurring>()
  for (const { m, bill, isSure } of pairs) {
    if (found.has(m.key) || used.has(bill)) continue
    found.set(m.key, { bill, isSure })
    used.add(bill)
  }
  return found
}

/** What a movement is when it settles this bill. */
export const billDecision = ({ recurring }: PendingRecurring): Decision => ({
  type: recurring.transaction_type,
  categoryId: recurring.transaction_type === 'expense' ? recurring.category_id : null,
})

/** The payment a partial refund belongs to: Mercado Pago gives both the same reference. */
function refundedPayment(refund: Movement, movements: Movement[], saved: Map<string, Expense>): string | null {
  const reference = refund.key.split(':')[0]
  if (refund.kind !== 'refund' || !reference) return null
  const payment = movements.find((m) => m.cents < 0 && m.key.split(':')[0] === reference)
  return payment?.key ?? [...saved.keys()].find((key) => key.startsWith(`${reference}:-`)) ?? null
}

type ManualMatch = { expense: Expense; isSure: boolean }

/** Pairs movements with hand-entered rows, closest amount first and then closest date. */
function findManualEntries(movements: Movement[], tips: Map<string, Movement>, expenses: Expense[], recurring: RecurringTransaction[], fit: FitBill): Map<string, ManualMatch> {
  const templates = new Map(recurring.map((r) => [r.id, r]))
  // A card purchase never shows up in these files, only the payment of the whole bill
  const candidates = expenses.filter(
    (e) => !e.account_id && !e.is_installment && e.transaction_type !== 'transfer' && e.payment_method !== 'credit'
  )
  // Transfers and card payments count in no total, so leaving out a hand-entered one
  // does no harm, while an expense of the same amount would be wrongly replaced
  const pairs = movements.filter((m) => m.kind !== 'own' && m.kind !== 'card').flatMap((m) =>
    candidates.flatMap((expense) => {
      const tip = tips.get(m.key)
      const cents = includesTip(expense.amount_cents, m, tip) ? m.cents + tip!.cents : m.cents
      // Saved amounts are positive when money goes out, the opposite of a statement
      const difference = Math.abs(expense.amount_cents + cents)
      const isSure = difference <= Math.max(MIN_TOLERANCE_CENTS, Math.abs(cents) * MANUAL_TOLERANCE)
      // A bill confirmed from Inicio with last month's amount, and now here with the real one
      const template = expense.recurring_id && templates.get(expense.recurring_id)
      if (template && expense.recurring_period && fit(m, template, expense.amount_cents) === 'sure') {
        const days = Math.min(daysApart(m.date, expense.date), daysApart(m.date, dueDateFor(expense.recurring_period, template.day_of_month)))
        if (days <= MAX_BILL_DAYS_APART) return [{ m, expense, days, isSure: true, rank: difference <= MIN_TOLERANCE_CENTS ? 0 : 1 }]
      }
      if (!isSure && (m.kind !== 'purchase' || difference > Math.abs(cents) * POSSIBLE_TOLERANCE)) return []
      const isSalary = m.kind === 'salary' && expense.is_salary
      const days = isSalary
        ? Math.abs(differenceInCalendarDays(parseExpenseDate(m.date), parseExpenseDate(expense.date)))
        : weekdaysApart(m.date, expense.date)
      if (days > (isSalary ? MAX_SALARY_DAYS_APART : MAX_WEEKDAYS_APART)) return []
      return [{ m, expense, days, isSure, rank: difference <= MIN_TOLERANCE_CENTS ? 0 : isSure ? 1 : 2 }]
    })
  )
  pairs.sort((a, b) => a.rank - b.rank || a.days - b.days)

  const found = new Map<string, ManualMatch>()
  const used = new Set<string>()
  for (const { m, expense, isSure } of pairs) {
    if (found.has(m.key) || used.has(expense.id)) continue
    found.set(m.key, { expense, isSure })
    used.add(expense.id)
  }
  return found
}

const YIELD_TEXT = 'Rendimientos, días '

/** Groups daily interest by month, adding only the days not saved by an earlier import. */
function planYields(movements: Movement[], saved: Map<string, Expense>): YieldMonth[] {
  const months = new Map<string, Movement[]>()
  for (const m of movements) {
    const period = m.date.slice(0, 7)
    months.set(period, [...(months.get(period) ?? []), m])
  }
  return Array.from(months).flatMap(([period, all]) => {
    // Each import keeps its own row, so undoing one takes back exactly what it added
    const savedDays = new Set(
      Array.from(saved)
        .filter(([key]) => key.startsWith(`yield:${period}`))
        .flatMap(([, row]) => (row.statement_text ?? '').replace(YIELD_TEXT, '').split(' '))
    )
    const added = all.filter((m) => !savedDays.has(m.date.slice(8)))
    if (added.length === 0) return []
    const days = [...new Set(added.map((m) => m.date.slice(8)))].sort()
    return {
      key: `yield:${period}-${days[0]}`,
      date: `${period}-${days[days.length - 1]}`,
      cents: added.reduce((sum, m) => sum + m.cents, 0),
      count: added.length,
      text: YIELD_TEXT + days.join(' '),
    }
  })
}

export function buildImportPlan(input: {
  statement: Statement
  /** Null the first time this bank is imported */
  accountId: string | null
  expenses: Expense[]
  categories: Category[]
  rules: CategoryRule[]
  ownerName?: string
  recurring?: RecurringTransaction[]
  /** Today's dollar, to recognize bills set in dollars */
  exchangeRate?: number
  today?: Date
}): ImportPlan {
  const { statement, accountId, expenses, categories, ownerName, recurring = [], exchangeRate = 0, today } = input
  const saved = new Map(
    expenses.filter((e) => accountId && e.account_id === accountId && e.external_key).map((e) => [e.external_key as string, e])
  )
  const regular = statement.movements.filter((m) => m.kind !== 'yield')
  const tips = findTips(regular)
  // Tips already counted in an entry made by hand, which only keeps the order's key
  const covered = new Set(
    Array.from(tips).flatMap(([orderKey, tip]) => {
      const row = saved.get(orderKey)
      const order = regular.find((m) => m.key === orderKey)
      return row?.matched && order && includesTip(row.amount_cents, order, tip) ? [tip.key] : []
    })
  )
  const fresh = regular.filter((m) => !saved.has(m.key) && !covered.has(m.key))
  const freshKeys = new Set(fresh.map((m) => m.key))
  const cancelled = cancelledKeys(fresh)
  const freshTips = new Map(Array.from(tips).filter(([, tip]) => freshKeys.has(tip.key)))
  const fit = billMatcher(expenses)
  const open = fresh.filter((m) => !cancelled.has(m.key))
  const manual = findManualEntries(open, freshTips, expenses, recurring, fit)
  const tipOf = new Map(
    Array.from(freshTips).flatMap(([orderKey, tip]) => {
      const match = manual.get(orderKey)
      const order = fresh.find((m) => m.key === orderKey)
      return match && order && includesTip(match.expense.amount_cents, order, tip) ? [[tip.key, orderKey] as const] : []
    })
  )
  tipOf.forEach((_, tipKey) => manual.delete(tipKey))
  const bills = findBills(
    open.filter((m) => !tipOf.has(m.key) && !manual.get(m.key)?.expense.recurring_id),
    getPendingRecurring(recurring, expenses, today),
    exchangeRate,
    fit
  )

  const rules = new Map(input.rules.map((r) => [r.pattern, r]))
  const index = buildDescriptionIndex(expenses, 'expense')
  const categoryIds = new Set(categories.map((c) => c.id))
  const openTransfers = expenses.filter(
    (e) => e.transaction_type === 'transfer' && e.account_id && e.account_id !== accountId && !e.transfer_group_id
  )
  const takeCounterpart = (m: Movement): Expense | null => {
    const at = openTransfers.findIndex((e) => e.amount_cents === m.cents && weekdaysApart(e.date, m.date) <= MAX_WEEKDAYS_APART)
    return at === -1 ? null : openTransfers.splice(at, 1)[0]
  }

  const yields = planYields(statement.movements.filter((m) => m.kind === 'yield'), saved)

  return {
    movements: fresh.map((m) => {
      const found = bills.get(m.key)
      // Asking about the entry and the bill at once would be too much: only a sure one stays
      const bill = found && (found.isSure || !manual.has(m.key)) ? found : null
      const suggestion: Decision = cancelled.has(m.key)
        ? { type: 'skip', categoryId: null }
        : bill?.isSure
          ? billDecision(bill.bill)
          : suggest(m, rules, index, categoryIds, ownerName)
      return {
        ...m,
        suggestion,
        manual: manual.get(m.key)?.expense ?? null,
        manualIsSure: manual.get(m.key)?.isSure ?? false,
        tipOf: tipOf.get(m.key) ?? null,
        counterpart: suggestion.type === 'transfer' ? takeCounterpart(m) : null,
        bill: bill?.bill ?? null,
        billIsSure: bill?.isSure ?? false,
        refundOfKey: cancelled.has(m.key) ? null : refundedPayment(m, regular, saved),
      }
    }),
    yields,
    alreadyImported: statement.movements.length - fresh.length - yields.reduce((sum, y) => sum + y.count, 0),
  }
}

/** Official dollar rate by day ('YYYY-MM-DD'). Weekends use the last one before them. */
export type RateByDate = (date: string) => number

export type SaveImportInput = {
  account: { id: string } | { id: null; name: string; kind: string; provider: string }
  fileName: string
  statement: Statement
  plan: ImportPlan
  /** Final choice per movement key */
  decisions: Map<string, Decision>
  /** Movement keys the user said are not the entry made by hand */
  notManual: Set<string>
  /** Movement keys the user said are not that fixed bill */
  notBill: Set<string>
  /** Statement texts whose choice should be used next time */
  remember: Set<string>
  rateFor: RateByDate
}

/** Builds the payload for the save_import database function. */
export function buildImportPayload(input: SaveImportInput) {
  const { statement, plan, decisions, notManual, notBill, remember, rateFor } = input
  const money = (cents: number, date: string) => {
    const rate = rateFor(date)
    return { amount_cents: -cents, exchange_rate: rate, usd_amount_cents: Math.round(-cents / rate) }
  }
  const isMatched = (m: PlannedMovement) => m.manual !== null && !notManual.has(m.key)
  const matchedKeys = new Set(plan.movements.filter(isMatched).map((m) => m.key))
  const added = plan.movements
    // A tip goes wherever its order goes: already in the matched entry, or added next to it
    .filter((m) => !matchedKeys.has(m.key) && !(m.tipOf && matchedKeys.has(m.tipOf)))
    .map((m) => ({ m, decision: (m.tipOf && decisions.get(m.tipOf)) || (decisions.get(m.key) ?? m.suggestion) }))
    .filter(({ decision }) => decision.type !== 'skip')

  const rules = new Map(
    added
      .filter(({ m, decision }) => remember.has(m.text) && (decision.type !== 'expense' || decision.categoryId))
      .map(({ m, decision }) => [
        rulePattern(m.text),
        { pattern: rulePattern(m.text), transaction_type: decision.type, category_id: decision.categoryId },
      ])
  )

  return {
    account: input.account,
    file_name: input.fileName,
    period_start: statement.periodStart,
    period_end: statement.periodEnd,
    opening_balance_cents: statement.openingCents,
    closing_balance_cents: statement.closingCents,
    row_count: statement.movements.length,
    rows: [
      ...added.map(({ m, decision }) => ({
        ...money(m.cents, m.date),
        description: m.name.slice(0, 200),
        category_id: decision.type === 'expense' ? decision.categoryId : null,
        date: m.date,
        transaction_type: decision.type,
        is_salary: decision.type === 'income' && m.kind === 'salary',
        statement_text: m.text,
        external_key: m.key,
        transfer_with: decision.type === 'transfer' ? (m.counterpart?.id ?? null) : null,
      })),
      ...plan.yields.map((y) => ({
        ...money(y.cents, y.date),
        description: 'Rendimientos',
        category_id: null,
        date: y.date,
        transaction_type: 'income',
        is_salary: false,
        statement_text: y.text,
        external_key: y.key,
        transfer_with: null,
      })),
    ],
    matches: plan.movements
      .filter(isMatched)
      .map((m) => ({ expense_id: m.manual!.id, statement_text: m.text, external_key: m.key })),
    rules: Array.from(rules.values()),
    // Marks the month of each fixed bill as confirmed
    bills: [
      ...added.map(({ m, decision }) => ({ m, type: decision.type })),
      ...plan.movements.filter(isMatched).map((m) => ({ m, type: m.manual!.transaction_type })),
    ].flatMap(({ m, type }) =>
      m.bill && !notBill.has(m.key) && type === m.bill.recurring.transaction_type
        ? [{ external_key: m.key, recurring_id: m.bill.recurring.id, period: m.bill.period }]
        : []
    ),
    refunds: added.flatMap(({ m, decision }) => (m.refundOfKey && decision.type === 'income' ? [{ external_key: m.key, payment_key: m.refundOfKey }] : [])),
  }
}
