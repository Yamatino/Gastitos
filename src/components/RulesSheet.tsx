import { Trash2 } from 'lucide-react'
import { useState } from 'react'
import type { CategoryRule } from '../services/supabase'
import { useDataStore } from '../stores/dataStore'
import { useUserStore } from '../stores/userStore'
import { Button } from './ui/button'
import { Card } from './ui/card'
import { Sheet } from './ui/sheet'

const TYPE_LABELS: Record<CategoryRule['transaction_type'], string> = {
  expense: 'Gasto',
  income: 'Ingreso',
  savings: 'Ahorro',
  transfer: 'Transferencia propia',
}

/** What was remembered while importing. Deleting one means being asked again. */
export function RulesSheet({ onClose }: { onClose: () => void }) {
  const { importData, categories, removeRule } = useDataStore()
  const user = useUserStore((s) => s.user)
  const [busy, setBusy] = useState(false)
  const rules = [...(importData?.rules ?? [])].sort((a, b) => a.pattern.localeCompare(b.pattern, 'es'))

  const remove = async (rule: CategoryRule) => {
    if (!user) return
    setBusy(true)
    await removeRule(user.id, rule.pattern).catch(() => {}) // The store already showed the error
    setBusy(false)
  }

  return (
    <Sheet title="Reglas" onClose={onClose}>
      <p className="mb-4 text-muted-foreground">Lo que elegiste al importar, para no preguntarte de nuevo. Si borrás una, la próxima vez volvés a elegir.</p>
      {rules.length > 0 && (
        <Card>
          <ul>
            {rules.map((rule) => {
              const category = categories.find((c) => c.id === rule.category_id)
              return (
                <li key={rule.pattern} className="flex items-center gap-3 py-2">
                  <div className="flex-1 min-w-0">
                    <p className="font-medium break-words first-letter:uppercase">{rule.pattern}</p>
                    <p className="text-[13px] text-muted-foreground">
                      {category ? `${category.icon} ${category.name}` : TYPE_LABELS[rule.transaction_type]}
                    </p>
                  </div>
                  <Button variant="destructive" size="icon" aria-label={`Borrar la regla de ${rule.pattern}`} disabled={busy} onClick={() => remove(rule)}>
                    <Trash2 />
                  </Button>
                </li>
              )
            })}
          </ul>
        </Card>
      )}
    </Sheet>
  )
}
