import { create } from 'zustand'
import type { Expense } from '../services/supabase'
import { EMPTY_FILTERS, type TransactionFilters } from '../lib/transactionFilters'

export type Screen = 'inicio' | 'movimientos' | 'analisis' | 'ajustes'

interface UIState {
  isLoading: boolean
  setIsLoading: (loading: boolean) => void

  screen: Screen
  setScreen: (screen: Screen) => void

  /** Open entry screen: 'new', or the transaction being edited */
  entry: 'new' | Expense | null
  setEntry: (entry: 'new' | Expense | null) => void

  isImportOpen: boolean
  setIsImportOpen: (open: boolean) => void

  // The month being looked at, shared by every screen
  selectedMonth: number
  selectedYear: number
  showMonth: (date: Date) => void

  // Movimientos
  searchQuery: string
  setSearchQuery: (query: string) => void
  filters: TransactionFilters
  setFilters: (filters: TransactionFilters) => void
  /** Opens Movimientos showing only what matches */
  showMovements: (filters?: Partial<TransactionFilters>) => void
}

export const useUIStore = create<UIState>()((set) => ({
  isLoading: false,
  setIsLoading: (isLoading) => set({ isLoading }),

  screen: 'inicio',
  setScreen: (screen) => set({ screen }),

  entry: null,
  setEntry: (entry) => set({ entry }),

  isImportOpen: false,
  setIsImportOpen: (isImportOpen) => set({ isImportOpen }),

  selectedMonth: new Date().getMonth(),
  selectedYear: new Date().getFullYear(),
  showMonth: (date) => set({ selectedMonth: date.getMonth(), selectedYear: date.getFullYear() }),

  searchQuery: '',
  setSearchQuery: (searchQuery) => set({ searchQuery }),
  filters: EMPTY_FILTERS,
  setFilters: (filters) => set({ filters }),
  showMovements: (filters) => set({ screen: 'movimientos', searchQuery: '', filters: { ...EMPTY_FILTERS, ...filters } }),
}))
