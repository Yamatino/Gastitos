// Reads the statement files the bank and Mercado Pago let you download. Everything
// happens in the browser: the file itself is never uploaded.

export type MovementKind =
  | 'purchase'
  | 'sent' // to someone else
  | 'received'
  | 'own' // between the user's own accounts
  | 'card' // paying a credit card bill
  | 'salary'
  | 'yield' // daily interest on the balance
  | 'refund'

export type Movement = {
  /** Identifies the movement within its account, the same in every file it appears in */
  key: string
  date: string
  /** The statement's own wording */
  text: string
  /** Readable name for the list */
  name: string
  kind: MovementKind
  /** Positive when money came in, negative when it went out */
  cents: number
}

export type Provider = 'bna' | 'mercadopago'

export type Statement = {
  provider: Provider
  movements: Movement[]
  periodStart: string
  periodEnd: string
  openingCents: number
  closingCents: number
  /** False when the balances don't add up, so a movement may be missing from the file */
  balanced: boolean
}

export const PROVIDERS: Record<Provider, { name: string; kind: 'bank' | 'wallet' }> = {
  bna: { name: 'Banco Nación', kind: 'bank' },
  mercadopago: { name: 'Mercado Pago', kind: 'wallet' },
}

/** A file that can't be imported. The message is shown to the user as is. */
export class StatementError extends Error {}

/** Splits CSV text into rows, handling quoted fields. */
function parseCsv(text: string, delimiter: string): string[][] {
  const rows: string[][] = []
  let row: string[] = []
  let field = ''
  let quoted = false
  for (let i = 0; i < text.length; i++) {
    const c = text[i]
    if (quoted) {
      if (c !== '"') field += c
      else if (text[i + 1] === '"') field += text[++i]
      else quoted = false
    } else if (c === '"') quoted = true
    else if (c === delimiter) {
      row.push(field)
      field = ''
    } else if (c === '\n') {
      rows.push([...row, field])
      row = []
      field = ''
    } else if (c !== '\r') field += c
  }
  if (field || row.length > 0) rows.push([...row, field])
  return rows.filter((r) => r.some((f) => f.trim()))
}

/** "$ -33.400,50" -> -3340050 */
function parseAmount(raw: string, line: string[]): number {
  const clean = raw.replace(/[$\s]/g, '')
  if (!/^-?\d{1,3}(\.?\d{3})*(,\d{1,2})?$/.test(clean)) throw unreadable(line)
  const [whole, decimals = ''] = clean.replace('-', '').replace(/\./g, '').split(',')
  const cents = Number(whole) * 100 + Number(decimals.padEnd(2, '0'))
  return clean.startsWith('-') ? -cents : cents
}

/** "31/12/2026" or "31-12-2026" -> "2026-12-31" */
function parseDate(raw: string, line: string[]): string {
  const match = raw.trim().match(/^(\d{2})[/-](\d{2})[/-](\d{4})$/)
  if (!match || Number(match[2]) > 12 || Number(match[1]) > 31) throw unreadable(line)
  return `${match[3]}-${match[2]}-${match[1]}`
}

// Stops the import instead of skipping the line, which would lose a movement unnoticed
const unreadable = (line: string[]) =>
  new StatementError(`No pudimos leer esta línea del archivo: "${line.join(' ').trim().slice(0, 80)}". No se importó nada.`)

const clean = (text: string) => text.replace(/\s+/g, ' ').trim()

/** "CAFE DEL SUR" -> "Cafe Del Sur"; leaves mixed case alone */
const titleCase = (text: string) =>
  text === text.toUpperCase() ? text.toLowerCase().replace(/(^|[\s*.-])(\p{L})/gu, (m) => m.toUpperCase()) : text

type Described = { kind: MovementKind; name: string }

function describeMercadoPago(text: string, cents: number): Described {
  const after = (pattern: RegExp) => clean(text.replace(pattern, ''))
  if (/^Rendimientos/i.test(text)) return { kind: 'yield', name: 'Rendimientos' }
  if (/^(Ingreso|Retiro) de dinero/i.test(text)) return { kind: 'own', name: text }
  if (/^Pago de resumen/i.test(text)) return { kind: 'card', name: 'Pago de tarjeta' }
  if (/^Devoluci[oó]n/i.test(text)) return { kind: 'refund', name: text }
  if (/^Transferencia enviada/i.test(text)) return { kind: 'sent', name: after(/^Transferencia enviada/i) || text }
  if (/^Transferencia recibida/i.test(text)) return { kind: 'received', name: after(/^Transferencia recibida/i) || text }
  const name = after(/^(Pago en tienda física|Pago de servicio|Pago de suscripción|Recarga de transporte|Pago)(?=\s|$)/i)
  return { kind: cents < 0 ? 'purchase' : 'received', name: titleCase(name || text) }
}

function describeBna(text: string, cents: number): Described {
  if (/^(RENDIMIENTO|INTERESES CAPITALIZADOS)/i.test(text)) return { kind: 'yield', name: 'Rendimientos' }
  if (/HABERES/i.test(text)) return { kind: 'salary', name: 'Sueldo' }
  if (/^PM\/TOT/i.test(text)) return { kind: 'card', name: /VISA/i.test(text) ? 'Pago de tarjeta Visa' : 'Pago de tarjeta Mastercard' }
  // Another app (Mercado Pago, for one) pulling money from the account
  if (/PREA\/PROG\/PULL|DEBIN/i.test(text)) return { kind: 'own', name: 'Transferencia a otra cuenta' }
  if (/^DB TRANSF/i.test(text)) return { kind: 'sent', name: 'Transferencia enviada' }
  if (/^CR TRANSF/i.test(text)) return { kind: 'received', name: 'Transferencia recibida' }
  const name = clean(text.replace(/^CPRA\s+/i, '').replace(/^MERPAGO\*/i, '').replace(/\*/g, ' '))
  return { kind: cents < 0 ? 'purchase' : 'received', name: titleCase(name || text) }
}

/** Adds ":2", ":3"... to repeated keys: two identical movements on one day are both real. */
function numberRepeats(movements: Movement[]): Movement[] {
  const seen = new Map<string, number>()
  return movements.map((m) => {
    const count = (seen.get(m.key) || 0) + 1
    seen.set(m.key, count)
    return count === 1 ? m : { ...m, key: `${m.key}:${count}` }
  })
}

function toStatement(provider: Provider, movements: Movement[], openingCents: number, closingCents: number, balanced: boolean): Statement {
  if (movements.length === 0) throw new StatementError('El archivo no tiene movimientos.')
  const dates = movements.map((m) => m.date).sort()
  return {
    provider,
    movements: numberRepeats(movements),
    periodStart: dates[0],
    periodEnd: dates[dates.length - 1],
    openingCents,
    closingCents,
    balanced,
  }
}

// Totals first, then one row per movement with the balance after it, oldest first
function parseMercadoPago(text: string): Statement {
  const rows = parseCsv(text, ';')
  const start = rows.findIndex((r) => r[0] === 'RELEASE_DATE')
  if (start < 2 || rows[start].join(';') !== 'RELEASE_DATE;TRANSACTION_TYPE;REFERENCE_ID;TRANSACTION_NET_AMOUNT;PARTIAL_BALANCE') {
    throw new StatementError('Mercado Pago cambió el formato de este archivo y todavía no sabemos leerlo.')
  }
  const openingCents = parseAmount(rows[1][0], rows[1])
  const closingCents = parseAmount(rows[1][3] ?? '', rows[1])

  let balance = openingCents
  let balanced = true
  const movements = rows.slice(start + 1).map((r): Movement => {
    if (r.length !== 5) throw unreadable(r)
    const cents = parseAmount(r[3], r)
    const statementText = clean(r[1])
    balance += cents
    if (balance !== parseAmount(r[4], r)) balanced = false
    // A payment and its refund share the reference, so the amount is part of the key
    return {
      key: `${r[2].trim()}:${cents}`,
      date: parseDate(r[0], r),
      text: statementText,
      ...describeMercadoPago(statementText, cents),
      cents,
    }
  })
  return toStatement('mercadopago', movements, openingCents, closingCents, balanced && balance === closingCents)
}

// Newest first. "Saldo" is the balance before that row's movement.
function parseBna(text: string): Statement {
  const [, ...rows] = parseCsv(text, ',')
  const balances: number[] = []
  const movements = rows.map((r): Movement => {
    if (r.length !== 5) throw unreadable(r)
    const date = parseDate(r[0], r)
    const cents = parseAmount(r[3], r)
    const statementText = clean(r[2])
    balances.push(parseAmount(r[4], r))
    return { key: `${date}:${r[1].trim()}:${cents}`, date, text: statementText, ...describeBna(statementText, cents), cents }
  })
  const balanced = movements.every((m, i) => i === 0 || balances[i - 1] === balances[i] + m.cents)
  const closing = movements.length > 0 ? balances[0] + movements[0].cents : 0
  return toStatement('bna', movements, balances[balances.length - 1] ?? 0, closing, balanced)
}

export function parseStatement(content: string): Statement {
  const text = content.replace(/^\uFEFF/, '')
  const firstLine = text.slice(0, text.search(/[\r\n]|$/)).replace(/"/g, '')
  if (firstLine.startsWith('INITIAL_BALANCE;')) return parseMercadoPago(text)
  if (/^Fecha,Comprobante,Concepto,Monto,Saldo/i.test(firstLine)) return parseBna(text)
  if (firstLine.startsWith('%PDF')) {
    throw new StatementError('Es un PDF. Descargá los movimientos en formato CSV e intentá de nuevo.')
  }
  if (/SOURCE_ID|TRANSACTION_AMOUNT/.test(firstLine)) {
    throw new StatementError('Es otro reporte de Mercado Pago, al que le faltan movimientos. Descargá el resumen de cuenta ("account_statement") en CSV.')
  }
  throw new StatementError('No reconocemos este archivo. Por ahora se pueden importar los CSV de Banco Nación y de Mercado Pago.')
}
