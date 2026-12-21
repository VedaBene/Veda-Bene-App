import Link from 'next/link'
import { ServiceOrderList } from '@/components/service-orders/ServiceOrderList'
import { PageHeader } from '@/components/ui/PageHeader'
import { Button } from '@/components/ui/Button'
import { Plus } from 'lucide-react'
import { getCurrentViewer } from '@/lib/server/data-access/viewer'
import { getServiceOrderList, getServiceOrderFormOptions } from '@/lib/server/data-access/service-orders'
import { serviceOrderListSearchParamsSchema } from '@/lib/server/validation/contracts'
import { isCleaningPhotosEnabled, isConsegnaWorkflowEnabled } from '@/lib/server/features'
import {
  getOperationalServiceOrderVisibility,
  isOperationalStaffRole,
} from '@/lib/service-order-visibility'

const DONE_PAGE_SIZE = 20

export default async function ServiceOrdersPage(props: PageProps<never>) {
  const parsedFilters = serviceOrderListSearchParamsSchema.safeParse(await props.searchParams)
  const filters = parsedFilters.success
    ? parsedFilters.data
    : { donePage: 1, q: undefined, propertyId: undefined, cleaningStaffId: undefined, consegnaStaffId: undefined, collaboratorId: undefined, startDate: undefined, endDate: undefined, checkinDate: undefined }

  const { supabase, viewer } = await getCurrentViewer()
  const collaboratorId = viewer.role === 'admin' || viewer.role === 'secretaria'
    ? filters.collaboratorId
    : undefined
  const visibility = getOperationalServiceOrderVisibility()
  const operationalVisibility = isOperationalStaffRole(viewer.role)
    ? visibility
    : null
  const effectiveStartDate = filters.startDate
  const effectiveEndDate = operationalVisibility && filters.endDate && filters.endDate > operationalVisibility.maxVisibleDate
    ? operationalVisibility.maxVisibleDate
    : filters.endDate

  const [
    { active, done, doneForExport, doneTotalPages, doneTotalCount },
    { staff },
    consegnaWorkflowEnabled,
  ] = await Promise.all([
    getServiceOrderList(supabase, viewer, {
      donePage: filters.donePage,
      donePageSize: DONE_PAGE_SIZE,
      q: filters.q,
      propertyId: filters.propertyId,
      cleaningStaffId: operationalVisibility ? undefined : filters.cleaningStaffId,
      consegnaStaffId: operationalVisibility ? undefined : filters.consegnaStaffId,
      collaboratorId,
      startDate: effectiveStartDate,
      endDate: effectiveEndDate,
      checkinDate: filters.checkinDate,
    }, visibility),
    operationalVisibility
      ? Promise.resolve({ properties: [], staff: [] })
      : getServiceOrderFormOptions(supabase, viewer),
    isConsegnaWorkflowEnabled(supabase),
  ])

  return (
    <div className="animate-fade-in-up">
      <PageHeader
        title="Ordini di Lavoro"
        action={
          ['admin', 'secretaria'].includes(viewer.role) ? (
            <Link href="/service-orders/new">
              <Button variant="accent" icon={<Plus size={16} />}>Nuovo O.L.</Button>
            </Link>
          ) : undefined
        }
      />

      <ServiceOrderList
        active={active}
        done={done}
        doneForExport={doneForExport}
        role={viewer.role}
        userId={viewer.userId}
        donePage={filters.donePage}
        doneTotalPages={doneTotalPages}
        doneTotalCount={doneTotalCount}
        initialQ={filters.q ?? ''}
        initialCleaningStaffId={operationalVisibility ? '' : (filters.cleaningStaffId ?? '')}
        initialConsegnaStaffId={operationalVisibility ? '' : (filters.consegnaStaffId ?? '')}
        initialCollaboratorId={collaboratorId ?? ''}
        initialStartDate={effectiveStartDate ?? ''}
        initialEndDate={effectiveEndDate ?? ''}
        initialCheckinDate={filters.checkinDate ?? ''}
        staff={viewer.role === 'cliente' || operationalVisibility ? [] : staff}
        operationalVisibility={operationalVisibility}
        romeDate={visibility.today}
        cleaningPhotosEnabled={isCleaningPhotosEnabled()}
        consegnaWorkflowEnabled={consegnaWorkflowEnabled}
      />
    </div>
  )
}
