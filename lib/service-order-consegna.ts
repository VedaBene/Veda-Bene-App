import type { OSStatus, Role } from '@/lib/types/database'
import { isOperationalStaffRole } from '@/lib/service-order-visibility'

type Order = {
  status: OSStatus
  cleaning_date?: string | null
  consegna_staff_id?: string | null
  completed_at?: string | null
  delivery_workflow?: string | null
  consegna_done?: boolean
}

export function getConsegnaStatus(order: Order, enabled: boolean) {
  if (order.consegna_done) return 'done'
  if (order.status === 'done') return null
  const required = order.delivery_workflow === 'mixed' || order.delivery_workflow === 'solo_consegna'
    || (!order.delivery_workflow && enabled && !!order.consegna_staff_id)

  if (!required) return null
  return order.completed_at ? 'only-pending' : 'pending'
}

export function canCompleteConsegna(
  role: Role,
  userId: string | undefined,
  order: Order,
  enabled: boolean,
  romeDate: string | null,
) {
  const status = getConsegnaStatus(order, enabled)
  if (
    !enabled || !userId || !order.consegna_staff_id || !romeDate
    || !order.cleaning_date || order.cleaning_date > romeDate
    || (status !== 'pending' && status !== 'only-pending')
  ) return false

  return role === 'admin' || role === 'secretaria'
    || (isOperationalStaffRole(role) && order.consegna_staff_id === userId)
}
