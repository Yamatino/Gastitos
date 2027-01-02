// Decides what to do with each movement of a statement before the user reviews it:
// skip what's already saved, spot what was entered by hand, recognize transfers
// between own accounts, and suggest a category from past choices.
import { addDays, differenceInCalendarDays, isWeekend } from 'date-fns'
import type { Category, CategoryRule, Expense } from '../services/supabase'
import { parseExpenseDate } from './dateBuckets'
import { buildDescriptionIndex, type DescriptionIndex } from './entrySuggestions'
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
// Shorter past descriptions match too many things to trust
const MIN_HISTORY_LENGTH = 4

/** How a statement text is remembered in category_rules. */
export const rulePattern = (text: string) => text.toLowerCase().slice(0, 200).trim()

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

type ManualMatch = { expense: Expense; isSure: boolean }

/** Pairs movements with hand-entered rows, closest amount first and then closest date. */
function findManualEntries(movements: Movement[], tips: Map<string, Movement>, expenses: Expense[]): Map<string, ManualMatch> {
  const candidates = expenses.filter((e) => !e.account_id && !e.is_installment && e.transaction_type !== 'transfer')
  // Transfers and card payments count in no total, so leaving out a hand-entered one
  // does no harm, while an expense of the same amount would be wrongly replaced
  const pairs = movements.filter((m) => m.kind !== 'own' && m.kind !== 'card').flatMap((m) =>
    candidates.flatMap((expense) => {
      const tip = tips.get(m.key)
      const cents = includesTip(expense.amount_cents, m, tip) ? m.cents + tip!.cents : m.cents
      // Saved amounts are positive when money goes out, the opposite of a statement
      const difference = Math.abs(expense.amount_cents + cents)
      const isSure = difference <= Math.max(MIN_TOLERANCE_CENTS, Math.abs(cents) * MANUAL_TOLERANCE)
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
}): ImportPlan {
  const { statement, accountId, expenses, categories, ownerName } = input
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
  const manual = findManualEntries(fresh.filter((m) => !cancelled.has(m.key)), freshTips, expenses)
  const tipOf = new Map(
    Array.from(freshTips).flatMap(([orderKey, tip]) => {
      const match = manual.get(orderKey)
      const order = fresh.find((m) => m.key === orderKey)
      return match && order && includesTip(match.expense.amount_cents, order, tip) ? [[tip.key, orderKey] as const] : []
    })
  )
  tipOf.forEach((_, tipKey) => manual.delete(tipKey))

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
      const suggestion: Decision = cancelled.has(m.key)
        ? { type: 'skip', categoryId: null }
        : suggest(m, rules, index, categoryIds, ownerName)
      return {
        ...m,
        suggestion,
        manual: manual.get(m.key)?.expense ?? null,
        manualIsSure: manual.get(m.key)?.isSure ?? false,
        tipOf: tipOf.get(m.key) ?? null,
        counterpart: suggestion.type === 'transfer' ? takeCounterpart(m) : null,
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
  /** Statement texts whose choice should be used next time */
  remember: Set<string>
  rateFor: RateByDate
}

/** Builds the payload for the save_import database function. */
export function buildImportPayload(input: SaveImportInput) {
  const { statement, plan, decisions, notManual, remember, rateFor } = input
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
  }
}
