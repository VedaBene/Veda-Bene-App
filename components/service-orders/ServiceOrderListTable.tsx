'use client'

import Link from 'next/link'
import { ClipboardList, Flag, Play, Timer } from 'lucide-react'
import { Button } from '@/components/ui/Button'
import type { Role } from '@/lib/types/database'
import type { ServiceOrderListItem } from '@/lib/types/view-models'
import { canOperateCleaningTracking, getCleaningTrackingAction } from '@/lib/service-order-tracking'
import { getConsegnaStatus } from '@/lib/service-order-consegna'
import { ConsegnaControl } from './ConsegnaControl'
import { LiveTimer, formatWorkedTime } from './LiveTimer'
import { UrgencyBadge } from './UrgencyBadge'
import {
  PricingModeBadge,
  ServiceOrderStatusBadge,
  formatDate,
  formatDateTime,
  formatStaffName,
  formatStaffNames,
} from './display'

function EmptyList({ text }: { text: string }) {
  return (
    <div className="px-5 py-10 text-center">
      <div className="flex flex-col items-center gap-2">
        <div className="w-12 h-12 rounded-full bg-muted flex items-center justify-center">
          <ClipboardList size={20} className="text-muted-foreground/50" />
        </div>
        <p className="text-sm text-muted-foreground font-medium">{text}</p>
      </div>
    </div>
  )
}

function TrackingActions({
  order,
  canOperate,
  onStart,
  onFinish,
  compact = false,
}: {
  order: ServiceOrderListItem
  canOperate: boolean
  onStart?: (o: ServiceOrderListItem) => void
  onFinish?: (o: ServiceOrderListItem) => void
  compact?: boolean
}) {
  const action = canOperate ? getCleaningTrackingAction(order) : null

  if (action === 'start' && onStart) {
    return (
      <Button
        variant="accent"
        size="sm"
        icon={<Play size={compact ? 13 : 14} />}
        onClick={() => onStart(order)}
        className={compact ? '' : 'w-full'}
      >
        <span className="notranslate" translate="no">
          {compact ? 'Avvia' : 'Avvia Pulizia'}
        </span>
      </Button>
    )
  }
  if (action === 'finish' && onFinish) {
    return (
      <Button
        variant="danger"
        size="sm"
        icon={<Flag size={compact ? 13 : 14} />}
        onClick={() => onFinish(order)}
        className={compact ? '' : 'w-full'}
      >
        <span className="notranslate" translate="no">
          {compact ? 'Completa' : 'Completa Pulizia'}
        </span>
      </Button>
    )
  }
  return null
}

export function ServiceOrderListTable({
  orders,
  role,
  emptyText,
  userId,
  romeDate,
  onStart,
  onFinish,
  consegnaWorkflowEnabled = false,
}: {
  orders: ServiceOrderListItem[]
  role: Role
  emptyText: string
  userId?: string
  romeDate: string
  onStart?: (o: ServiceOrderListItem) => void
  onFinish?: (o: ServiceOrderListItem) => void
  consegnaWorkflowEnabled?: boolean
}) {
  const isCliente = role === 'cliente'

  if (orders.length === 0) {
    return <EmptyList text={emptyText} />
  }

  return (
    <>
      <div className="notranslate flex flex-col gap-3 px-3 py-3 md:hidden" translate="no">
        {orders.map((os) => {
          const canOperate = canOperateCleaningTracking(role, userId, os)
            && (consegnaWorkflowEnabled || os.delivery_workflow !== 'mixed')
          const trackingAction = canOperate ? getCleaningTrackingAction(os) : null
          const isSolo = os.delivery_workflow === 'solo_consegna'
          const showConsegna = !isCliente && getConsegnaStatus(os, consegnaWorkflowEnabled) !== null
          return (
            <div key={`${os.id}:${os.status}`} className="bg-card rounded-xl border border-border p-4 shadow-sm">
              <Link href={`/service-orders/${os.id}`} className="block active:scale-[0.98] transition-transform">
                <div className="flex items-center justify-between mb-3">
                  <span className="text-[11px] font-mono text-muted-foreground bg-muted/60 px-2 py-1 rounded-md shrink-0 font-medium">
                    #{os.order_number}
                  </span>
                  <ServiceOrderStatusBadge status={os.status} />
                </div>

                <div className="flex items-center gap-2 mb-3 flex-wrap">
                  <h3 className="font-bold text-primary/90 text-[15px] leading-tight line-clamp-1">
                    {os.property?.name ?? '—'}
                  </h3>
                  <UrgencyBadge isUrgent={os.is_urgent && os.status !== 'done'} />
                  {isSolo ? <span className="text-xs text-muted-foreground">Solo Consegna</span> : <PricingModeBadge mode={os.pricing_mode} />}
                </div>

                <div className="grid grid-cols-2 gap-y-3 gap-x-4 text-xs text-muted-foreground">
                  {os.cleaning_notes && (
                    <div className="col-span-2 rounded-lg bg-muted/50 px-3 py-2">
                      <span className="block text-[10px] font-bold uppercase tracking-wider mb-0.5 text-muted-foreground/60">
                        Note Pulizia
                      </span>
                      <span className="text-foreground/80 whitespace-pre-wrap break-words">{os.cleaning_notes}</span>
                    </div>
                  )}
                  <div>
                    <span className="block text-[10px] font-bold uppercase tracking-wider mb-0.5 text-muted-foreground/60">
                      {isSolo ? 'Data Consegna' : 'Pulizia'}
                    </span>
                    <span className="font-semibold text-foreground/80">{formatDate(os.cleaning_date)}</span>
                  </div>

                  {!isCliente && (
                    <div>
                      <span className="block text-[10px] font-bold uppercase tracking-wider mb-0.5 text-muted-foreground/60">
                        Squadra
                      </span>
                      <div className="flex flex-col gap-0.5">
                        <span className="truncate" title={formatStaffNames(os.cleaning_staff)}>
                          <span className="opacity-60 font-medium">L:</span> {formatStaffNames(os.cleaning_staff)}
                        </span>
                        <span className="truncate" title={formatStaffName(os.consegna_staff?.full_name)}>
                          <span className="opacity-60 font-medium">C:</span> {formatStaffName(os.consegna_staff?.full_name)}
                        </span>
                      </div>
                    </div>
                  )}

                  <div className="col-span-1">
                    <span className="block text-[10px] font-bold uppercase tracking-wider mb-0.5 text-muted-foreground/60">
                      Check-out
                    </span>
                    <span className="font-medium">{formatDateTime(os.checkout_at)}</span>
                  </div>
                  <div className="col-span-1">
                    <span className="block text-[10px] font-bold uppercase tracking-wider mb-0.5 text-muted-foreground/60">
                      Check-in
                    </span>
                    <span className="font-medium">{formatDateTime(os.checkin_at)}</span>
                  </div>

                  {!isCliente && os.status === 'in_progress' && os.started_at && !os.completed_at && (
                    <div className="col-span-2">
                      <span className="block text-[10px] font-bold uppercase tracking-wider mb-0.5 text-muted-foreground/60">
                        Tempo in corso
                      </span>
                      <div className="flex items-center gap-1.5">
                        <Timer size={13} className="text-info" />
                        <LiveTimer key={`live-timer-mobile-${os.id}-${os.status}-${os.started_at}`} startedAt={os.started_at} />
                      </div>
                    </div>
                  )}

                  {(os.completed_at && (os.status === 'done' || !isCliente)
                    || (os.status === 'done' && !isCliente && os.worked_minutes != null)) && (
                    <div className="col-span-2">
                      {os.completed_at && (
                        <>
                          <span className="block text-[10px] font-bold uppercase tracking-wider mb-0.5 text-muted-foreground/60">
                            Pulizia conclusa
                          </span>
                          <span className="font-semibold text-foreground/80">{formatDateTime(os.completed_at)}</span>
                        </>
                      )}
                      {!isCliente && os.worked_minutes != null && (
                        <>
                          <span className="block text-[10px] font-bold uppercase tracking-wider mt-2 mb-0.5 text-muted-foreground/60">
                            Tempo pulizia
                          </span>
                          <span className="font-semibold text-foreground/80">
                            {formatWorkedTime(os.worked_minutes)}
                          </span>
                        </>
                      )}
                    </div>
                  )}
                </div>
              </Link>

              {(showConsegna || (trackingAction && (onStart || onFinish))) && (
                <div className="mt-3 space-y-2 border-t border-border/50 pt-3">
                  {showConsegna && (
                    <ConsegnaControl
                      key={`consegna-mobile-${os.id}`}
                      order={os}
                      role={role}
                      userId={userId}
                      enabled={consegnaWorkflowEnabled}
                      romeDate={romeDate}
                    />
                  )}
                  <TrackingActions key={`tracking-actions-mobile-${os.id}-${os.status}-${trackingAction ?? 'none'}`} order={os} canOperate={canOperate} onStart={onStart} onFinish={onFinish} />
                </div>
              )}
            </div>
          )
        })}
      </div>

      <div className="notranslate hidden md:block overflow-x-auto" translate="no">
        <table className="w-full text-sm">
          <thead>
            <tr className="border-b border-border/50 bg-muted/30">
              <th className="text-left px-3 py-3 text-[11px] font-semibold uppercase tracking-wider text-muted-foreground">O.L. #</th>
              <th className="text-left px-3 py-3 text-[11px] font-semibold uppercase tracking-wider text-muted-foreground">Immobile</th>
              <th className="text-left px-3 py-3 text-[11px] font-semibold uppercase tracking-wider text-muted-foreground">Note Pulizia</th>
              <th className="text-center px-3 py-3 text-[11px] font-semibold uppercase tracking-wider text-muted-foreground">Data</th>
              <th className="text-center px-3 py-3 text-[11px] font-semibold uppercase tracking-wider text-muted-foreground">Check-out</th>
              <th className="text-center px-3 py-3 text-[11px] font-semibold uppercase tracking-wider text-muted-foreground">Check-in</th>
              {!isCliente && (
                <>
                  <th className="text-center px-3 py-3 text-[11px] font-semibold uppercase tracking-wider text-muted-foreground">Pulizia</th>
                  <th className="text-center px-3 py-3 text-[11px] font-semibold uppercase tracking-wider text-muted-foreground">Consegna</th>
                </>
              )}
              <th className="text-center px-3 py-3 text-[11px] font-semibold uppercase tracking-wider text-muted-foreground">Stato</th>
              <th className="px-3 py-3" />
            </tr>
          </thead>
          <tbody className="divide-y divide-border/30">
            {orders.map((os) => {
              const canOperate = canOperateCleaningTracking(role, userId, os)
                && (consegnaWorkflowEnabled || os.delivery_workflow !== 'mixed')
              const trackingAction = canOperate ? getCleaningTrackingAction(os) : null
              return (
                <tr key={`${os.id}:${os.status}`} className="transition-colors hover:bg-muted/30">
                  <td className="px-3 py-3 text-foreground/50 text-xs font-mono">#{os.order_number}</td>
                  <td className="px-3 py-3">
                    <div className="flex items-center gap-2 flex-wrap">
                      <span className="font-medium text-foreground">{os.property?.name ?? '—'}</span>
                      <UrgencyBadge isUrgent={os.is_urgent && os.status !== 'done'} />
                      {os.delivery_workflow === 'solo_consegna'
                        ? <span className="text-xs text-muted-foreground">Solo Consegna</span>
                        : <PricingModeBadge mode={os.pricing_mode} />}
                    </div>
                  </td>
                  <td className="px-3 py-3 text-xs text-foreground/70 max-w-[180px] whitespace-pre-wrap break-words"><span>{os.cleaning_notes || '—'}</span></td>
                  <td className="px-3 py-3 text-center text-foreground/70"><span>{formatDate(os.cleaning_date)}</span></td>
                  <td className="px-3 py-3 text-center text-foreground/70"><span>{formatDateTime(os.checkout_at)}</span></td>
                  <td className="px-3 py-3 text-center text-foreground/70"><span>{formatDateTime(os.checkin_at)}</span></td>
                  {!isCliente && (
                    <>
                      <td className="px-3 py-3 text-center text-foreground/70"><span>{formatStaffNames(os.cleaning_staff)}</span></td>
                      <td className="px-3 py-3 text-center text-foreground/70"><span>{formatStaffName(os.consegna_staff?.full_name)}</span></td>
                    </>
                  )}
                  <td className="px-3 py-3">
                    <div className="flex items-center justify-center gap-2">
                      <ServiceOrderStatusBadge status={os.status} />
                      {!isCliente && os.status === 'in_progress' && os.started_at && !os.completed_at && (
                        <div className="flex items-center gap-1">
                          <Timer size={13} className="text-info" />
                          <LiveTimer key={`live-timer-desktop-${os.id}-${os.status}-${os.started_at}`} startedAt={os.started_at} />
                        </div>
                      )}
                      {(os.completed_at && (os.status === 'done' || !isCliente)
                        || (os.status === 'done' && !isCliente && os.worked_minutes != null)) && (
                        <span className="text-[11px] leading-4 text-muted-foreground text-left whitespace-nowrap">
                          {os.completed_at && (
                            <span className="block"><span className="font-medium">Pulizia conclusa:</span> {formatDateTime(os.completed_at)}</span>
                          )}
                          {!isCliente && os.worked_minutes != null && (
                            <span className="block"><span className="font-medium">Tempo:</span> {formatWorkedTime(os.worked_minutes)}</span>
                          )}
                        </span>
                      )}
                    </div>
                  </td>
                  <td className="px-3 py-3 text-right">
                    <div className="flex items-center justify-end gap-2">
                      <ConsegnaControl
                        key={`consegna-desktop-${os.id}`}
                        order={os}
                        role={role}
                        userId={userId}
                        enabled={consegnaWorkflowEnabled}
                        romeDate={romeDate}
                      />
                      {canOperate && <TrackingActions key={`tracking-actions-desktop-${os.id}-${os.status}-${trackingAction ?? 'none'}`} order={os} canOperate={canOperate} onStart={onStart} onFinish={onFinish} compact />}
                      <Link href={`/service-orders/${os.id}`} className="text-xs font-medium text-accent hover:text-accent/80 transition-colors">
                        Vedi
                      </Link>
                    </div>
                  </td>
                </tr>
              )
            })}
          </tbody>
        </table>
      </div>
    </>
  )
}
