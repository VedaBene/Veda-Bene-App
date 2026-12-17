'use client'

import { useState, useTransition } from 'react'
import { Check } from 'lucide-react'
import { completeConsegna } from '@/app/(app)/service-orders/actions'
import { Button } from '@/components/ui/Button'
import { canCompleteConsegna, getConsegnaStatus } from '@/lib/service-order-consegna'
import type { OSStatus, Role } from '@/lib/types/database'
import { formatDateTime } from './display'

export function ConsegnaControl({ order, role, userId, enabled, romeDate }: {
  order: {
    id: string
    status: OSStatus
    cleaning_date?: string | null
    delivery_workflow?: string | null
    consegna_staff_id?: string | null
    consegna_done?: boolean
    consegna_completed_at?: string
    completed_at?: string | null
  }
  role: Role
  userId?: string
  enabled: boolean
  romeDate: string | null
}) {
  const [pending, startTransition] = useTransition()
  const [error, setError] = useState<string | null>(null)
  const status = getConsegnaStatus(order, enabled)
  if (role === 'cliente' || !status) return null

  if (canCompleteConsegna(role, userId, order, enabled, romeDate)) {
    return (
      <div>
        <Button
          type="button"
          size="sm"
          variant={status === 'only-pending' ? 'warning' : 'secondary'}
          className="min-h-11 whitespace-nowrap md:min-h-0"
          icon={<Check size={13} />}
          isLoading={pending}
          onClick={() => {
            setError(null)
            startTransition(async () => {
              try {
                const result = await completeConsegna(order.id)
                if (!result.success) setError(result.error)
              } catch {
                setError('Non è stato possibile registrare la consegna. Riprova.')
              }
            })
          }}
        >
          <span>Completa consegna</span>
        </Button>
        {error && <span role="alert" className="mt-1 block text-xs text-danger">{error}</span>}
      </div>
    )
  }

  if (status === 'done') {
    return (
      <span className="inline-flex flex-wrap items-center gap-1 text-xs font-medium text-success">
        <span>Consegna completata</span>
        {order.consegna_completed_at && <time dateTime={order.consegna_completed_at}>{formatDateTime(order.consegna_completed_at)}</time>}
      </span>
    )
  }

  return (
    <span className={status === 'only-pending'
      ? 'inline-block rounded-lg bg-warning-bg px-2 py-1 text-xs font-medium text-amber-900'
      : 'text-xs text-muted-foreground'}>
      {status === 'only-pending' ? 'Consegna da completare' : 'Consegna in attesa'}
    </span>
  )
}
