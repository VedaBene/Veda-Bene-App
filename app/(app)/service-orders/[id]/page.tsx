import { notFound } from 'next/navigation'
import { ServiceOrderForm } from '@/components/service-orders/ServiceOrderForm'
import { PageHeader } from '@/components/ui/PageHeader'
import { deleteServiceOrder } from '../actions'
import { getCurrentViewer } from '@/lib/server/data-access/viewer'
import {
  getServiceOrderDetail,
  getServiceOrderFormOptions,
} from '@/lib/server/data-access/service-orders'
import { idParamSchema } from '@/lib/server/validation/contracts'
import { isCleaningPhotosEnabled, isConsegnaWorkflowEnabled } from '@/lib/server/features'
import { getCleaningPhotoGallery } from '@/lib/server/data-access/service-order-photos'
import { CleaningPhotoGallery } from '@/components/service-orders/CleaningPhotoGallery'
import { getRomeDateOnly } from '@/lib/utils/date-rome'

export default async function ServiceOrderDetailPage({
  params,
}: {
  params: Promise<{ id: string }>
}) {
  const parsedParams = idParamSchema.safeParse(await params)
  if (!parsedParams.success) notFound()

  const { id } = parsedParams.data
  const { supabase, viewer } = await getCurrentViewer()
  const clientRomeDate = viewer.role === 'cliente' ? getRomeDateOnly() : null
  const [order, { properties, staff }, consegnaWorkflowEnabled] = await Promise.all([
    getServiceOrderDetail(supabase, viewer, id),
    getServiceOrderFormOptions(supabase, viewer),
    isConsegnaWorkflowEnabled(supabase),
  ])

  if (!order) notFound()

  const canEdit = ['admin', 'secretaria'].includes(viewer.role)
  const cleaningPhotosEnabled = isCleaningPhotosEnabled()
  const showPhotoGallery = cleaningPhotosEnabled && order.delivery_workflow !== 'solo_consegna'
    && (order.status === 'done' || (viewer.role !== 'cliente' && !!order.completed_at))
  const photoCycles = showPhotoGallery
    ? await getCleaningPhotoGallery(supabase, viewer, id)
    : []

  return (
    <div className="animate-fade-in-up">
      <PageHeader title="Ordine di Lavoro" />
      <ServiceOrderForm
        order={order}
        properties={properties}
        staff={staff}
        role={viewer.role}
        userId={viewer.userId}
        deleteAction={['admin', 'secretaria'].includes(viewer.role) ? deleteServiceOrder.bind(null, id) : undefined}
        readOnly={!canEdit}
        clientRomeDate={order.status === 'open' ? clientRomeDate : null}
        cleaningPhotosEnabled={cleaningPhotosEnabled}
        consegnaWorkflowEnabled={consegnaWorkflowEnabled}
        photoGallery={showPhotoGallery ? (
          <CleaningPhotoGallery cycles={photoCycles} />
        ) : undefined}
      />
    </div>
  )
}
