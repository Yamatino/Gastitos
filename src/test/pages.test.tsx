import { screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { addMonths, format, startOfMonth, subMonths } from 'date-fns'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { CategoriesSheet } from '../components/CategoriesSheet'
import { AnalysisPage } from '../pages/AnalysisPage'
import { HomePage } from '../pages/HomePage'
import { MovementsPage } from '../pages/MovementsPage'
import type { Category, Expense } from '../services/supabase'
import { useDataStore } from '../stores/dataStore'
import { useUIStore } from '../stores/uiStore'
import { useUserStore } from '../stores/userStore'
import { EMPTY_FILTERS } from '../lib/transactionFilters'
import { render } from './test-utils'

vi.mock('../services/supabase', () => ({ supabase: {} }))

const categories = [
  { id: 'food', name: 'Comida', icon: '🍔', color: '#ff6b6b' },
  { id: 'bus', name: 'Transporte', icon: '🚌', color: '#4dabf7' },
] as Category[]

const now = new Date()
const lastMonth = subMonths(startOfMonth(now), 1)
// The 1st: in the past or today, whatever day the tests run
const thisMonth = format(startOfMonth(now), 'yyyy-MM-dd')
const previous = format(lastMonth, 'yyyy-MM-dd')

let seq = 0
const tx = (over: Partial<Expense>): Expense => ({
  id: `t${seq++}`, user_id: 'u1', description: 'Algo', amount_cents: 1000, currency: 'ARS', exchange_rate: 1000, usd_amount_cents: 1,
  category_id: 'food', payment_method: 'debit', is_installment: false, installment_group_id: null, installment_number: null,
  total_installments: null, installment_amount_cents: null, date: thisMonth, status: 'paid', created_at: '', updated_at: '',
  transaction_type: 'expense', is_salary: false, ...over,
})
const plan = (number: number, date: Date) =>
  tx({
    description: `Notebook (${number}/3)`, amount_cents: 30000, is_installment: true, installment_group_id: 'g', installment_number: number,
    total_installments: 3, status: 'pending', date: format(date, 'yyyy-MM-dd'),
  })

beforeEach(() => {
  useUserStore.setState({ showUsd: false, hideTotalAmount: false, exchangeRate: 1000, budgets: {}, monthlySavingsGoalUSD: 0 })
  useUIStore.setState({ selectedMonth: now.getMonth(), selectedYear: now.getFullYear(), searchQuery: '', filters: EMPTY_FILTERS, entry: null })
  useDataStore.setState({
    categories,
    recurring: [],
    importData: { accounts: [], imports: [{ id: 'i' } as never], rules: [] },
    expenses: [
      tx({ description: 'Sueldo', transaction_type: 'income', amount_cents: -500000, category_id: null, is_salary: true }),
      tx({ description: 'Pizza', amount_cents: 15050 }),
      tx({ description: 'Colectivo', amount_cents: 8000, category_id: 'bus' }),
      tx({ description: 'Kiosco', amount_cents: 2000, category_id: null }),
      tx({ description: 'A Mercado Pago', transaction_type: 'transfer', amount_cents: 900000, category_id: null }),
      tx({ description: 'Helado de antes', amount_cents: 50100, date: previous }),
    ],
  })
})

describe('Inicio', () => {
  it('counts spending, income and what is left, without transfers', () => {
    render(<HomePage />)
    expect(screen.getByText('$ 250,50')).toBeInTheDocument()
    expect(screen.getByText('50% menos que en', { exact: false })).toBeInTheDocument()
    expect(screen.getByText('Podés gastar').nextSibling).toHaveTextContent('$ 4.749,50')
  })

  it('takes what came back off the expense, in the month it was spent', () => {
    useDataStore.setState({
      expenses: [
        tx({ id: 'dinner', description: 'Cena', amount_cents: 40000 }),
        tx({ description: 'De Ana', transaction_type: 'income', amount_cents: -15000, category_id: null, refund_of: 'dinner' }),
        tx({ description: 'Sueldo', transaction_type: 'income', amount_cents: -100000, category_id: null, is_salary: true }),
      ],
    })
    render(<HomePage />)
    expect(screen.getByText('Gastaste').closest('section')).toHaveTextContent(/\$\s250/)
    expect(screen.getByText('Ingresos').nextSibling).toHaveTextContent(/^\$\s1\.000$/)
    expect(screen.getByText('Devolución de Cena')).toBeInTheDocument()
    expect(screen.getByText(/te devolvieron \$\s150/)).toBeInTheDocument()
  })

  it('takes you to the expenses without a category', async () => {
    render(<HomePage />)
    expect(screen.getByText('1 gasto sin categoría')).toBeInTheDocument()
    await userEvent.click(screen.getByRole('button', { name: 'Ver' }))
    expect(useUIStore.getState()).toMatchObject({ screen: 'movimientos', filters: { categoryIds: ['none'] } })
  })

  it('sets aside the fixed bills still to be paid', () => {
    const rent = (amount_cents: number) => ({
      id: 'rent', user_id: 'u1', description: 'Alquiler', amount_cents, currency: 'ARS' as const, transaction_type: 'expense' as const, category_id: 'food',
      payment_method: 'debit' as const, is_salary: false, day_of_month: 1, start_period: format(now, 'yyyy-MM'), skipped_periods: [], active: true, created_at: '',
    })
    useDataStore.setState({ recurring: [rent(100000)] })
    const { unmount } = render(<HomePage />)
    expect(screen.getByText('Podés gastar').nextSibling).toHaveTextContent('$ 3.749,50')
    expect(screen.getByText(/Ya descontamos \$\s1\.000 de gastos fijos/)).toBeInTheDocument()
    unmount()
    useDataStore.setState({ recurring: [rent(500000)] })
    render(<HomePage />)
    expect(screen.getByText('Te falta').nextSibling).toHaveTextContent('$ 250,50')
  })

  it('leaves other months as they were', () => {
    useUIStore.setState({ selectedMonth: lastMonth.getMonth(), selectedYear: lastMonth.getFullYear() })
    useUserStore.setState({ budgets: { food: 100 } })
    useDataStore.setState({ expenses: [tx({ transaction_type: 'income', amount_cents: -90000, date: previous }), tx({ amount_cents: 50000, date: previous })] })
    render(<HomePage />)
    expect(screen.getByText('Te queda').nextSibling).toHaveTextContent('$ 400')
    expect(screen.queryByText(/por día/)).not.toBeInTheDocument()
    expect(screen.queryByText('Presupuestos')).not.toBeInTheDocument()
  })

  it('warns about budgets close to the limit or past it, worst first', async () => {
    useUserStore.setState({ budgets: { food: 18000, bus: 7000 } })
    render(<HomePage />)
    const card = screen.getByRole('heading', { name: 'Presupuestos' }).closest('section')!
    const rows = within(card).getAllByRole('button')
    expect(rows[0]).toHaveTextContent(/Transporte\$\s10 por encima de \$\s70/)
    expect(rows[1]).toHaveTextContent(/ComidaTe quedan \$\s29,50 de \$\s180/)
    await userEvent.click(rows[0])
    expect(useUIStore.getState()).toMatchObject({ screen: 'movimientos', filters: { categoryIds: ['bus'] } })
  })

  it('says nothing about budgets with room left', () => {
    useUserStore.setState({ budgets: { food: 100000 } })
    render(<HomePage />)
    expect(screen.queryByText('Presupuestos')).not.toBeInTheDocument()
  })

  it('hides every amount', async () => {
    const { container } = render(<HomePage />)
    await userEvent.click(screen.getByRole('button', { name: 'Ocultar montos' }))
    expect(container).not.toHaveTextContent(/\$\s*\d/)
  })

  it('asks for a statement only when last month is missing', () => {
    const until = (date: Date) => ({
      accounts: [{ id: 'a', name: 'Banco Nación', kind: 'bank' as const, provider: 'bna' }],
      imports: [{ id: 'i', account_id: 'a', period_end: format(date, 'yyyy-MM-dd') } as never],
      rules: [],
    })
    useDataStore.setState({ importData: until(lastMonth) })
    const { unmount } = render(<HomePage />)
    expect(screen.getByText('Importar Banco Nación')).toBeInTheDocument()
    unmount()
    useDataStore.setState({ importData: until(new Date(now.getFullYear(), now.getMonth(), 0)) })
    render(<HomePage />)
    expect(screen.queryByText('Importar Banco Nación')).not.toBeInTheDocument()
  })
})

describe('Movimientos', () => {
  it('searches every month, by description or category', async () => {
    render(<MovementsPage />)
    expect(screen.queryByText('Helado de antes')).not.toBeInTheDocument()
    await userEvent.type(screen.getByLabelText('Buscar movimientos'), 'comida')
    expect(screen.getByText('Helado de antes')).toBeInTheDocument()
    expect(screen.getByText('2 movimientos', { exact: false })).toHaveTextContent('$ 651,50 en gastos')
    expect(screen.queryByText('Colectivo')).not.toBeInTheDocument()
  })

  it('filters by type, and opens what you tap', async () => {
    render(<MovementsPage />)
    await userEvent.click(screen.getByRole('button', { name: 'Transferencias' }))
    expect(screen.queryByText('Pizza')).not.toBeInTheDocument()
    await userEvent.click(screen.getByRole('button', { name: /A Mercado Pago/ }))
    expect(useUIStore.getState().entry).toMatchObject({ description: 'A Mercado Pago' })
  })
})

describe('Análisis', () => {
  it('adds up to the month, expenses without a category included', () => {
    render(<AnalysisPage />)
    const card = screen.getByRole('heading', { name: 'Categorías' }).closest('section')!
    const amounts = within(card).getAllByText(/^\$/).map((e) => e.textContent!.replace(/\s/g, ' '))
    expect(amounts).toEqual(['$ 150,50', '$ 80', '$ 20'])
    expect(within(card).getByText('Sin categoría', { exact: false })).toBeInTheDocument()
  })

  it('says by how much a budget was passed', () => {
    useUserStore.setState({ budgets: { food: 10000, bus: 20000 } })
    render(<AnalysisPage />)
    expect(screen.getByText(/\$\s50,50 por encima de \$\s100/)).toBeInTheDocument()
    expect(screen.getByText(/^de \$\s200/)).toBeInTheDocument()
  })

  it('shows what is left to pay in installments', () => {
    useDataStore.setState({ expenses: [plan(1, subMonths(now, 1)), plan(2, now), plan(3, addMonths(now, 1))] })
    render(<AnalysisPage />)
    const card = screen.getByRole('heading', { name: 'Cuotas que vienen' }).closest('section')!
    expect(card).toHaveTextContent(/\$\s600/)
    expect(card).toHaveTextContent('1 de 3 pagadas')
  })
})

describe('Categorías', () => {
  it('needs somewhere to move the transactions before deleting one in use', async () => {
    const removeCategory = vi.fn().mockResolvedValue(undefined)
    const original = useDataStore.getState().removeCategory
    useDataStore.setState({ removeCategory })
    try {
      render(<CategoriesSheet onClose={vi.fn()} />)
      await userEvent.click(screen.getByRole('button', { name: /Comida/ }))
      await userEvent.click(screen.getByRole('button', { name: 'Eliminar' }))
      const confirmButton = screen.getByRole('button', { name: 'Mover y eliminar' })
      expect(confirmButton).toBeDisabled()
      await userEvent.selectOptions(screen.getByRole('combobox'), 'bus')
      await userEvent.click(confirmButton)
      expect(removeCategory).toHaveBeenCalledWith('food', 'bus')
    } finally {
      useDataStore.setState({ removeCategory: original })
    }
  })
})
