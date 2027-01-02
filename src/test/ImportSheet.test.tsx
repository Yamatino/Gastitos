import { render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { ImportSheet } from '../components/ImportSheet'
import { fetchImportData, fetchRatesSince, saveImport } from '../lib/api'
import { useDataStore } from '../stores/dataStore'
import { useUserStore } from '../stores/userStore'
import type { Category, Expense } from '../services/supabase'

// Without this the test needs the project's .env, which GitHub doesn't have
vi.mock('../services/supabase', () => ({ supabase: {} }))
vi.mock('../lib/api', async (original) => ({
  ...(await original<typeof import('../lib/api')>()),
  fetchImportData: vi.fn(),
  fetchRatesSince: vi.fn(),
  saveImport: vi.fn(),
  undoImport: vi.fn(),
}))

const FILE = [
  'INITIAL_BALANCE;CREDITS;DEBITS;FINAL_BALANCE',
  '1.000,00;0,00;-60,00;940,00',
  '',
  'RELEASE_DATE;TRANSACTION_TYPE;REFERENCE_ID;TRANSACTION_NET_AMOUNT;PARTIAL_BALANCE',
  '01-12-2026;Pago Cafe Luna;1;-10,00;990,00',
  '02-12-2026;Pago Cafe Luna;2;-20,00;970,00',
  '03-12-2026;Pago Libreria;3;-30,00;940,00',
].join('\n')

const upload = async (content: string) => {
  // Waits for the past imports, without which a file can't be checked for duplicates
  await vi.waitFor(() => expect(screen.getByRole('button', { name: /Elegir archivo/ })).toBeEnabled())
  await userEvent.upload(screen.getByLabelText('Archivo de movimientos'), new File([content], 'dic.csv', { type: 'text/csv' }))
}

describe('ImportSheet', () => {
  beforeEach(() => {
    vi.mocked(fetchImportData).mockResolvedValue({ accounts: [], imports: [], rules: [] })
    vi.mocked(fetchRatesSince).mockResolvedValue(() => 1000)
    vi.mocked(saveImport).mockReset().mockResolvedValue({ import_id: 'i1', inserted: 2, matched: 1 })
    useUserStore.setState({ user: { id: 'u1', user_metadata: {} } as never })
    useDataStore.setState({
      categories: [{ id: 'c1', name: 'Salidas', icon: '🍻' }] as Category[],
      expenses: [
        { id: 'e1', description: 'Cuaderno', amount_cents: 3000, date: '2026-12-03', transaction_type: 'expense', is_installment: false } as Expense,
      ],
      fetchExpenses: vi.fn(),
    })
  })

  it('asks once per merchant, keeps hand-entered ones, and remembers the choice', async () => {
    render(<ImportSheet onClose={vi.fn()} />)
    await upload(FILE)

    expect(await screen.findByText('Falta 1 categoría')).toBeInTheDocument()
    expect(screen.getByText(/Cargaste “Cuaderno”/)).toBeInTheDocument()
    await userEvent.selectOptions(screen.getByLabelText('Qué es Cafe Luna'), 'expense:c1')
    expect(screen.getByText('Categorías completas')).toBeInTheDocument()
    await userEvent.click(screen.getByRole('button', { name: 'Importar 3 movimientos' }))

    expect(await screen.findByText(/Mercado Pago está al día hasta el 3 de diciembre/)).toBeInTheDocument()
    const payload = vi.mocked(saveImport).mock.calls[0][0]
    expect(payload.rows.map((r) => r.category_id)).toEqual(['c1', 'c1'])
    expect(payload.matches).toEqual([{ expense_id: 'e1', statement_text: 'Pago Libreria', external_key: '3:-3000' }])
    expect(payload.rules).toHaveLength(1)
  })

  it('treats a choice for one of several movements as an exception', async () => {
    render(<ImportSheet onClose={vi.fn()} />)
    await upload(FILE)
    await userEvent.click(await screen.findByRole('button', { name: 'Elegir uno por uno' }))
    await userEvent.selectOptions(within(screen.getByRole('dialog')).getByLabelText(/Cafe Luna, 1 dic/), 'skip:')
    await userEvent.click(screen.getByRole('button', { name: 'Importar 2 movimientos' }))
    await screen.findByText(/está al día/)
    const payload = vi.mocked(saveImport).mock.calls[0][0]
    expect([payload.rows.length, payload.rules.length]).toEqual([1, 0])
  })

  it('saves nothing without the exchange rates', async () => {
    vi.mocked(fetchRatesSince).mockRejectedValue(new Error('down'))
    render(<ImportSheet onClose={vi.fn()} />)
    await upload(FILE)
    await userEvent.click(await screen.findByRole('button', { name: /Importar 3/ }))
    await vi.waitFor(() => expect(screen.getByRole('button', { name: /Importar 3/ })).toBeEnabled())
    expect(saveImport).not.toHaveBeenCalled()
  })

  it('asks about a payment that could be a fixed bill, and confirms it', async () => {
    vi.useFakeTimers({ toFake: ['Date'], now: new Date(2026, 11, 31) })
    try {
      useDataStore.setState({
        expenses: [],
        recurring: [{
          id: 'r1', user_id: 'u1', description: 'Club', amount_cents: 3000, currency: 'ARS', transaction_type: 'expense', category_id: 'c1', payment_method: 'debit',
          is_salary: false, day_of_month: 5, start_period: '2026-12', skipped_periods: [], active: true, created_at: '',
        }],
      })
      render(<ImportSheet onClose={vi.fn()} />)
      await upload(FILE)
      const choice = within(await screen.findByRole('group', { name: 'Libreria, 3 dic' }))
      expect(choice.getByRole('button', { name: 'Es otro' })).toHaveAttribute('aria-pressed', 'true')
      await userEvent.click(choice.getByRole('button', { name: 'Es el mismo' }))
      expect(screen.getByLabelText('Qué es Libreria')).toHaveValue('expense:c1')
      await userEvent.click(screen.getByRole('button', { name: 'Importar 3 movimientos' }))
      await screen.findByText(/está al día/)
      expect(vi.mocked(saveImport).mock.calls[0][0].bills).toEqual([{ external_key: '3:-3000', recurring_id: 'r1', period: '2026-12' }])
    } finally {
      vi.useRealTimers()
      useDataStore.setState({ recurring: [] })
    }
  })

  it('explains a file it cannot read', async () => {
    render(<ImportSheet onClose={vi.fn()} />)
    await upload('hola,chau\n1,2')
    expect(await screen.findByRole('alert')).toHaveTextContent('No reconocemos este archivo')
  })

  it('asks about a similar amount, and adds it unless it is the same', async () => {
    const order = ['04-12-2026;Pago Hamburgueseria;4;-62,00;878,00']
    const file = [...FILE.split('\n'), ...order].join('\n').replace('-60,00;940,00', '-122,00;878,00')
    useDataStore.setState({
      expenses: [{ id: 'e2', description: 'Burger', amount_cents: 6000, date: '2026-12-04', transaction_type: 'expense', is_installment: false } as Expense],
    })
    render(<ImportSheet onClose={vi.fn()} />)
    await upload(file)
    expect(await screen.findByText('¿Es el mismo gasto?')).toBeInTheDocument()
    const choice = within(screen.getByRole('group', { name: 'Hamburgueseria, 4 dic' }))
    expect(choice.getByRole('button', { name: 'Es otro' })).toHaveAttribute('aria-pressed', 'true')
    await userEvent.click(choice.getByRole('button', { name: 'Es el mismo' }))
    await userEvent.click(screen.getByRole('button', { name: 'Importar 4 movimientos' }))
    await screen.findByText(/está al día/)
    expect(vi.mocked(saveImport).mock.calls[0][0].matches).toMatchObject([{ expense_id: 'e2' }])
  })
})
