import 'server-only'

import { createClient as createSupabaseClient } from '@supabase/supabase-js'
import { z } from 'zod'
import { getCurrentViewer } from '@/lib/server/data-access/viewer'
import {
  payableStatementFiltersSchema,
  dateOnlySchema,
  optionalSearchSchema,
  pageSizeSchema,
  receivableStatementFiltersSchema,
} from '@/lib/server/validation/contracts'
import { getRomeDateOnly, romeDateRangeToUtcInterval } from '@/lib/utils/date-rome'
import type { Role } from '@/lib/types/database'
import type {
  EmployeeFormData,
  EmployeeListItem,
  PropertyFormData,
  PropertyListItem,
  ServiceOrderPropertyOption,
} from '@/lib/types/view-models'
import type {
  PayableStatementFilters,
  PropertyListFilters,
  ReceivableStatementFilters,
} from '@/lib/server/validation/contracts'

const ALL_ROLES: Role[] = ['admin', 'secretaria', 'limpeza', 'consegna', 'cliente']
const MAX_ID_BATCH = 1000
const CLEANING_RECORDED = 'and(status.eq.done,delivery_workflow.is.null),and(status.eq.done,delivery_workflow.eq.legacy),delivery_workflow.in.(cleaning,mixed)'
// PostgreSQL's uuid type accepts historical values without RFC version bits.
// Database results are canonicalized with hyphens, so validate that stable
// representation without rejecting rows that already exist in the baseline.
const postgresUuidSchema = z.string().regex(
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i,
  'ID inválido',
)

function createPrivilegedClient() {
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL
  const secret = process.env.SUPABASE_SECRET_KEY ?? process.env.SUPABASE_SERVICE_ROLE_KEY
  if (!url || !secret) throw new Error('Configuração privilegiada indisponível')

  return createSupabaseClient(url, secret, {
    auth: {
      autoRefreshToken: false,
      detectSessionInUrl: false,
      persistSession: false,
    },
  })
}

async function authorizeBeforePrivilege(roles: Role[]) {
  const { supabase, viewer } = await getCurrentViewer()
  if (!roles.includes(viewer.role)) throw new Error('Sem permissão')

  return {
    scopedClient: supabase,
    privilegedClient: createPrivilegedClient(),
    viewer,
  }
}

export async function transitionAuthorizedServiceOrderActivity(
  orderId: string,
  activity: 'consegna' | 'finish_cleaning' | 'reopen',
  cycle: number,
  notes?: string,
) {
  const { viewer, privilegedClient } = await authorizeBeforePrivilege(['admin', 'secretaria', 'limpeza', 'consegna'])
  return privilegedClient.rpc('transition_service_order_activity', {
    p_id: postgresUuidSchema.parse(orderId),
    p_actor_id: viewer.userId,
    p_activity: activity,
    p_cycle: cycle,
    p_notes: notes || undefined,
  })
}

export async function loadAuthorizedConsegnaCompletion(orderId: string): Promise<string | undefined> {
  const { viewer } = await getCurrentViewer()
  if (viewer.role === 'cliente') return undefined
  const { data, error } = await createPrivilegedClient()
    .from('service_orders')
    .select('consegna_completed_at, cleaning_date, consegna_staff_id, cleaning_staff:service_order_cleaning_staff(profile_id)')
    .eq('id', postgresUuidSchema.parse(orderId))
    .maybeSingle()
  if (error) throw new Error('Não foi possível consultar a confirmação de entrega.', { cause: error })
  if (!data?.consegna_completed_at) return undefined

  if (viewer.role === 'admin' || viewer.role === 'secretaria') return data.consegna_completed_at
  if (data.cleaning_date && data.cleaning_date <= getRomeDateOnly() && (
    data.consegna_staff_id === viewer.userId
    || data.cleaning_staff?.some((assignment: { profile_id: string }) => assignment.profile_id === viewer.userId)
  )) return data.consegna_completed_at
  return undefined
}

const idBatchSchema = z.array(postgresUuidSchema).max(MAX_ID_BATCH)
const nullableOrderTotalSchema = z.number().finite().min(0).nullable()
const propertyListFiltersSchema = z.object({
  page: z.number().int().min(1).max(1000),
  pageSize: pageSizeSchema,
  q: optionalSearchSchema,
})

const ADMIN_PROPERTY_LIST_SELECT = 'id, name, zone, address, client_type, base_price'
const ADMIN_PROPERTY_DETAIL_SELECT = [
  'id',
  'name',
  'zone',
  'address',
  'zip_code',
  'sqm_interior',
  'sqm_exterior',
  'sqm_total',
  'min_guests',
  'max_guests',
  'double_beds',
  'single_beds',
  'sofa_beds',
  'armchair_beds',
  'bathrooms',
  'bidets',
  'cribs',
  'bedrooms',
  'notes',
  'client_type',
  'agency_id',
  'owner_id',
  'phone',
  'base_price',
  'extra_per_person',
  'avg_cleaning_hours',
].join(', ')

export async function loadPropertyListForAdministration(
  filters: PropertyListFilters,
): Promise<{ rows: PropertyListItem[]; count: number }> {
  const parsed = propertyListFiltersSchema.parse(filters)
  const { privilegedClient } = await authorizeBeforePrivilege(['admin'])
  const page = Math.max(1, parsed.page)
  const from = (page - 1) * parsed.pageSize
  const to = from + parsed.pageSize - 1

  let query = privilegedClient
    .from('properties')
    .select(ADMIN_PROPERTY_LIST_SELECT, { count: 'exact' })
    .order('created_at', { ascending: false })
    .range(from, to)

  if (parsed.q) query = query.ilike('name', `%${parsed.q}%`)
  const { data, count, error } = await query
  if (error) throw new Error('Não foi possível carregar os imóveis.', { cause: error })

  return { rows: (data ?? []) as PropertyListItem[], count: count ?? 0 }
}

export async function loadPropertyDetailForAdministration(
  id: string,
): Promise<PropertyFormData | null> {
  const propertyId = postgresUuidSchema.parse(id)
  const { privilegedClient } = await authorizeBeforePrivilege(['admin'])
  const { data, error } = await privilegedClient
    .from('properties')
    .select(ADMIN_PROPERTY_DETAIL_SELECT)
    .eq('id', propertyId)
    .maybeSingle()

  if (error) throw new Error('Não foi possível carregar o imóvel.', { cause: error })
  return (data ?? null) as PropertyFormData | null
}

const SERVICE_ORDER_PROPERTY_COMMON_SELECT =
  'id, name, min_guests, max_guests, double_beds, single_beds, sofa_beds, armchair_beds, bathrooms, bidets, cribs'

export async function loadAuthorizedServiceOrderPropertyOptions(): Promise<{
  role: Role
  rows: ServiceOrderPropertyOption[]
}> {
  const { scopedClient, privilegedClient, viewer } = await authorizeBeforePrivilege(ALL_ROLES)
  const { data: visibleRows, error: visibleError } = await scopedClient
    .from('properties')
    .select(SERVICE_ORDER_PROPERTY_COMMON_SELECT)
    .order('name')

  if (visibleError) throw new Error('Não foi possível carregar os imóveis visíveis.', { cause: visibleError })
  const visible = visibleRows ?? []
  const ids = idBatchSchema.parse(visible.map(row => row.id))
  if (ids.length === 0 || viewer.role === 'cliente') {
    return { role: viewer.role, rows: visible as ServiceOrderPropertyOption[] }
  }

  const sensitiveQuery = viewer.role === 'admin'
    ? privilegedClient.from('properties').select('id, avg_cleaning_hours, base_price').in('id', ids)
    : privilegedClient.from('properties').select('id, avg_cleaning_hours').in('id', ids)

  const { data: sensitiveRows, error: sensitiveError } = await sensitiveQuery

  if (sensitiveError) throw new Error('Não foi possível carregar o contexto operacional.', { cause: sensitiveError })
  const typedSensitiveRows = (sensitiveRows ?? []) as Array<{
    id: string
    avg_cleaning_hours: number | null
    base_price?: number | null
  }>
  const sensitiveById = new Map(typedSensitiveRows.map(row => [row.id, row]))

  return {
    role: viewer.role,
    rows: visible.map(row => {
      const sensitive = sensitiveById.get(row.id)
      return {
        ...row,
        avg_cleaning_hours: sensitive?.avg_cleaning_hours ?? null,
        ...(viewer.role === 'admin' ? { base_price: sensitive?.base_price ?? null } : {}),
      } as ServiceOrderPropertyOption
    }),
  }
}

export async function loadAverageHoursForVisibleServiceOrders(
  propertyIds: string[],
): Promise<Map<string, number | null>> {
  const ids = idBatchSchema.parse([...new Set(propertyIds)])
  if (ids.length === 0) return new Map()

  const { scopedClient, privilegedClient, viewer } = await authorizeBeforePrivilege(ALL_ROLES)
  let allowedIds = ids

  if (viewer.role !== 'admin' && viewer.role !== 'secretaria') {
    const { data: visibleOrders, error: visibleError } = await scopedClient
      .from('service_orders')
      .select('property_id')
      .in('property_id', ids)
    if (visibleError) throw new Error('Não foi possível confirmar o escopo das ordens.', { cause: visibleError })
    allowedIds = [...new Set((visibleOrders ?? []).map(row => row.property_id).filter(Boolean))] as string[]
  }

  if (allowedIds.length === 0) return new Map()
  const { data, error } = await privilegedClient
    .from('properties')
    .select('id, avg_cleaning_hours')
    .in('id', allowedIds)
  if (error) throw new Error('Não foi possível carregar as horas autorizadas.', { cause: error })

  return new Map((data ?? []).map(row => [row.id, row.avg_cleaning_hours]))
}

export async function loadAuthorizedServiceOrderOperationalFinancialFields(orderId: string) {
  const id = postgresUuidSchema.parse(orderId)
  const { scopedClient, privilegedClient } = await authorizeBeforePrivilege(['admin', 'secretaria'])
  const { data: visibleOrder, error: visibleOrderError } = await scopedClient
    .from('service_orders')
    .select('id')
    .eq('id', id)
    .maybeSingle()
  if (visibleOrderError) {
    throw new Error('Não foi possível confirmar a ordem visível.', { cause: visibleOrderError })
  }
  if (!visibleOrder) return null

  const { data, error } = await privilegedClient
    .from('service_orders')
    .select('extra_services_description, extra_services_price')
    .eq('id', id)
    .maybeSingle()
  if (error) throw new Error('Não foi possível carregar os extras autorizados.', { cause: error })
  return data
}

export async function loadEmployeeListForAdministration(): Promise<EmployeeListItem[]> {
  const { privilegedClient } = await authorizeBeforePrivilege(['admin'])
  const { data, error } = await privilegedClient
    .from('profiles')
    .select('id, full_name, email, phone, birth_date, nationality, role, hourly_rate, monthly_salary, overtime_rate')
    .in('role', ['admin', 'secretaria', 'limpeza', 'consegna'])
    .order('full_name')
  if (error) throw new Error('Não foi possível carregar os funcionários.', { cause: error })
  return (data ?? []) as EmployeeListItem[]
}

export async function loadEmployeeDetailForAdministration(id: string): Promise<EmployeeFormData | null> {
  const employeeId = postgresUuidSchema.parse(id)
  const { privilegedClient } = await authorizeBeforePrivilege(['admin'])
  const { data, error } = await privilegedClient
    .from('profiles')
    .select('id, full_name, email, phone, birth_date, nationality, address, role, hourly_rate, monthly_salary, overtime_rate')
    .eq('id', employeeId)
    .maybeSingle()
  if (error) throw new Error('Não foi possível carregar o funcionário.', { cause: error })
  return (data ?? null) as EmployeeFormData | null
}

export type OrderPricingContext = {
  propertyId: string
  realGuests: number | null
  workedMinutes: number | null
  pricingMode: 'standard' | 'ripasso' | 'out_long_stay'
  extraServicesPrice: number | null
  property: {
    base_price: number | null
    extra_per_person: number | null
    min_guests: number | null
  } | null
}

export async function loadAuthorizedPropertyPricingContext(propertyId: string) {
  const id = postgresUuidSchema.parse(propertyId)
  const { scopedClient, privilegedClient } = await authorizeBeforePrivilege(['admin', 'secretaria'])
  const { data: visible, error: visibleError } = await scopedClient
    .from('properties')
    .select('id')
    .eq('id', id)
    .maybeSingle()
  if (visibleError) {
    throw new Error('Não foi possível confirmar o imóvel visível.', { cause: visibleError })
  }
  if (!visible) return null

  const { data, error } = await privilegedClient
    .from('properties')
    .select('base_price, extra_per_person, min_guests')
    .eq('id', id)
    .maybeSingle()
  if (error) throw new Error('Não foi possível carregar o contexto de preço.', { cause: error })
  return data
}

export async function loadAuthorizedOrderPricingContext(
  orderId: string,
  overridePropertyId?: string,
): Promise<OrderPricingContext | null> {
  const id = postgresUuidSchema.parse(orderId)
  const overrideId = overridePropertyId ? postgresUuidSchema.parse(overridePropertyId) : undefined
  const { scopedClient, privilegedClient } = await authorizeBeforePrivilege(['admin', 'secretaria', 'limpeza'])

  const { data: order, error: orderError } = await scopedClient
    .from('service_orders')
    .select('property_id, real_guests, worked_minutes')
    .eq('id', id)
    .maybeSingle()
  if (orderError) throw new Error('Não foi possível confirmar a ordem autorizada.', { cause: orderError })
  if (!order) return null

  const targetPropertyId = overrideId ?? order.property_id
  if (overrideId) {
    const { data: visibleProperty, error: visiblePropertyError } = await scopedClient
      .from('properties')
      .select('id')
      .eq('id', overrideId)
      .maybeSingle()
    if (visiblePropertyError) {
      throw new Error('Não foi possível confirmar o imóvel autorizado.', { cause: visiblePropertyError })
    }
    if (!visibleProperty) return null
  }

  const { data: property, error: propertyError } = await privilegedClient
    .from('properties')
    .select('base_price, extra_per_person, min_guests')
    .eq('id', targetPropertyId)
    .maybeSingle()
  if (propertyError) throw new Error('Não foi possível carregar o contexto de preço.', { cause: propertyError })

  const { data: financialOrder, error: financialOrderError } = await privilegedClient
    .from('service_orders')
    .select('pricing_mode, extra_services_price')
    .eq('id', id)
    .maybeSingle()
  if (financialOrderError) throw new Error('Não foi possível carregar os valores da ordem.', { cause: financialOrderError })
  if (!financialOrder) return null

  return {
    propertyId: targetPropertyId,
    realGuests: order.real_guests ?? null,
    workedMinutes: order.worked_minutes ?? null,
    pricingMode: financialOrder.pricing_mode,
    extraServicesPrice: financialOrder.extra_services_price ?? null,
    property,
  }
}

export async function persistAuthorizedServiceOrderTotalPrice(
  orderId: string,
  totalPrice: number | null,
): Promise<void> {
  const id = postgresUuidSchema.parse(orderId)
  const total_price = nullableOrderTotalSchema.parse(totalPrice)
  const { scopedClient, privilegedClient } = await authorizeBeforePrivilege([
    'admin',
    'secretaria',
    'limpeza',
  ])

  const { data: visibleOrder, error: visibleError } = await scopedClient
    .from('service_orders')
    .select('id')
    .eq('id', id)
    .maybeSingle()
  if (visibleError) {
    throw new Error('Não foi possível confirmar a ordem autorizada.', { cause: visibleError })
  }
  if (!visibleOrder) throw new Error('O.L. non trovato o non autorizzato.')

  const { error } = await privilegedClient
    .from('service_orders')
    .update({ total_price })
    .eq('id', id)
  if (error) throw new Error('Não foi possível atualizar o preço da ordem.', { cause: error })
}

export type PayableOrderSource = {
  id: string
  order_number: number
  completed_at: string | null
  cleaning_staff: { id: string }[] | null
  property: { name?: string | null; avg_cleaning_hours: number | null } | null
}

export type StaffCompensationSource = {
  id: string
  full_name: string
  hourly_rate: number | null
  monthly_salary: number | null
}

const financialStaffReferenceSchema = z.object({ id: z.string() })
const payablePropertyRowSchema = z.object({
  name: z.string().nullable().optional(),
  avg_cleaning_hours: z.number().nullable(),
})
const payableOrderRowSchema = z.object({
  id: z.string(),
  order_number: z.number(),
  completed_at: z.string().nullable(),
  cleaning_staff: z.array(financialStaffReferenceSchema).nullable(),
  property: z.union([
    payablePropertyRowSchema,
    z.array(payablePropertyRowSchema),
  ]).nullable(),
})
const staffCompensationSourceSchema = z.object({
  id: z.string(),
  full_name: z.string(),
  hourly_rate: z.number().nullable(),
  monthly_salary: z.number().nullable(),
})

function firstRelation<T>(relation: T | T[] | null): T | null {
  return Array.isArray(relation) ? (relation[0] ?? null) : relation
}

export async function loadPayableFinancialSource(
  filters: PayableStatementFilters,
  includePropertyName: boolean,
): Promise<{ orders: PayableOrderSource[]; profiles: StaffCompensationSource[] }> {
  const parsed = payableStatementFiltersSchema.parse(filters)
  const { privilegedClient } = await authorizeBeforePrivilege(['admin'])
  const propertySelect = includePropertyName
    ? 'property:properties(name, avg_cleaning_hours)'
    : 'property:properties(avg_cleaning_hours)'

  const { startUtc, nextDayUtc } = romeDateRangeToUtcInterval(parsed.startDate, parsed.endDate)

  let query = privilegedClient
    .from('service_orders')
    .select(`id, order_number, completed_at, cleaning_staff:profiles!service_order_cleaning_staff(id), ${propertySelect}`)
    .or(CLEANING_RECORDED)
    .gte('completed_at', startUtc)
    .lt('completed_at', nextDayUtc)
  if (includePropertyName) query = query.order('completed_at', { ascending: true })

  const { data: orders, error: ordersError } = await query
  if (ordersError) throw new Error('Não foi possível carregar o extrato a pagar.', { cause: ordersError })
  const rawOrders = z.array(payableOrderRowSchema).parse(orders ?? [])
  const typedOrders: PayableOrderSource[] = rawOrders.map(row => {
    const rawProperty = firstRelation(row.property)
    return {
      id: row.id,
      order_number: row.order_number,
      completed_at: row.completed_at,
      cleaning_staff: row.cleaning_staff ?? [],
      property: rawProperty
        ? {
            name: rawProperty.name ?? null,
            avg_cleaning_hours: rawProperty.avg_cleaning_hours ?? null,
          }
        : null,
    }
  })
  const staffIds = [...new Set(typedOrders.flatMap(order => (order.cleaning_staff ?? []).map(staff => staff.id)))]
  if (staffIds.length === 0) return { orders: typedOrders, profiles: [] }

  const { data: profiles, error: profilesError } = await privilegedClient
    .from('profiles')
    .select('id, full_name, hourly_rate, monthly_salary')
    .in('id', idBatchSchema.parse(staffIds))
  if (profilesError) throw new Error('Não foi possível carregar a remuneração autorizada.', { cause: profilesError })

  return {
    orders: typedOrders,
    profiles: z.array(staffCompensationSourceSchema).parse(profiles ?? []),
  }
}

export type ReceivableOrderSource = {
  id: string
  order_number: number
  cleaning_date: string | null
  pricing_mode: 'standard' | 'ripasso' | 'out_long_stay' | null
  real_guests: number | null
  double_beds: number
  single_beds: number
  sofa_beds: number
  bathrooms: number
  bidets: number
  cribs: number
  cleaning_notes?: string | null
  completion_notes?: string | null
  delivery_workflow?: string | null
  cleaning_staff_names?: string[]
  consegna_staff_name?: string | null
  extra_services_description: string | null
  extra_services_price: number | null
  consegna_fee: number | null
  total_price: number | null
  property: {
    id: string
    name: string
    client_type: 'rental' | 'particular'
    base_price: number | null
    agency: { id: string; name: string } | null
    owner: { id: string; name: string } | null
  } | null
}

const receivablePartyRowSchema = z.object({
  id: z.string(),
  name: z.string(),
})
const receivablePropertyRowSchema = z.object({
  id: z.string(),
  name: z.string(),
  client_type: z.enum(['rental', 'particular']),
  base_price: z.number().nullable(),
  agency: z.union([
    receivablePartyRowSchema,
    z.array(receivablePartyRowSchema),
  ]).nullable(),
  owner: z.union([
    receivablePartyRowSchema,
    z.array(receivablePartyRowSchema),
  ]).nullable(),
})
const receivableOrderRowSchema = z.object({
  id: z.string(),
  order_number: z.number(),
  cleaning_date: z.string().nullable(),
  pricing_mode: z.enum(['standard', 'ripasso', 'out_long_stay']).nullable(),
  delivery_workflow: z.string().nullable().optional(),
  real_guests: z.number().nullable(),
  double_beds: z.number().nullable(),
  single_beds: z.number().nullable(),
  sofa_beds: z.number().nullable(),
  bathrooms: z.number().nullable(),
  bidets: z.number().nullable(),
  cribs: z.number().nullable(),
  extra_services_description: z.string().nullable(),
  extra_services_price: z.number().nullable(),
  consegna_fee: z.number().nullable(),
  total_price: z.number().nullable(),
  property: z.union([
    receivablePropertyRowSchema,
    z.array(receivablePropertyRowSchema),
  ]).nullable(),
})

const RECEIVABLE_SELECT = `
  id, order_number, cleaning_date, pricing_mode, delivery_workflow, real_guests,
  double_beds, single_beds, sofa_beds, bathrooms, bidets, cribs,
  extra_services_description, extra_services_price, consegna_fee, total_price,
  property:properties(id, name, client_type, base_price, agency:agencies(id, name), owner:owners(id, name))
`
const RECEIVABLE_AUDIT_SELECT = `
  cleaning_notes, completion_notes, cleaning_staff_names, consegna_staff_name,
  cleaning_staff:profiles!service_order_cleaning_staff(full_name),
  legacy_cleaning_staff:profiles!cleaning_staff_id(full_name),
  consegna_staff:profiles!consegna_staff_id(full_name)
`

const staffNameSchema = z.object({ full_name: z.string() })
const staffNameRelationSchema = z.union([staffNameSchema, z.array(staffNameSchema)]).nullish()

export async function loadReceivableFinancialSource(
  filters: ReceivableStatementFilters,
  options: { includeNotes?: boolean } = {},
): Promise<ReceivableOrderSource[]> {
  const parsed = receivableStatementFiltersSchema.parse(filters)
  const { privilegedClient } = await authorizeBeforePrivilege(['admin'])
  const select: string = options.includeNotes
    ? `${RECEIVABLE_AUDIT_SELECT}, ${RECEIVABLE_SELECT}`
    : RECEIVABLE_SELECT
  const noteSchema = z.string().nullable()
  const rowSchema = receivableOrderRowSchema.extend({
    cleaning_notes: options.includeNotes ? noteSchema : noteSchema.optional(),
    completion_notes: options.includeNotes ? noteSchema : noteSchema.optional(),
    cleaning_staff_names: z.array(z.string()).nullish(),
    consegna_staff_name: noteSchema.optional(),
    cleaning_staff: z.array(staffNameSchema).nullish(),
    legacy_cleaning_staff: staffNameRelationSchema,
    consegna_staff: staffNameRelationSchema,
  })
  const rows: ReceivableOrderSource[] = []

  for (let from = 0; ; from += MAX_ID_BATCH) {
    const { data, error } = await privilegedClient
      .from('service_orders')
      .select(select)
      .eq('status', 'done')
      .gte('cleaning_date', parsed.startDate)
      .lte('cleaning_date', parsed.endDate)
      .order('cleaning_date', { ascending: true })
      .order('order_number', { ascending: true })
      .order('id', { ascending: true })
      .range(from, from + MAX_ID_BATCH - 1)
    if (error) throw new Error('Não foi possível carregar o relatório a receber.', { cause: error })
    const rawRows = z.array(rowSchema).parse(data ?? [])
    const page: ReceivableOrderSource[] = rawRows.map(row => {
      const rawProperty = firstRelation(row.property)
      const rawAgency = rawProperty ? firstRelation(rawProperty.agency) : null
      const rawOwner = rawProperty ? firstRelation(rawProperty.owner) : null
      const activeCleaners = row.cleaning_staff?.map(staff => staff.full_name) ?? []
      const legacyCleaner = firstRelation(row.legacy_cleaning_staff ?? null)?.full_name

      return {
        id: row.id,
        order_number: row.order_number,
        cleaning_date: row.cleaning_date ?? null,
        pricing_mode: row.pricing_mode ?? null,
        delivery_workflow: row.delivery_workflow ?? null,
        real_guests: row.real_guests ?? null,
        double_beds: row.double_beds ?? 0,
        single_beds: row.single_beds ?? 0,
        sofa_beds: row.sofa_beds ?? 0,
        bathrooms: row.bathrooms ?? 0,
        bidets: row.bidets ?? 0,
        cribs: row.cribs ?? 0,
        ...(options.includeNotes ? {
          cleaning_notes: row.cleaning_notes ?? null,
          completion_notes: row.completion_notes ?? null,
          cleaning_staff_names: row.cleaning_staff_names ?? (activeCleaners.length ? activeCleaners : legacyCleaner ? [legacyCleaner] : []),
          consegna_staff_name: row.consegna_staff_name ?? firstRelation(row.consegna_staff ?? null)?.full_name ?? null,
        } : {}),
        extra_services_description: row.extra_services_description ?? null,
        extra_services_price: row.extra_services_price ?? null,
        consegna_fee: row.consegna_fee ?? null,
        total_price: row.total_price ?? null,
        property: rawProperty
          ? {
              id: rawProperty.id,
              name: rawProperty.name,
              client_type: rawProperty.client_type,
              base_price: rawProperty.base_price ?? null,
              agency: rawAgency ? { id: rawAgency.id, name: rawAgency.name } : null,
              owner: rawOwner ? { id: rawOwner.id, name: rawOwner.name } : null,
            }
          : null,
      }
    })
    rows.push(...page)
    if (rawRows.length < MAX_ID_BATCH) break
  }

  return rows
}

const dashboardPeriodsSchema = z.object({
  monthStart: dateOnlySchema,
  today: dateOnlySchema,
  yearStart: dateOnlySchema,
  threeMonthsAgoStart: dateOnlySchema,
})

export type DashboardFinancialSource = {
  properties: PromiseSettledResult<unknown>
  hours: PromiseSettledResult<unknown>
  revenue: PromiseSettledResult<unknown>
  topMonth: PromiseSettledResult<unknown>
  topYear: PromiseSettledResult<unknown>
  recentOrders: PromiseSettledResult<unknown>
  profiles: PromiseSettledResult<unknown>
}

export async function loadDashboardFinancialSource(
  periods: z.infer<typeof dashboardPeriodsSchema>,
): Promise<DashboardFinancialSource> {
  const parsed = dashboardPeriodsSchema.parse(periods)
  const { privilegedClient } = await authorizeBeforePrivilege(['admin'])

  const monthInterval = romeDateRangeToUtcInterval(parsed.monthStart, parsed.today)
  const threeMonthsInterval = romeDateRangeToUtcInterval(parsed.threeMonthsAgoStart, parsed.today)
  const closureIn = ({ startUtc, nextDayUtc }: typeof monthInterval) =>
    `and(closed_at.gte.${startUtc},closed_at.lt.${nextDayUtc}),and(closed_at.is.null,completed_at.gte.${startUtc},completed_at.lt.${nextDayUtc})`

  const [properties, hours, revenue, topMonth, topYear, recentOrders] = await Promise.allSettled([
    privilegedClient.from('service_orders').select('property_id').eq('status', 'done')
      .or(closureIn(monthInterval)),
    privilegedClient.from('service_orders').select('worked_minutes, property:properties(avg_cleaning_hours)')
      .or(CLEANING_RECORDED).gte('completed_at', monthInterval.startUtc).lt('completed_at', monthInterval.nextDayUtc),
    privilegedClient.from('service_orders').select('total_price').eq('status', 'done')
      .or(closureIn(monthInterval)),
    privilegedClient.from('service_orders').select('property_id, property:properties(id, name)')
      .eq('status', 'done').gte('cleaning_date', parsed.monthStart).lte('cleaning_date', parsed.today),
    privilegedClient.from('service_orders').select('property_id, property:properties(id, name)')
      .eq('status', 'done').gte('cleaning_date', parsed.yearStart).lte('cleaning_date', parsed.today),
    privilegedClient.from('service_orders')
      .select('status, delivery_workflow, closed_at, completed_at, total_price, cleaning_staff:profiles!service_order_cleaning_staff(id), worked_minutes, property:properties(avg_cleaning_hours)')
      .or(`and(status.eq.done,or(${closureIn(threeMonthsInterval)})),and(or(${CLEANING_RECORDED}),completed_at.gte.${threeMonthsInterval.startUtc},completed_at.lt.${threeMonthsInterval.nextDayUtc})`),
  ])

  const recentValue = recentOrders.status === 'fulfilled'
    ? recentOrders.value as { data?: { cleaning_staff?: { id: string }[] | null }[] | null }
    : null
  const staffIds = [...new Set((recentValue?.data ?? []).flatMap(order =>
    (order.cleaning_staff ?? []).map(staff => staff.id),
  ))]
  const profiles = staffIds.length === 0
    ? { status: 'fulfilled', value: { data: [], error: null } } as PromiseFulfilledResult<unknown>
    : await Promise.resolve(privilegedClient.from('profiles')
      .select('id, full_name, hourly_rate, monthly_salary')
      .in('id', idBatchSchema.parse(staffIds)))
      .then(
        value => ({ status: 'fulfilled', value }) as PromiseFulfilledResult<unknown>,
        reason => ({ status: 'rejected', reason }) as PromiseRejectedResult,
      )

  return { properties, hours, revenue, topMonth, topYear, recentOrders, profiles }
}
