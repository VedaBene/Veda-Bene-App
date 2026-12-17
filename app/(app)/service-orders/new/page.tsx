import { redirect } from 'next/navigation'
import { ServiceOrderForm } from '@/components/service-orders/ServiceOrderForm'
import { PageHeader } from '@/components/ui/PageHeader'
import { getCurrentViewer } from '@/lib/server/data-access/viewer'
import { getServiceOrderFormOptions } from '@/lib/server/data-access/service-orders'
import { isConsegnaWorkflowEnabled } from '@/lib/server/features'

export default async function NewServiceOrderPage() {
  const { supabase, viewer } = await getCurrentViewer()

  if (!['admin', 'secretaria'].includes(viewer.role)) redirect('/service-orders')

  const [{ properties, staff }, consegnaWorkflowEnabled] = await Promise.all([
    getServiceOrderFormOptions(supabase, viewer),
    isConsegnaWorkflowEnabled(supabase),
  ])

  return (
    <div className="animate-fade-in-up">
      <PageHeader title="Nuovo Ordine di Lavoro" />
      <ServiceOrderForm
        properties={properties}
        staff={staff}
        role={viewer.role}
        consegnaWorkflowEnabled={consegnaWorkflowEnabled}
      />
    </div>
  )
}
