import { useUIStore } from '../stores/uiStore'

/** First day of the month being looked at. */
export function useMonth(): Date {
  const { selectedMonth, selectedYear } = useUIStore()
  return new Date(selectedYear, selectedMonth, 1)
}
