import { render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { ImportModal } from '../components/ImportModal'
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

describe('ImportModal', () => {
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
    render(<ImportModal isOpen onClose={vi.fn()} />)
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
    render(<ImportModal isOpen onClose={vi.fn()} />)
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
    render(<ImportModal isOpen onClose={vi.fn()} />)
    await upload(FILE)
    await userEvent.click(await screen.findByRole('button', { name: /Importar 3/ }))
    await vi.waitFor(() => expect(screen.getByRole('button', { name: /Importar 3/ })).toBeEnabled())
    expect(saveImport).not.toHaveBeenCalled()
  })

  it('explains a file it cannot read', async () => {
    render(<ImportModal isOpen onClose={vi.fn()} />)
    await upload('hola,chau\n1,2')
    expect(await screen.findByRole('alert')).toHaveTextContent('No reconocemos este archivo')
  })
})
