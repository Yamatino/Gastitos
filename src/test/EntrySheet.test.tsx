import { describe, it, expect, afterEach, beforeEach, vi } from 'vitest'
import { fireEvent, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { render } from './test-utils'
import { EntrySheet } from '../components/EntrySheet'
import { useDataStore } from '../stores/dataStore'
import { useToastStore } from '../stores/toastStore'
import { useUserStore } from '../stores/userStore'
import type { Category, Expense } from '../services/supabase'
import type { User } from '@supabase/supabase-js'

vi.mock('../services/supabase', () => ({
  supabase: { auth: { getUser: vi.fn() }, from: vi.fn(), rpc: vi.fn() },
}))

const categories: Category[] = [
  { id: 'super', user_id: 'u1', name: 'Supermercado', icon: '🛒', color: '#F59E0B', is_default: false, created_at: '' },
  { id: 'salida', user_id: 'u1', name: 'Salida', icon: '🍻', color: '#EC4899', is_default: false, created_at: '' },
  { id: 'auto', user_id: 'u1', name: 'Auto', icon: '🚗', color: '#3B82F6', is_default: false, created_at: '' },
]

let seq = 0
function tx(overrides: Partial<Expense>): Expense {
  return {
    id: `t${seq++}`, user_id: 'u1', description: 'x', amount_cents: 1000, currency: 'ARS', exchange_rate: 1000,
    usd_amount_cents: 1, category_id: 'super', payment_method: 'debit', is_installment: false,
    installment_group_id: null, installment_number: null, total_installments: null, installment_amount_cents: null,
    date: new Date().toISOString().slice(0, 10), status: 'paid', created_at: '2026-10-01T10:00:00Z', updated_at: '',
    transaction_type: 'expense', is_salary: false, ...overrides,
  }
}

const renderModal = () =>
  render(<EntrySheet editing={null} onClose={vi.fn()} />)

const isSelected = (name: RegExp) => screen.getByRole('radio', { name }).getAttribute('aria-checked') === 'true'

describe('EntrySheet: faster entry', () => {
  beforeEach(() => {
    useUserStore.setState({ user: { id: 'u1' } as User, exchangeRate: 1000, exchangeRateAvailable: true })
    useDataStore.setState({
      categories,
      expenses: [
        tx({ description: 'Coto', category_id: 'super', created_at: '2026-10-01T10:00:00Z' }),
        tx({ description: 'Coto', category_id: 'super', created_at: '2026-10-02T10:00:00Z' }),
        tx({ description: 'Cerveza', category_id: 'salida', created_at: '2026-10-05T10:00:00Z' }), // most recent
      ],
    })
  })

  it('preselects the category of the last expense added', () => {
    renderModal()
    expect(isSelected(/Salida/)).toBe(true)
  })

  it('lists categories most used first', () => {
    renderModal()
    const names = screen.getAllByRole('radio').map((chip) => chip.textContent)
    expect(names).toEqual(['🛒 Supermercado', '🍻 Salida', '🚗 Auto'])
  })

  it('suggests past descriptions and fills in their category', async () => {
    const user = userEvent.setup()
    renderModal()

    await user.type(screen.getByPlaceholderText('¿En qué?'), 'co')
    await user.click(screen.getByRole('button', { name: 'Coto' }))

    expect(screen.getByPlaceholderText('¿En qué?')).toHaveValue('Coto')
    expect(isSelected(/Supermercado/)).toBe(true)
  })

  it('fills in the category when a known description is typed in full', async () => {
    const user = userEvent.setup()
    renderModal()

    await user.type(screen.getByPlaceholderText('¿En qué?'), 'coto')

    expect(isSelected(/Supermercado/)).toBe(true)
  })

  it('keeps a category the user tapped, even when the description suggests another', async () => {
    const user = userEvent.setup()
    renderModal()

    await user.click(screen.getByRole('radio', { name: /Auto/ }))
    await user.type(screen.getByPlaceholderText('¿En qué?'), 'coto')

    expect(isSelected(/Auto/)).toBe(true)
  })

  it('"Cada mes" saves a template and links this month to it', async () => {
    const original = useDataStore.getState()
    const addRecurring = vi.fn().mockResolvedValue({ id: 'r9' })
    const addExpense = vi.fn().mockResolvedValue({})
    useDataStore.setState({ addRecurring, addExpense })
    try {
      const user = userEvent.setup()
      renderModal()

      await user.type(screen.getByLabelText('Monto en pesos'), '8500,5')
      await user.type(screen.getByPlaceholderText('¿En qué?'), 'Netflix')
      await user.click(screen.getByRole('button', { name: 'Más' }))
      await user.click(screen.getByRole('button', { name: 'Cada mes' }))
      await user.click(screen.getByRole('button', { name: 'Guardar' }))

      const today = new Date()
      const period = `${today.getFullYear()}-${String(today.getMonth() + 1).padStart(2, '0')}`
      expect(addRecurring).toHaveBeenCalledWith('u1', expect.objectContaining({
        description: 'Netflix',
        amount_cents: 850050,
        transaction_type: 'expense',
        category_id: 'salida', // preselected last-used category
        day_of_month: today.getDate(),
        start_period: period,
      }))
      expect(addExpense).toHaveBeenCalledWith(expect.objectContaining({ recurring_id: 'r9', recurring_period: period, amount_cents: 850050 }))
    } finally {
      useDataStore.setState({ addRecurring: original.addRecurring, addExpense: original.addExpense })
    }
  })
})

describe('EntrySheet: amounts and installments', () => {
  const original = useDataStore.getState()
  const addInstallments = vi.fn().mockResolvedValue(undefined)

  beforeEach(() => {
    addInstallments.mockClear()
    useUserStore.setState({ user: { id: 'u1' } as User, exchangeRate: 1000, exchangeRateAvailable: true, billingDay: 10 })
    useDataStore.setState({ categories, expenses: [tx({})], addInstallments })
  })
  afterEach(() => useDataStore.setState({ addInstallments: original.addInstallments }))

  it('types the amount with the keypad', async () => {
    const user = userEvent.setup()
    renderModal()
    for (const key of ['1', '2', '3', '4', '5', 'Borrar', 'Coma', '5']) await user.click(screen.getByRole('button', { name: key }))
    expect(screen.getByLabelText('Monto en pesos')).toHaveValue('1.234,5')
  })

  it('bills the first installment after the purchase', async () => {
    const user = userEvent.setup()
    renderModal()
    await user.type(screen.getByLabelText('Monto en pesos'), '3000')
    await user.type(screen.getByPlaceholderText('¿En qué?'), 'Sillón')
    fireEvent.change(screen.getByLabelText('Fecha'), { target: { value: '2026-12-20' } })
    await user.click(screen.getByRole('button', { name: 'Más' }))
    await user.click(screen.getByRole('button', { name: 'En cuotas' }))
    await user.selectOptions(screen.getByLabelText('Cantidad de cuotas'), '3')
    expect(screen.getByText(/La primera, el 10 de enero/)).toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: 'Guardar' }))
    expect(addInstallments).toHaveBeenCalledWith(expect.objectContaining({ baseDate: '2027-01-01', installmentCount: 3, amountCents: 300000 }))
  })

  it('says what is missing instead of saving', async () => {
    useToastStore.setState({ toasts: [] })
    renderModal()
    await userEvent.click(screen.getByRole('button', { name: 'Guardar' }))
    expect(useToastStore.getState().toasts[0].message).toBe('Falta el monto')
  })
})

describe('EntrySheet: editing', () => {
  const original = useDataStore.getState()
  const updateExpense = vi.fn().mockResolvedValue({})
  const edit = (expense: Expense) => render(<EntrySheet editing={expense} onClose={vi.fn()} />)
  const save = () => userEvent.click(screen.getByRole('button', { name: 'Guardar' }))

  beforeEach(() => {
    updateExpense.mockClear()
    useUserStore.setState({ user: { id: 'u1' } as User, exchangeRate: 1500, exchangeRateAvailable: true })
    useDataStore.setState({ categories, expenses: [], updateExpense })
  })
  afterEach(() => useDataStore.setState({ updateExpense: original.updateExpense }))

  it('shows the centavos and leaves the amount alone when only the category changes', async () => {
    edit(tx({ id: 'e1', amount_cents: 12345678, category_id: null }))
    expect(screen.getByLabelText('Monto en pesos')).toHaveValue('123.456,78')
    await userEvent.click(screen.getByRole('radio', { name: /Supermercado/ }))
    await save()
    const [id, updates] = updateExpense.mock.calls[0]
    expect([id, updates.category_id]).toEqual(['e1', 'super'])
    expect(updates).not.toHaveProperty('amount_cents')
  })

  it('keeps the rate of its day when the amount changes', async () => {
    edit(tx({ amount_cents: 100000, exchange_rate: 1000 }))
    await userEvent.type(screen.getByLabelText('Monto en pesos'), ',75')
    await save()
    expect(updateExpense.mock.calls[0][1]).toMatchObject({ amount_cents: 100075, exchange_rate: 1000, usd_amount_cents: 100 })
  })

  it('turns an imported transfer into an expense, letting go of its other side', async () => {
    edit(tx({ transaction_type: 'transfer', amount_cents: 500000, category_id: null, account_id: 'bank', transfer_group_id: 'g1' }))
    await userEvent.click(screen.getByRole('button', { name: 'Gasto' }))
    await userEvent.click(screen.getByRole('radio', { name: /Salida/ }))
    await save()
    expect(updateExpense.mock.calls[0][1]).toMatchObject({ transaction_type: 'expense', category_id: 'salida', transfer_group_id: null })
  })

  it('ties money that came back to its expense, and lets go of it', async () => {
    const dinner = tx({ id: 'dinner', description: 'Cena', amount_cents: 400000 })
    const income = tx({ id: 'in', transaction_type: 'income', amount_cents: -200000, category_id: null, account_id: 'bank' })
    useDataStore.setState({ expenses: [dinner, income] })
    const { unmount } = edit(income)
    await userEvent.click(screen.getByRole('button', { name: 'Más' }))
    await userEvent.selectOptions(screen.getByLabelText(/Te devolvieron plata/), 'dinner')
    await save()
    expect(updateExpense.mock.calls[0][1]).toMatchObject({ transaction_type: 'income', refund_of: 'dinner' })
    unmount()

    edit({ ...income, refund_of: 'dinner' })
    expect(screen.getByLabelText(/Te devolvieron plata/)).toHaveValue('dinner')
    await userEvent.click(screen.getByRole('button', { name: 'Transferencia' }))
    await save()
    expect(updateExpense.mock.calls[1][1]).toMatchObject({ transaction_type: 'transfer', refund_of: null })
  })

  it('never offers to turn money that came in into an expense', () => {
    edit(tx({ transaction_type: 'transfer', amount_cents: -500000, category_id: null, account_id: 'bank' }))
    expect(screen.getByRole('button', { name: 'Ingreso' })).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Gasto' })).not.toBeInTheDocument()
  })
})
