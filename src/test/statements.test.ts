import { describe, expect, it } from 'vitest'
import { parseStatement } from '../lib/statements'

const mercadoPago = (rows: string[], totals = '1.000,00;500,00;-300,50;1.199,50') =>
  ['INITIAL_BALANCE;CREDITS;DEBITS;FINAL_BALANCE', totals, '', 'RELEASE_DATE;TRANSACTION_TYPE;REFERENCE_ID;TRANSACTION_NET_AMOUNT;PARTIAL_BALANCE', ...rows, ''].join('\r\n')
const bna = (rows: string[]) => ['Fecha,Comprobante,Concepto,Monto,Saldo', ...rows, ''].join('\n')

describe('Mercado Pago statement', () => {
  const file = mercadoPago([
    '01-12-2026;Ingreso de dinero ;111;500,00;1.500,00',
    '02-12-2026;Pago en tienda física Almacén Norte;222;-200,50;1.299,50',
    '03-12-2026;Transferencia enviada Ana  Prueba;333;-100,00;1.199,50',
  ])

  it('reads dates, amounts, names and balances', () => {
    const statement = parseStatement(file)
    expect(statement).toMatchObject({
      provider: 'mercadopago',
      periodStart: '2026-12-01',
      periodEnd: '2026-12-03',
      openingCents: 100000,
      closingCents: 119950,
      balanced: true,
    })
    expect(statement.movements.map(({ date, kind, name, cents }) => [date, kind, name, cents])).toEqual([
      ['2026-12-01', 'own', 'Ingreso de dinero', 50000],
      ['2026-12-02', 'purchase', 'Almacén Norte', -20050],
      ['2026-12-03', 'sent', 'Ana Prueba', -10000],
    ])
  })

  it('reads the same with a byte order mark', () => {
    expect(parseStatement('\uFEFF' + file)).toEqual(parseStatement(file))
  })

  it('warns when a movement is missing', () => {
    const lines = file.split('\r\n')
    lines.splice(5, 1)
    expect(parseStatement(lines.join('\r\n')).balanced).toBe(false)
  })

  it('keeps a payment and its refund apart, though they share the reference', () => {
    const { movements } = parseStatement(
      mercadoPago(['01-12-2026;Pago Tienda X;9;-50,00;950,00', '01-12-2026;Devolución de pago Tienda X;9;50,00;1.000,00'])
    )
    expect(movements.map((m) => m.kind)).toEqual(['purchase', 'refund'])
    expect(new Set(movements.map((m) => m.key)).size).toBe(2)
  })
})

describe('Banco Nación statement', () => {
  it('reads the newest-first file, where Saldo is the balance before the movement', () => {
    const statement = parseStatement(
      bna([
        '05/12/2026,0,RENDIMIENTO DIARIO PESOS,"$ 10,00","$ 890,00"',
        '04/12/2026,77,CPRA MERPAGO*KIOSCOSOL,"$ -110,00","$ 1.000,00"',
      ])
    )
    expect(statement).toMatchObject({ provider: 'bna', openingCents: 100000, closingCents: 90000, balanced: true })
    expect(statement.movements.map(({ kind, name, cents }) => [kind, name, cents])).toEqual([
      ['yield', 'Rendimientos', 1000],
      ['purchase', 'Kioscosol', -11000],
    ])
  })

  it('tells apart salary, card payments, own transfers and money sent to others', () => {
    const concepts = ['TRANSF. DEP. HABERES - CUIT/CUIL: 1', 'PM/TOT. RES. VISA', 'DB TRANSF PREA/PROG/PULL - CUIT/CUIL: 1', 'DB TRANSFERENCIA ENVIADA - CUIT/CUIL: 2']
    const { movements } = parseStatement(bna(concepts.map((c, i) => `0${9 - i}/12/2026,${i},${c},"$ ${i ? '-' : ''}5,00","$ 1,00"`)))
    expect(movements.map((m) => m.kind)).toEqual(['salary', 'card', 'own', 'sent'])
  })

  it('numbers identical movements of one day, so both are kept', () => {
    const row = '04/12/2026,0,CPRA CAFE,"$ -5,00","$ 10,00"'
    const keys = parseStatement(bna([row, row])).movements.map((m) => m.key)
    expect(new Set(keys).size).toBe(2)
  })
})

describe('files that cannot be imported', () => {
  it.each([
    ['%PDF-1.7\n...', /PDF/],
    ['TRANSACTION_DATE;SOURCE_ID;REAL_AMOUNT\n', /account_statement/],
    ['a,b,c\n1,2,3\n', /No reconocemos/],
    ['', /No reconocemos/],
    [bna([]), /no tiene movimientos/],
    // A line that can't be read stops the import: skipping it would lose a movement
    [bna(['04/12/2026,1,CPRA CAFE,"$ 5.00","$ 10,00"']), /CPRA CAFE/],
    [bna(['2026-12-04,1,CPRA CAFE,"$ 5,00","$ 10,00"']), /CPRA CAFE/],
  ])('explains why (%#)', (content, message) => {
    expect(() => parseStatement(content)).toThrow(message)
  })
})
