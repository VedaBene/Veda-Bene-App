'use client'

import { useEffect, useState, useTransition, type FormEvent, type ReactNode } from 'react'
import {
  createServiceOrder,
  finishCleaning,
  getLastCleaningForProperty,
  startCleaning,
  updateExtraServices,
  updateServiceOrder,
  reopenServiceOrder,
} from '@/app/(app)/service-orders/actions'
import { Button } from '@/components/ui/Button'
import type { PricingMode, Role } from '@/lib/types/database'
import { canOperateCleaningTracking } from '@/lib/service-order-tracking'
import type {
  ServiceOrderFormData,
  ServiceOrderPropertyOption,
  StaffOption,
} from '@/lib/types/view-models'
import { AlertCircle, CheckCircle } from 'lucide-react'
import { ServiceOrderExtrasSection } from './ServiceOrderPricingControls'
import {
  CleaningNotesSection,
  OccupancySection,
  PropertyStaffSection,
  VisitDetailsSection,
} from './ServiceOrderFormSections'
import { ServiceOrderStatusControls } from './ServiceOrderStatusControls'
import {
  FinishCleaningModal,
  StartCleaningModal,
  TimeSummaryPanel,
  TimeTrackingPanel,
} from './ServiceOrderTimeControls'
import { isUrgentCleaningWindow } from './display'
import { CleaningPhotoUploader } from './CleaningPhotoUploader'
import { useCleaningPhotoWorkflow } from './useCleaningPhotoWorkflow'
import { useServiceOrderDateRefresh } from './useServiceOrderDateRefresh'
import { ConsegnaControl } from './ConsegnaControl'
import { toRomeIsoString, toRomeLocalInputValue } from '@/lib/timezone'

export function ServiceOrderForm({
  order,
  properties,
  staff,
  role,
  userId,
  deleteAction,
  readOnly = false,
  romeDate = null,
  cleaningPhotosEnabled = false,
  photoGallery,
  consegnaWorkflowEnabled = false,
}: {
  order?: ServiceOrderFormData
  properties: ServiceOrderPropertyOption[]
  staff: StaffOption[]
  role: Role
  userId?: string
  deleteAction?: () => Promise<{ success: false; error: string } | void>
  readOnly?: boolean
  romeDate?: string | null
  cleaningPhotosEnabled?: boolean
  photoGallery?: ReactNode
  consegnaWorkflowEnabled?: boolean
}) {
  useServiceOrderDateRefresh(role === 'cliente' && order?.status === 'open' ? romeDate : null, true)
  const [isPending, startTransition] = useTransition()
  const [isDeleting, setIsDeleting] = useState(false)
  const [isUpdatingStatus, setIsUpdatingStatus] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [success, setSuccess] = useState(false)

  const [showStartModal, setShowStartModal] = useState(false)
  const [showFinishModal, setShowFinishModal] = useState(false)
  const [finishNotes, setFinishNotes] = useState('')
  const [isTrackingAction, setIsTrackingAction] = useState(false)
  const [isSavingExtras, setIsSavingExtras] = useState(false)
  const beforePhotos = useCleaningPhotoWorkflow(order?.id ?? '', 'before', cleaningPhotosEnabled)
  const afterPhotos = useCleaningPhotoWorkflow(order?.id ?? '', 'after', cleaningPhotosEnabled)

  const [open, setOpen] = useState({ imovel: true, visita: true, ocupacao: false, obsLimpeza: false, extras: false })
  const toggle = (s: keyof typeof open) => setOpen(prev => ({ ...prev, [s]: !prev[s] }))

  const isCliente = role === 'cliente'
  const isAdminOrSec = ['admin', 'secretaria'].includes(role)
  const savedSoloConsegna = order?.delivery_workflow === 'solo_consegna'
  const [soloConsegna, setSoloConsegna] = useState(savedSoloConsegna)
  const canEdit = isAdminOrSec && !readOnly && (consegnaWorkflowEnabled || !savedSoloConsegna)
  const canChooseSoloConsegna = canEdit && consegnaWorkflowEnabled
    && order?.status !== 'done' && !order?.started_at && !order?.completed_at
    && !order?.consegna_done && (order?.cleaning_cycle ?? 1) === 1
  const canEditExtras = isAdminOrSec && order?.status === 'done' && !savedSoloConsegna
  const canOperateTracking = !!order && !savedSoloConsegna
    && (consegnaWorkflowEnabled || order.delivery_workflow !== 'mixed')
    && canOperateCleaningTracking(role, userId, order)

  const [propertyId, setPropertyId] = useState(order?.property_id ?? '')
  const [cleaningStaffIds, setCleaningStaffIds] = useState<string[]>(order?.cleaning_staff_ids ?? [])
  const [consegnaStaffId, setConsegnaStaffId] = useState(order?.consegna_staff_id ?? '')
  const selectedProperty = properties.find(p => p.id === propertyId)

  const [lastCleaning, setLastCleaning] = useState<{
    orderNumber: number
    date: string
    staffName: string
  } | null>(null)

  const [prevPropertyId, setPrevPropertyId] = useState(propertyId)
  if (propertyId !== prevPropertyId) {
    setPrevPropertyId(propertyId)
    setLastCleaning(null)
  }

  useEffect(() => {
    // Evita chamar a Server Action se o usuário não for admin ou secretaria, poupando requisições e prevenindo erros de autorização no Sentry.
    if (!propertyId || !isAdminOrSec) return

    let active = true
    getLastCleaningForProperty(propertyId)
      .then(data => {
        if (active) setLastCleaning(data)
      })
      .catch(() => {
        if (active) setLastCleaning(null)
      })

    return () => {
      active = false
    }
  }, [propertyId, isAdminOrSec])

  const [cleaningDate, setCleaningDate] = useState(order?.cleaning_date ?? '')
  const [checkoutAt, setCheckoutAt] = useState(toRomeLocalInputValue(order?.checkout_at))
  const [checkinAt, setCheckinAt] = useState(toRomeLocalInputValue(order?.checkin_at))
  const urgencyWarning = checkoutAt && checkinAt
    ? isUrgentCleaningWindow(checkoutAt, checkinAt)
    : false

  const [realGuests, setRealGuests] = useState(order?.real_guests?.toString() ?? '')
  const [doubleBeds, setDoubleBeds] = useState(order?.double_beds?.toString() ?? '0')
  const [singleBeds, setSingleBeds] = useState(order?.single_beds?.toString() ?? '0')
  const [sofaBeds, setSofaBeds] = useState(order?.sofa_beds?.toString() ?? '0')
  const [armchairBeds, setArmchairBeds] = useState(order?.armchair_beds?.toString() ?? '0')
  const bathrooms = (selectedProperty ? (selectedProperty.bathrooms ?? 0) : (order?.bathrooms ?? 0)).toString()
  const [bidets, setBidets] = useState(order?.bidets?.toString() ?? '0')
  const [cribs, setCribs] = useState(order?.cribs?.toString() ?? '0')
  const [cleaningNotes, setCleaningNotes] = useState(order?.cleaning_notes ?? '')
  const [extraDesc, setExtraDesc] = useState(order?.extra_services_description ?? '')
  const [extraPrice, setExtraPrice] = useState(order?.extra_services_price?.toString() ?? '0')
  const [pricingMode, setPricingMode] = useState<PricingMode>(order?.pricing_mode ?? 'standard')

  async function handleSubmit(e: FormEvent) {
    e.preventDefault()
    setError(null)
    setSuccess(false)

    if (!propertyId) {
      setError('Immobile obbligatorio')
      return
    }
    if (soloConsegna && (!consegnaStaffId || !cleaningDate)) {
      setError('Solo Consegna richiede una data e un addetto alla consegna.')
      return
    }

    const fd = new FormData()
    fd.set('property_id', propertyId)
    if (consegnaWorkflowEnabled) fd.set('solo_consegna', String(soloConsegna))
    if (!isCliente) {
      if (!soloConsegna) cleaningStaffIds.forEach(id => fd.append('cleaning_staff_ids', id))
      fd.set('consegna_staff_id', consegnaStaffId)
    }
    fd.set('cleaning_date', cleaningDate)
    fd.set('checkout_at', toRomeIsoString(checkoutAt) ?? '')
    fd.set('checkin_at', toRomeIsoString(checkinAt) ?? '')
    fd.set('real_guests', realGuests)
    fd.set('double_beds', doubleBeds)
    fd.set('single_beds', singleBeds)
    fd.set('sofa_beds', sofaBeds)
    fd.set('armchair_beds', armchairBeds)
    fd.set('bathrooms', bathrooms)
    fd.set('bidets', bidets)
    fd.set('cribs', cribs)
    fd.set('cleaning_notes', cleaningNotes)
    fd.set('extra_services_description', extraDesc)
    if (!soloConsegna) {
      fd.set('extra_services_price', extraPrice)
      fd.set('pricing_mode', pricingMode)
    }

    startTransition(async () => {
      const result = order ? await updateServiceOrder(order.id, fd) : await createServiceOrder(fd)
      if (result && !result.success) setError(result.error)
      else if (result?.success) setSuccess(true)
    })
  }

  async function handleReopen() {
    if (!order) return
    setIsUpdatingStatus(true)
    setError(null)
    const result = await reopenServiceOrder(order.id)
    if (result && !result.success) setError(result.error)
    setIsUpdatingStatus(false)
  }

  async function handleDelete() {
    if (!deleteAction) return
    if (!window.confirm('Sei sicuro di voler eliminare questo O.L.? Questa azione non può essere annullata.')) return
    setIsDeleting(true)
    const result = await deleteAction()
    if (result && !result.success) {
      setError(result.error)
      setIsDeleting(false)
    }
  }

  async function handleStartCleaning() {
    if (!order) return
    setIsTrackingAction(true)
    setError(null)
    try {
      const photoIds = await beforePhotos.uploadAll()
      const result = await startCleaning(order.id, photoIds)
      if (result && !result.success) {
        setError(result.error)
        return
      }
      beforePhotos.reset()
      setShowStartModal(false)
    } catch (actionError) {
      setError(actionError instanceof Error ? actionError.message : 'Errore durante l’avvio della pulizia.')
    } finally {
      setIsTrackingAction(false)
    }
  }

  async function handleFinishCleaning() {
    if (!order) return
    setIsTrackingAction(true)
    setError(null)
    try {
      const photoIds = await afterPhotos.uploadAll()
      const result = await finishCleaning(order.id, finishNotes, photoIds)
      if (result && !result.success) {
        setError(result.error)
        return
      }
      afterPhotos.reset()
      setShowFinishModal(false)
      setFinishNotes('')
    } catch (actionError) {
      setError(actionError instanceof Error ? actionError.message : 'Errore durante il completamento della pulizia.')
    } finally {
      setIsTrackingAction(false)
    }
  }

  async function handleSaveExtras() {
    if (!order) return
    setIsSavingExtras(true)
    setError(null)
    setSuccess(false)
    const result = await updateExtraServices(order.id, extraDesc, parseFloat(extraPrice) || 0, pricingMode)
    if (result && !result.success) setError(result.error)
    else setSuccess(true)
    setIsSavingExtras(false)
  }

  return (
    <form onSubmit={handleSubmit} noValidate className="space-y-4 max-w-3xl">
      {order && (
        <ServiceOrderStatusControls
          status={order.status}
          isUrgent={order.is_urgent}
          canEdit={canEdit && !savedSoloConsegna && (consegnaWorkflowEnabled || order.delivery_workflow !== 'mixed')}
          isUpdating={isUpdatingStatus}
          onReopen={handleReopen}
        />
      )}

      {order && (
        <ConsegnaControl
          key={`consegna-detail-${order.id}`}
          order={order}
          role={role}
          userId={userId}
          enabled={consegnaWorkflowEnabled}
          romeDate={romeDate}
        />
      )}

      {order && canOperateTracking && (
        <TimeTrackingPanel
          status={order.status}
          startedAt={order.started_at}
          completedAt={order.completed_at}
          workedMinutes={order.worked_minutes}
          completionNotes={order.completion_notes}
          onOpenStart={() => setShowStartModal(true)}
          onOpenFinish={() => setShowFinishModal(true)}
        />
      )}

      {order && canEdit && order.status === 'done' && (order.worked_minutes != null || order.completion_notes) && (
        <TimeSummaryPanel workedMinutes={order.worked_minutes} completionNotes={order.completion_notes} />
      )}

      {photoGallery}

      {showStartModal && order && (
        <StartCleaningModal
          propertyName={selectedProperty?.name}
          isLoading={isTrackingAction || beforePhotos.isUploading}
          confirmDisabled={!beforePhotos.canUpload}
          onCancel={async () => { await beforePhotos.discardAll(); setShowStartModal(false) }}
          onConfirm={handleStartCleaning}
          cleaningNotes={cleaningNotes}
          photoUploader={cleaningPhotosEnabled ? (
            <CleaningPhotoUploader
              phase="before"
              items={beforePhotos.items}
              error={beforePhotos.selectionError}
              disabled={isTrackingAction || beforePhotos.isUploading}
              onFiles={beforePhotos.addFiles}
              onRemove={beforePhotos.removeItem}
            />
          ) : undefined}
        />
      )}

      {showFinishModal && order && (
        <FinishCleaningModal
          propertyName={selectedProperty?.name}
          notes={finishNotes}
          isLoading={isTrackingAction || afterPhotos.isUploading}
          confirmDisabled={!afterPhotos.canUpload}
          onNotesChange={setFinishNotes}
          onCancel={async () => { await afterPhotos.discardAll(); setShowFinishModal(false); setFinishNotes('') }}
          onConfirm={handleFinishCleaning}
          photoUploader={cleaningPhotosEnabled ? (
            <CleaningPhotoUploader
              phase="after"
              items={afterPhotos.items}
              error={afterPhotos.selectionError}
              disabled={isTrackingAction || afterPhotos.isUploading}
              onFiles={afterPhotos.addFiles}
              onRemove={afterPhotos.removeItem}
            />
          ) : undefined}
        />
      )}

      <PropertyStaffSection
        isOpen={open.imovel}
        onToggle={() => toggle('imovel')}
        propertyId={propertyId}
        onPropertyIdChange={setPropertyId}
        cleaningStaffIds={cleaningStaffIds}
        onCleaningStaffIdsChange={setCleaningStaffIds}
        consegnaStaffId={consegnaStaffId}
        onConsegnaStaffIdChange={setConsegnaStaffId}
        properties={properties}
        staff={staff}
        selectedProperty={selectedProperty}
        canEdit={canEdit}
        isCliente={isCliente}
        lastCleaning={lastCleaning}
        soloConsegna={soloConsegna}
        onSoloConsegnaChange={canChooseSoloConsegna ? setSoloConsegna : undefined}
      />

      <VisitDetailsSection
        isOpen={open.visita}
        onToggle={() => toggle('visita')}
        cleaningDate={cleaningDate}
        onCleaningDateChange={setCleaningDate}
        checkoutAt={checkoutAt}
        onCheckoutAtChange={setCheckoutAt}
        checkinAt={checkinAt}
        onCheckinAtChange={setCheckinAt}
        canEdit={canEdit}
        urgencyWarning={urgencyWarning}
        soloConsegna={soloConsegna}
      />

      <OccupancySection
        isOpen={open.ocupacao}
        onToggle={() => toggle('ocupacao')}
        canEdit={canEdit}
        selectedProperty={selectedProperty}
        values={{ realGuests, doubleBeds, singleBeds, sofaBeds, armchairBeds, bathrooms, bidets, cribs }}
        setters={{ realGuests: setRealGuests, doubleBeds: setDoubleBeds, singleBeds: setSingleBeds, sofaBeds: setSofaBeds, armchairBeds: setArmchairBeds, bathrooms: () => {}, bidets: setBidets, cribs: setCribs }}
      />

      {(canEdit || order?.cleaning_notes) && (
        <CleaningNotesSection
          isOpen={open.obsLimpeza}
          onToggle={() => toggle('obsLimpeza')}
          value={cleaningNotes}
          onChange={setCleaningNotes}
          canEdit={canEdit}
        />
      )}

      {isAdminOrSec && (
        <ServiceOrderExtrasSection
          isOpen={open.extras}
          onToggle={() => toggle('extras')}
          descriptionOnly={soloConsegna}
          pricingMode={pricingMode}
          onPricingModeChange={setPricingMode}
          extraDescription={extraDesc}
          onExtraDescriptionChange={setExtraDesc}
          extraPrice={extraPrice}
          onExtraPriceChange={setExtraPrice}
          disabled={!canEdit && !canEditExtras}
          basePrice={role === 'admin' ? selectedProperty?.base_price ?? null : null}
          canViewPricing={role === 'admin'}
          canSaveExtras={canEditExtras}
          isSavingExtras={isSavingExtras}
          onSaveExtras={handleSaveExtras}
        />
      )}

      {error && (
        <div className="flex items-center gap-2 text-sm text-danger bg-danger-bg px-4 py-3 rounded-xl">
          <AlertCircle size={16} className="shrink-0" />
          {error}
        </div>
      )}

      {success && (
        <div className="flex items-center gap-2 text-sm text-success bg-success-bg px-4 py-3 rounded-xl">
          <CheckCircle size={16} className="shrink-0" />
          O.L. salvato con successo.
        </div>
      )}

      {canEdit && (
        <div className="flex items-center justify-between pt-2">
          <Button type="submit" isLoading={isPending} variant="accent">
            {isPending ? 'Salvataggio…' : order ? 'Salva Modifiche' : 'Crea O.L.'}
          </Button>

          {deleteAction && (
            <Button type="button" onClick={handleDelete} isLoading={isDeleting} variant="danger" size="sm">
              {isDeleting ? 'Eliminazione…' : 'Elimina O.L.'}
            </Button>
          )}
        </div>
      )}
    </form>
  )
}
