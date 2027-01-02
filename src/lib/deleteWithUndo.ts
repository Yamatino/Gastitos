import type { Expense } from '../services/supabase'
import { useDataStore } from '../stores/dataStore'
import { useToastStore } from '../stores/toastStore'

const UNDO_MS = 6000

/** Deletes right away and offers to put the rows back. Errors are shown by the store. */
export async function deleteWithUndo(rows: Expense[], message: string): Promise<void> {
  const { removeExpenses, restoreExpenses } = useDataStore.getState()
  try {
    await removeExpenses(rows)
  } catch {
    return
  }
  useToastStore.getState().addToast(message, 'success', {
    duration: UNDO_MS,
    action: { label: 'Deshacer', onClick: () => void restoreExpenses(rows).catch(() => {}) },
  })
}
