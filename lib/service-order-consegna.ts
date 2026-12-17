import type { OSStatus, Role } from '@/lib/types/database'

type Order = {
  status: OSStatus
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

export function canCompleteConsegna(role: Role, userId: string | undefined, order: Order, enabled: boolean) {
  return enabled && (role === 'limpeza' || role === 'consegna') && !!userId
    && order.consegna_staff_id === userId && order.status !== 'done' && !order.consegna_done
    && getConsegnaStatus(order, enabled) !== null
}
