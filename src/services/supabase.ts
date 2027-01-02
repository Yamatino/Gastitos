import { createClient } from '@supabase/supabase-js'

const supabaseUrl = import.meta.env.VITE_SUPABASE_URL
const supabaseAnonKey = import.meta.env.VITE_SUPABASE_ANON_KEY

export const supabase = createClient(supabaseUrl, supabaseAnonKey)

export type Expense = {
  id: string
  user_id: string
  description: string
  amount_cents: number
  currency: string
  exchange_rate: number
  usd_amount_cents: number
  category_id: string | null
  payment_method: 'debit' | 'credit'
  is_installment: boolean
  installment_group_id: string | null
  installment_number: number | null
  total_installments: number | null
  installment_amount_cents: number | null
  date: string
  status: 'paid' | 'pending'
  created_at: string
  updated_at: string
  // A transfer between the user's own accounts counts in no total
  transaction_type: 'expense' | 'income' | 'savings' | 'transfer'
  is_salary: boolean
  // USD payment tracking
  original_currency?: 'ARS' | 'USD'
  original_amount_cents?: number
  // Set when the row is a confirmed month of a recurring transaction ('YYYY-MM')
  recurring_id?: string | null
  recurring_period?: string | null
  // Set on rows that came from, or were matched with, a bank statement
  account_id?: string | null
  import_id?: string | null
  /** Entered by hand and later found in a statement */
  matched?: boolean
  statement_text?: string | null
  external_key?: string | null
  transfer_group_id?: string | null
  /** On income: the expense this money pays back (see lib/refunds) */
  refund_of?: string | null
}

export type Account = {
  id: string
  name: string
  kind: 'bank' | 'wallet' | 'card' | 'cash'
  provider: string | null
}

export type ImportRecord = {
  id: string
  account_id: string
  file_name: string
  period_start: string
  period_end: string
  imported_count: number
  created_at: string
}

export type CategoryRule = {
  pattern: string
  transaction_type: Expense['transaction_type']
  category_id: string | null
}

export type Category = {
  id: string
  user_id: string
  name: string
  icon: string
  color: string
  is_default: boolean
  created_at: string
}
