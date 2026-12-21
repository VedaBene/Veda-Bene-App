import { randomBytes } from 'node:crypto'
import { cp, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { basename, dirname, join, resolve } from 'node:path'
import { spawn, spawnSync } from 'node:child_process'
import { createClient } from '@supabase/supabase-js'
import { startLocalPhotoMobile } from './local-photo-mobile.mjs'

const repositoryRoot = resolve(import.meta.dirname, '..')
const sourceSupabaseDir = join(repositoryRoot, 'supabase')
const temporaryPrefix = join(tmpdir(), 'veda-bene-sensitive-smoke-')
const supabaseEntrypoint = join(repositoryRoot, 'node_modules', 'supabase', 'dist', 'supabase.js')
const nextEntrypoint = join(repositoryRoot, 'node_modules', 'next', 'dist', 'bin', 'next')
const playwrightEntrypoint = join(repositoryRoot, 'node_modules', '@playwright', 'test', 'cli.js')
const appPort = 3103
const appOrigin = `http://localhost:${appPort}`
const appNode = process.env.PHOTO_TEST_APP_NODE ?? process.execPath
const sensitiveMarkers = {
  avgHours: '6.75',
  basePrice: '731.25',
  employeeRate: '41.25',
  orderTotal: '812.5',
  propertyName: 'Sensitive Smoke Property',
}
const roleNames = ['admin', 'secretaria', 'limpeza', 'consegna', 'cliente']
const e2eMarkers = {
  boundaryEndProperty: 'Sprint 12A Boundary End',
  boundaryOutsideProperty: 'Sprint 12A Boundary Outside',
  clientDeliveryOnlyNote: 'Customer scope completed delivery only',
  clientOldOpenNote: 'Customer scope old open order',
  clientTodayOpenNote: 'Customer scope assigned open today',
  createNote: 'Sprint 12A synthetic order created through the browser',
  editNote: 'Sprint 12A synthetic order edited through the browser',
  foreignProperty: 'Sprint 12A Foreign Property',
  photoProperty: 'Photo reliability local test',
}

const childEnvironment = { ...process.env, SUPABASE_TELEMETRY_DISABLED: '1' }
for (const variable of [
  'SUPABASE_ACCESS_TOKEN',
  'SUPABASE_DB_PASSWORD',
  'SUPABASE_PROJECT_ID',
  'SUPABASE_PROJECT_REF',
]) {
  delete childEnvironment[variable]
}

function redact(value) {
  return value
    .replace(/postgres(?:ql)?:\/\/[^\s"']+/gi, '[local-db-url-redacted]')
    .replace(/sb_(?:secret|publishable)_[A-Za-z0-9._-]+/g, '[local-key-redacted]')
    .replace(/eyJ[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+/g, '[jwt-redacted]')
    .replace(/(SUPABASE_[A-Z0-9_]+)=([^\r\n]+)/g, '$1=[redacted]')
}

function assertLoopback(value, label) {
  const url = new URL(value)
  if (!['127.0.0.1', 'localhost', '::1'].includes(url.hostname)) {
    throw new Error(`${label} must use loopback.`)
  }
}

function executeCli(label, argumentsList, { allowFailure = false } = {}) {
  if (argumentsList.includes('--linked')) throw new Error('Remote Supabase targets are forbidden.')
  process.stdout.write(`\n[Sensitive smoke] ${label}\n`)

  const result = spawnSync(process.execPath, [supabaseEntrypoint, ...argumentsList], {
    cwd: repositoryRoot,
    env: childEnvironment,
    encoding: 'utf8',
    windowsHide: true,
  })
  const output = redact(`${result.stdout ?? ''}${result.stderr ?? ''}`).trim()
  if (result.status !== 0 && !allowFailure) {
    if (output) process.stderr.write(`${output}\n`)
    throw new Error(`${label} failed with exit code ${result.status ?? 'unknown'}.`)
  }
  return result
}

async function prepareDisposableProject() {
  const temporaryRoot = await mkdtemp(temporaryPrefix)
  const temporarySupabaseDir = join(temporaryRoot, 'supabase')
  await cp(sourceSupabaseDir, temporarySupabaseDir, {
    recursive: true,
    filter: source => basename(source) !== '.temp',
  })

  const configPath = join(temporarySupabaseDir, 'config.toml')
  const config = await readFile(configPath, 'utf8')
  const projectId = `veda-bene-sensitive-smoke-${process.pid}-${Date.now()}`
  const isolatedConfig = config.replace(
    /^project_id\s*=\s*"[^"]+"/m,
    `project_id = "${projectId}"`,
  )
  if (isolatedConfig === config) throw new Error('Could not isolate local Supabase project_id.')
  await writeFile(configPath, isolatedConfig, 'utf8')
  return { projectId, temporaryRoot }
}

async function removeDisposableProject(temporaryRoot) {
  const resolvedRoot = resolve(temporaryRoot)
  if (
    dirname(resolvedRoot) !== resolve(tmpdir())
    || !basename(resolvedRoot).startsWith('veda-bene-sensitive-smoke-')
  ) {
    throw new Error('Refusing to remove an unexpected temporary directory.')
  }
  await rm(resolvedRoot, { recursive: true, force: true })
}

function readLocalStatus(workdir) {
  const result = executeCli('Read isolated stack status with output suppressed', [
    '--workdir', workdir, 'status', '--output', 'json',
  ])
  const normalizedOutput = (result.stdout ?? '')
    .replace(/^\uFEFF/, '')
    .replace(/\u001b\[[0-9;]*m/g, '')
    .trim()
  const jsonStart = normalizedOutput.indexOf('{')
  const jsonEnd = normalizedOutput.lastIndexOf('}')
  if (jsonStart < 0 || jsonEnd < jsonStart) {
    throw new Error('Supabase local status did not return JSON.')
  }
  let values
  try {
    values = JSON.parse(normalizedOutput.slice(jsonStart, jsonEnd + 1))
  } catch (error) {
    throw new Error('Supabase local status returned invalid JSON.', { cause: error })
  }
  const apiUrl = values.API_URL
  const publishableKey = values.PUBLISHABLE_KEY ?? values.ANON_KEY
  const secretKey = values.SECRET_KEY ?? values.SERVICE_ROLE_KEY
  if (!apiUrl || !publishableKey || !secretKey) {
    throw new Error('Supabase local status omitted a required endpoint or key.')
  }
  assertLoopback(apiUrl, 'Supabase API URL')
  return { apiUrl, publishableKey, secretKey }
}

function requireSuccess(error, label) {
  if (error) throw new Error(`${label}: ${error.message}`)
}

function romeDateOnly(date = new Date()) {
  const parts = new Intl.DateTimeFormat('en-GB', {
    timeZone: 'Europe/Rome',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).formatToParts(date)
  const value = Object.fromEntries(parts.map(part => [part.type, part.value]))
  return `${value.year}-${value.month}-${value.day}`
}

function addDateOnlyDays(value, days) {
  const [year, month, day] = value.split('-').map(Number)
  const date = new Date(Date.UTC(year, month - 1, day + days))
  return date.toISOString().slice(0, 10)
}

function romeMidnightUtc(value) {
  const [year, month, day] = value.split('-').map(Number)
  const target = Date.UTC(year, month - 1, day)
  let candidate = target
  const formatter = new Intl.DateTimeFormat('en-GB', {
    timeZone: 'Europe/Rome',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hourCycle: 'h23',
  })

  for (let attempt = 0; attempt < 3; attempt += 1) {
    const parts = Object.fromEntries(
      formatter.formatToParts(new Date(candidate)).map(part => [part.type, part.value]),
    )
    const represented = Date.UTC(
      Number(parts.year),
      Number(parts.month) - 1,
      Number(parts.day),
      Number(parts.hour),
      Number(parts.minute),
      Number(parts.second),
    )
    candidate -= represented - target
  }

  return new Date(candidate)
}

async function createSyntheticFixtures({ apiUrl, secretKey }) {
  process.stdout.write('[Sensitive smoke] Create five synthetic Auth users\n')
  const adminClient = createClient(apiUrl, secretKey, {
    auth: { autoRefreshToken: false, detectSessionInUrl: false, persistSession: false },
  })
  const password = `Local-${randomBytes(18).toString('base64url')}!9aA`
  const users = new Map()

  for (const role of [...roleNames, 'lockout']) {
    const email = `${role}.${process.pid}@sensitive-smoke.example.invalid`
    const { data, error } = await adminClient.auth.admin.createUser({
      email,
      password,
      email_confirm: true,
      user_metadata: { full_name: `Sensitive Smoke ${role}` },
    })
    requireSuccess(error, `Create synthetic ${role}`)
    users.set(role, { email, id: data.user.id, password })
    process.stdout.write(`[Sensitive smoke] Synthetic ${role} created\n`)
  }

  process.stdout.write('[Sensitive smoke] Assign trusted profile roles\n')
  for (const role of [...roleNames, 'lockout']) {
    const user = users.get(role)
    const compensation = role === 'limpeza'
      ? { hourly_rate: 41.25, monthly_salary: 1640.75, overtime_rate: 52.5 }
      : {}
    const { error } = await adminClient
      .from('profiles')
      .update({ role: role === 'lockout' ? 'cliente' : role, ...compensation })
      .eq('id', user.id)
    requireSuccess(error, `Assign synthetic ${role}`)
  }

  process.stdout.write('[Sensitive smoke] Create scoped synthetic business fixtures\n')
  const client = users.get('cliente')
  const cleaning = users.get('limpeza')
  const delivery = users.get('consegna')
  const today = romeDateOnly()
  const yesterday = addDateOnlyDays(today, -1)
  const nextDay = addDateOnlyDays(today, 1)
  const startUtc = romeMidnightUtc(today)
  const nextDayUtc = romeMidnightUtc(nextDay)
  const completedAt = startUtc
  const startedAt = new Date(completedAt.getTime() - 45 * 60 * 1000)
  const checkoutAt = new Date(completedAt.getTime() - 6 * 60 * 60 * 1000)
  const ownerId = '61000000-0000-4000-8000-000000000001'
  const foreignOwnerId = '61000000-0000-4000-8000-000000000002'
  const propertyId = '62000000-0000-4000-8000-000000000001'
  const boundaryEndPropertyId = '62000000-0000-4000-8000-000000000002'
  const boundaryOutsidePropertyId = '62000000-0000-4000-8000-000000000003'
  const foreignPropertyId = '62000000-0000-4000-8000-000000000004'
  const orderId = '63000000-0000-4000-8000-000000000001'
  const boundaryEndOrderId = '63000000-0000-4000-8000-000000000002'
  const boundaryOutsideOrderId = '63000000-0000-4000-8000-000000000003'
  const foreignOrderId = '63000000-0000-4000-8000-000000000004'
  const unassignedOrderId = '63000000-0000-4000-8000-000000000005'
  const photoOrderId = '63000000-0000-4000-8000-000000000006'
  const clientOldOpenOrderId = '63000000-0000-4000-8000-000000000007'
  const clientDeliveryOnlyOrderId = '63000000-0000-4000-8000-000000000008'
  const clientTodayOpenOrderId = '63000000-0000-4000-8000-000000000009'
  const photoPropertyId = '62000000-0000-4000-8000-000000000005'

  let result = await adminClient.from('owners').insert([
    { id: ownerId, name: 'Sensitive Smoke Owner', email: client.email },
    { id: foreignOwnerId, name: 'Foreign Synthetic Owner', email: 'foreign-owner@example.invalid' },
  ])
  requireSuccess(result.error, 'Create synthetic owners')

  const propertyDefaults = {
    client_type: 'particular',
    zone: 'Other areas',
    address: 'Synthetic local-only address',
    min_guests: 1,
    max_guests: 4,
    double_beds: 1,
    single_beds: 1,
    sofa_beds: 0,
    armchair_beds: 0,
    bathrooms: 1,
    bidets: 1,
    cribs: 0,
    base_price: 731.25,
    extra_per_person: 19.75,
    avg_cleaning_hours: 6.75,
  }
  result = await adminClient.from('properties').insert([
    { ...propertyDefaults, id: propertyId, name: sensitiveMarkers.propertyName, owner_id: ownerId },
    { ...propertyDefaults, id: boundaryEndPropertyId, name: e2eMarkers.boundaryEndProperty, owner_id: ownerId },
    { ...propertyDefaults, id: boundaryOutsidePropertyId, name: e2eMarkers.boundaryOutsideProperty, owner_id: ownerId },
    { ...propertyDefaults, id: foreignPropertyId, name: e2eMarkers.foreignProperty, owner_id: foreignOwnerId },
    { ...propertyDefaults, id: photoPropertyId, name: e2eMarkers.photoProperty, owner_id: ownerId },
  ])
  requireSuccess(result.error, 'Create synthetic properties')

  const orderDefaults = {
    cleaning_staff_id: cleaning.id,
    consegna_staff_id: delivery.id,
    checkout_at: checkoutAt.toISOString(),
    checkin_at: completedAt.toISOString(),
    status: 'done',
    real_guests: 2,
    double_beds: 1,
    single_beds: 1,
    sofa_beds: 0,
    armchair_beds: 0,
    bathrooms: 1,
    bidets: 1,
    cribs: 0,
    pricing_mode: 'standard',
    consegna_fee: 10,
  }
  result = await adminClient.from('service_orders').insert([
    {
      ...orderDefaults,
      id: orderId,
      property_id: propertyId,
      cleaning_date: today,
      total_price: 812.5,
      extra_services_description: 'Synthetic boundary start',
      extra_services_price: 63.25,
      started_at: startedAt.toISOString(),
      completed_at: completedAt.toISOString(),
    },
    {
      ...orderDefaults,
      id: boundaryEndOrderId,
      property_id: boundaryEndPropertyId,
      cleaning_date: today,
      total_price: 222.5,
      extra_services_description: 'Synthetic boundary end',
      extra_services_price: 12.5,
      started_at: new Date(nextDayUtc.getTime() - 46 * 60 * 1000).toISOString(),
      completed_at: new Date(nextDayUtc.getTime() - 1).toISOString(),
    },
    {
      ...orderDefaults,
      id: boundaryOutsideOrderId,
      property_id: boundaryOutsidePropertyId,
      cleaning_date: nextDay,
      total_price: 444.75,
      extra_services_description: 'Synthetic outside boundary',
      extra_services_price: 14.75,
      started_at: new Date(nextDayUtc.getTime() - 45 * 60 * 1000).toISOString(),
      completed_at: nextDayUtc.toISOString(),
    },
    {
      ...orderDefaults,
      id: foreignOrderId,
      property_id: foreignPropertyId,
      cleaning_staff_id: null,
      consegna_staff_id: null,
      cleaning_date: today,
      status: 'open',
      total_price: 100,
      extra_services_description: null,
      extra_services_price: 0,
      started_at: null,
      completed_at: null,
    },
    {
      ...orderDefaults,
      id: unassignedOrderId,
      property_id: propertyId,
      cleaning_staff_id: null,
      consegna_staff_id: null,
      cleaning_date: today,
      status: 'open',
      total_price: 100,
      extra_services_description: null,
      extra_services_price: 0,
      started_at: null,
      completed_at: null,
    },
    {
      ...orderDefaults,
      id: clientOldOpenOrderId,
      property_id: propertyId,
      cleaning_staff_id: null,
      cleaning_date: yesterday,
      cleaning_notes: e2eMarkers.clientOldOpenNote,
      status: 'open',
    },
    {
      ...orderDefaults,
      id: clientDeliveryOnlyOrderId,
      property_id: propertyId,
      cleaning_staff_id: null,
      cleaning_date: yesterday,
      cleaning_notes: e2eMarkers.clientDeliveryOnlyNote,
      started_at: new Date(startedAt.getTime() - 60 * 60 * 1000).toISOString(),
      completed_at: new Date(completedAt.getTime() - 60 * 60 * 1000).toISOString(),
    },
    {
      ...orderDefaults,
      id: clientTodayOpenOrderId,
      property_id: propertyId,
      cleaning_staff_id: null,
      cleaning_date: today,
      cleaning_notes: e2eMarkers.clientTodayOpenNote,
      status: 'open',
    },
  ])
  requireSuccess(result.error, 'Create synthetic service orders')

  result = await adminClient.from('service_order_cleaning_staff').insert([
    { service_order_id: orderId, profile_id: cleaning.id },
    { service_order_id: boundaryEndOrderId, profile_id: cleaning.id },
    { service_order_id: boundaryOutsideOrderId, profile_id: cleaning.id },
    { service_order_id: clientOldOpenOrderId, profile_id: cleaning.id },
    { service_order_id: clientTodayOpenOrderId, profile_id: cleaning.id },
  ])
  requireSuccess(result.error, 'Assign synthetic cleaning staff')

  result = await adminClient.from('service_orders').insert({
    ...orderDefaults, id: photoOrderId, property_id: photoPropertyId,
    cleaning_date: today, status: 'open', total_price: 100,
    started_at: null, completed_at: null,
  })
  requireSuccess(result.error, 'Create isolated photo service order')
  result = await adminClient.from('service_order_cleaning_staff').insert({
    service_order_id: photoOrderId, profile_id: cleaning.id,
  })
  requireSuccess(result.error, 'Assign isolated photo service order')

  process.stdout.write('[Sensitive smoke] Synthetic fixtures ready\n')
  return {
    boundaryEndOrderId,
    boundaryEndPropertyId,
    boundaryOutsideOrderId,
    boundaryOutsidePropertyId,
    clientDeliveryOnlyOrderId,
    clientOldOpenOrderId,
    clientTodayOpenOrderId,
    foreignOrderId,
    orderId,
    propertyId,
    photoOrderId,
    nextDay,
    today,
    unassignedOrderId,
    users,
  }
}

async function createConsegnaFixtures(localStatus, fixture) {
  const client = createClient(localStatus.apiUrl, localStatus.secretKey, {
    auth: { persistSession: false, autoRefreshToken: false },
  })
  const { data: property, error: propertyError } = await client.from('properties')
    .select('owner_id').eq('id', fixture.propertyId).single()
  requireSuccess(propertyError, 'Find the synthetic owner for Consegna')
  const soloProperty = 'Consegna fixture senza prezzo'
  const { error: soloPropertyError } = await client.from('properties').insert({
    name: soloProperty, client_type: 'particular', owner_id: property.owner_id,
    zone: 'Other areas', avg_cleaning_hours: 9,
  })
  requireSuccess(soloPropertyError, 'Create unpriced synthetic Consegna property')

  const cleaningId = fixture.users.get('limpeza').id
  const deliveryId = fixture.users.get('consegna').id
  const { data, error } = await client.from('service_orders').insert([
    { status: 'open', consegna_staff_id: deliveryId, cleaning_date: fixture.today, property_id: fixture.propertyId, pricing_mode: 'out_long_stay', total_price: null },
    { status: 'open', consegna_staff_id: cleaningId, cleaning_date: fixture.today, property_id: fixture.propertyId, pricing_mode: 'standard', total_price: 93 },
  ]).select('id, order_number, consegna_staff_id')
  requireSuccess(error, 'Create mixed Consegna fixtures')
  const mixed = data.find(order => order.consegna_staff_id === deliveryId)
  const samePerson = data.find(order => order.consegna_staff_id === cleaningId)
  const links = await client.from('service_order_cleaning_staff').insert(
    [mixed, samePerson].map(order => ({ service_order_id: order.id, profile_id: cleaningId })),
  )
  requireSuccess(links.error, 'Assign cleaning to mixed Consegna fixtures')
  return { mixed, samePerson, soloProperty }
}

async function createCollaboratorPlanningFixtures(localStatus, fixture) {
  const client = createClient(localStatus.apiUrl, localStatus.secretKey, {
    auth: { persistSession: false, autoRefreshToken: false },
  })
  const { data: auth, error: authError } = await client.auth.admin.createUser({
    email: 'planning-joe@smoke.example.invalid',
    email_confirm: true,
    user_metadata: { full_name: 'Joe' },
  })
  requireSuccess(authError, 'Create synthetic Planning collaborator')
  const joe = auth.user.id
  const role = await client.from('profiles').update({ role: 'limpeza' }).eq('id', joe)
  requireSuccess(role.error, 'Set synthetic Planning collaborator role')

  const { data: owner, error: ownerError } = await client.from('properties')
    .select('owner_id').eq('id', fixture.propertyId).single()
  requireSuccess(ownerError, 'Find synthetic owner for Planning')
  const solferino = await client.from('properties').insert({
    name: 'Solferino', client_type: 'particular', owner_id: owner.owner_id, zone: 'Other areas',
  }).select('id').single()
  requireSuccess(solferino.error, 'Create synthetic Solferino property')

  const date = '2026-12-22'
  const followingDate = '2026-12-23'
  const mixedOrderNumbers = [4476, 4507, 4508, 4732, 4736, 4738]
  const soloOrderNumber = 4737
  const otherCollaboratorOrder = 4735
  const cleaningOnlyOrder = 4740
  const deliveryNote = 'Portare un set di asciugamani'
  const otherDelivery = fixture.users.get('consegna').id
  const { data: orders, error } = await client.from('service_orders').insert([
    ...mixedOrderNumbers.map(order_number => ({
      order_number, property_id: fixture.propertyId, cleaning_date: date, consegna_staff_id: joe,
    })),
    {
      order_number: soloOrderNumber, property_id: solferino.data.id, cleaning_date: date,
      delivery_workflow: 'solo_consegna', consegna_staff_id: joe, checkin_at: `${date}T17:15:00+01:00`,
      cleaning_notes: deliveryNote, total_price: 10, extra_services_price: 0,
    },
    {
      order_number: otherCollaboratorOrder, property_id: fixture.propertyId,
      cleaning_date: date, consegna_staff_id: otherDelivery,
    },
    {
      order_number: cleaningOnlyOrder, property_id: fixture.propertyId,
      cleaning_date: followingDate, consegna_staff_id: otherDelivery,
    },
  ], { defaultToNull: false }).select('id, order_number')
  requireSuccess(error, 'Create synthetic orders for the collaborator Planning')

  const cleaningAssignments = orders
    .filter(order => mixedOrderNumbers.includes(order.order_number) || order.order_number === cleaningOnlyOrder)
    .map(order => ({ service_order_id: order.id, profile_id: joe }))
  const assignedWithJoe = orders.find(order => order.order_number === mixedOrderNumbers[0])
  const links = await client.from('service_order_cleaning_staff').insert([
    ...cleaningAssignments,
    { service_order_id: assignedWithJoe.id, profile_id: fixture.users.get('limpeza').id },
  ])
  requireSuccess(links.error, 'Assign synthetic Planning cleaning team')
  return { date, followingDate, mixedOrderNumbers, soloOrderNumber, otherCollaboratorOrder, cleaningOnlyOrder, deliveryNote }
}

async function verifyConcurrentConsegna(localStatus, fixture) {
  const client = createClient(localStatus.apiUrl, localStatus.secretKey, {
    auth: { persistSession: false, autoRefreshToken: false },
  })
  const cleaningId = fixture.users.get('limpeza').id
  const deliveryId = fixture.users.get('consegna').id
  const { data: order, error } = await client.from('service_orders').insert({
    status: 'in_progress', cleaning_date: fixture.today, property_id: fixture.propertyId,
    consegna_staff_id: deliveryId, total_price: 71, started_at: new Date(Date.now() - 35 * 60 * 1000).toISOString(),
  }).select('id').single()
  requireSuccess(error, 'Create concurrent Consegna fixture')
  const linked = await client.from('service_order_cleaning_staff').insert({ service_order_id: order.id, profile_id: cleaningId })
  requireSuccess(linked.error, 'Assign concurrent Consegna fixture')
  const transition = (activity, actorId) => client.rpc('transition_service_order_activity', {
    p_id: order.id, p_actor_id: actorId, p_activity: activity, p_cycle: 1,
  })
  const results = await Promise.all([transition('finish_cleaning', cleaningId), transition('consegna', deliveryId)])
  for (const result of results) requireSuccess(result.error, 'Record concurrent Consegna activities')

  const read = () => client.from('service_orders')
    .select('status, completed_at, consegna_completed_at, consegna_completed_by, closed_at, worked_minutes, total_price')
    .eq('id', order.id).single()
  const first = await read()
  requireSuccess(first.error, 'Read concurrent Consegna outcome')
  const record = first.data
  if (record.status !== 'done' || record.worked_minutes !== 35 || record.total_price !== 71
    || record.consegna_completed_by !== deliveryId || !record.completed_at || !record.consegna_completed_at
    || Date.parse(record.closed_at) !== Math.max(Date.parse(record.completed_at), Date.parse(record.consegna_completed_at))) {
    throw new Error('Concurrent activities did not produce a single consistent order closure.')
  }
  const retry = await transition('consegna', deliveryId)
  requireSuccess(retry.error, 'Retry the completed Consegna')
  const second = await read()
  requireSuccess(second.error, 'Read the Consegna retry outcome')
  if (JSON.stringify(first.data) !== JSON.stringify(second.data)) throw new Error('Retry changed recorded activities.')
  process.stdout.write('[Consegna E2E] Concurrent completion and retry preserved both timestamps and the original price.\n')
}

function requirePermissionDenied(error, label) {
  if (!error || error.code !== '42501') {
    throw new Error(`${label}: expected PostgreSQL 42501.`)
  }
}

async function verifyDirectDataApiColumnBarrier(localStatus, fixture) {
  process.stdout.write('[Sensitive smoke] Verify direct Data API column barrier for five roles\n')

  for (const role of roleNames) {
    const user = fixture.users.get(role)
    const client = createClient(localStatus.apiUrl, localStatus.publishableKey, {
      auth: { autoRefreshToken: false, detectSessionInUrl: false, persistSession: false },
    })
    const { error: signInError } = await client.auth.signInWithPassword({
      email: user.email,
      password: user.password,
    })
    requireSuccess(signInError, `Direct Data API sign-in for ${role}`)

    let result = await client
      .from('profiles')
      .select('id, full_name, role, created_at')
      .eq('id', user.id)
      .single()
    requireSuccess(result.error, `${role} safe profile columns`)

    result = await client
      .from('properties')
      .select('id, name, client_type, address')
      .eq('id', fixture.propertyId)
      .single()
    requireSuccess(result.error, `${role} safe property columns`)

    result = await client
      .from('service_orders')
      .select('id, status, pricing_mode, property:properties(id, name)')
      .eq('id', fixture.orderId)
      .single()
    requireSuccess(result.error, `${role} safe relational service-order columns`)

    result = await client
      .from('profiles')
      .select('email, phone, birth_date, nationality, address, hourly_rate, monthly_salary, overtime_rate')
      .eq('id', user.id)
    requirePermissionDenied(result.error, `${role} restricted profile columns`)

    result = await client
      .from('properties')
      .select('base_price, extra_per_person, avg_cleaning_hours')
      .eq('id', fixture.propertyId)
    requirePermissionDenied(result.error, `${role} restricted property columns`)

    result = await client
      .from('service_orders')
      .select('total_price, extra_services_description, extra_services_price, consegna_fee')
      .eq('id', fixture.orderId)
    requirePermissionDenied(result.error, `${role} restricted service-order columns`)

    result = await client.from('service_orders').select('*').eq('id', fixture.orderId)
    requirePermissionDenied(result.error, `${role} wildcard service-order read`)

    if (role === 'cliente') {
      result = await client.from('service_orders').select('id').in('id', [
        fixture.clientDeliveryOnlyOrderId,
        fixture.clientOldOpenOrderId,
        fixture.clientTodayOpenOrderId,
        fixture.unassignedOrderId,
      ])
      requireSuccess(result.error, 'Customer direct Data API order visibility')
      if (result.data.length !== 1 || result.data[0].id !== fixture.clientTodayOpenOrderId) {
        throw new Error('The customer Data API must return only the assigned order for Rome today.')
      }
    }

    if (role === 'admin') {
      result = await client
        .from('profiles')
        .update({ hourly_rate: 0 })
        .eq('id', user.id)
      requireSuccess(result.error, 'Admin restricted profile update remains allowed')

      result = await client
        .from('properties')
        .update({ base_price: 731.25, extra_per_person: 19.75, avg_cleaning_hours: 6.75 })
        .eq('id', fixture.propertyId)
      requireSuccess(result.error, 'Admin restricted property update remains allowed')
    }

    if (role === 'admin' || role === 'secretaria') {
      result = await client
        .from('service_orders')
        .update({
          total_price: 812.5,
          extra_services_description: 'Synthetic local-only extra',
          extra_services_price: 63.25,
          consegna_fee: 10,
        })
        .eq('id', fixture.orderId)
      requireSuccess(result.error, `${role} restricted service-order update remains allowed`)
    }

    await client.auth.signOut({ scope: 'local' })
    process.stdout.write(`[Sensitive smoke] ${role} direct Data API barrier: PASS\n`)
  }

  const privilegedClient = createClient(localStatus.apiUrl, localStatus.secretKey, {
    auth: { autoRefreshToken: false, detectSessionInUrl: false, persistSession: false },
  })
  const [profiles, properties, orders] = await Promise.all([
    privilegedClient.from('profiles').select('email, hourly_rate').limit(1),
    privilegedClient.from('properties').select('base_price, avg_cleaning_hours').eq('id', fixture.propertyId),
    privilegedClient.from('service_orders').select('total_price, extra_services_price, consegna_fee').eq('id', fixture.orderId),
  ])
  requireSuccess(profiles.error, 'Privileged profile adapter source')
  requireSuccess(properties.error, 'Privileged property adapter source')
  requireSuccess(orders.error, 'Privileged service-order adapter source')
  process.stdout.write('[Sensitive smoke] Privileged adapter sources: PASS\n')
}

async function verifyLocalAuthPrerequisites(localStatus, fixture) {
  process.stdout.write('[Sensitive smoke] Verify direct local Auth and lockout storage\n')
  const publicClient = createClient(localStatus.apiUrl, localStatus.publishableKey, {
    auth: { autoRefreshToken: false, detectSessionInUrl: false, persistSession: false },
  })
  const adminUser = fixture.users.get('admin')
  const { data: sessionData, error: signInError } = await publicClient.auth.signInWithPassword({
    email: adminUser.email,
    password: adminUser.password,
  })
  requireSuccess(signInError, 'Direct synthetic sign-in')
  if (!sessionData.user) throw new Error('Direct synthetic sign-in returned no user.')
  const { data: profile, error: profileError } = await publicClient
    .from('profiles')
    .select('role')
    .eq('id', sessionData.user.id)
    .single()
  requireSuccess(profileError, 'Read trusted synthetic profile')
  if (profile.role !== 'admin') throw new Error('Direct synthetic sign-in returned the wrong role.')
  await publicClient.auth.signOut({ scope: 'local' })

  const privilegedClient = createClient(localStatus.apiUrl, localStatus.secretKey, {
    auth: { autoRefreshToken: false, detectSessionInUrl: false, persistSession: false },
  })
  const { error: lockoutError } = await privilegedClient
    .from('auth_login_attempts')
    .select('email_key')
    .eq('email_key', '0'.repeat(64))
    .limit(1)
  requireSuccess(lockoutError, 'Read local login lockout store')
  process.stdout.write('[Sensitive smoke] Local Auth prerequisites: PASS\n')
}

async function waitForApp(processHandle) {
  const deadline = Date.now() + 60_000
  while (Date.now() < deadline) {
    if (processHandle.exitCode !== null) throw new Error('Next.js smoke server exited before becoming ready.')
    try {
      const response = await fetch(`${appOrigin}/login`, { redirect: 'manual' })
      if (response.status === 200) return
    } catch {
      // Server is still starting.
    }
    await new Promise(resolvePromise => setTimeout(resolvePromise, 500))
  }
  throw new Error('Next.js smoke server did not become ready in time.')
}

function appEnvironment(localStatus, publicApiUrl = localStatus.apiUrl) {
  const appEnvironment = {
    ...childEnvironment,
    HOSTNAME: '127.0.0.1',
    PORT: String(appPort),
    NEXT_PUBLIC_SUPABASE_URL: publicApiUrl,
    NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY: localStatus.publishableKey,
    SUPABASE_SECRET_KEY: localStatus.secretKey,
    SUPABASE_SERVICE_ROLE_KEY: localStatus.secretKey,
    LOGIN_LOCKOUT_SECRET: randomBytes(32).toString('base64url'),
    SENSITIVE_DATA_SMOKE: '1',
    SENTRY_DSN: '',
    NEXT_PUBLIC_SENTRY_DSN: '',
    SENTRY_ENVIRONMENT: 'local-sensitive-smoke',
    SENTRY_AUTH_TOKEN: '',
    SENTRY_RELEASE: '',
    SOURCE_COMMIT: spawnSync('git', ['rev-parse', 'HEAD'], { cwd: repositoryRoot, encoding: 'utf8', windowsHide: true }).stdout.trim(),
    GITHUB_SHA: '',
    VERCEL_GIT_COMMIT_SHA: '',
    NODE_EXTRA_CA_CERTS: process.env.PHOTO_TEST_CA ?? '',
  }
  return appEnvironment
}

async function buildIsolatedApp(environment) {
  process.stdout.write('[Sensitive smoke] Build production application with local endpoints only\n')
  const child = spawn(appNode, [nextEntrypoint, 'build'], {
    cwd: repositoryRoot, env: environment, stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true,
  })
  let output = ''
  const collect = chunk => { output = `${output}${chunk}`.slice(-40_000) }
  child.stdout.on('data', collect)
  child.stderr.on('data', collect)
  const status = await new Promise((yes, no) => { child.once('error', no); child.once('exit', yes) })
  if (output) process.stdout.write(`${redact(output)}\n`)
  if (status !== 0) throw new Error('Isolated production build failed.')
  await cp(join(repositoryRoot, '.next', 'static'), join(repositoryRoot, '.next', 'standalone', '.next', 'static'), { recursive: true })
  await cp(join(repositoryRoot, 'public'), join(repositoryRoot, '.next', 'standalone', 'public'), { recursive: true })
}

function startApp(environment) {
  const processHandle = spawn(appNode, [join(repositoryRoot, '.next', 'standalone', 'server.js')], {
    cwd: repositoryRoot,
    env: environment,
    stdio: ['ignore', 'pipe', 'pipe'],
    windowsHide: true,
  })
  let bufferedOutput = ''
  const collect = chunk => {
    bufferedOutput = `${bufferedOutput}${chunk}`.slice(-20_000)
  }
  processHandle.stdout.on('data', collect)
  processHandle.stderr.on('data', collect)
  processHandle.safeOutput = () => redact(bufferedOutput)
  return processHandle
}

function updateCookieJar(cookieJar, response) {
  for (const cookie of response.headers.getSetCookie()) {
    const [pair] = cookie.split(';', 1)
    const separator = pair.indexOf('=')
    if (separator > 0) cookieJar.set(pair.slice(0, separator), pair.slice(separator + 1))
  }
}

function cookieHeader(cookieJar) {
  return [...cookieJar].map(([name, value]) => `${name}=${value}`).join('; ')
}

async function login(user) {
  const cookieJar = new Map()
  const response = await fetch(`${appOrigin}/api/auth/login`, {
    method: 'POST',
    redirect: 'manual',
    headers: {
      'Content-Type': 'application/json',
      Origin: appOrigin,
    },
    body: JSON.stringify({ email: user.email, password: user.password }),
  })
  updateCookieJar(cookieJar, response)
  const payload = await response.json().catch(() => null)
  if (response.status !== 200) {
    const reason = payload && typeof payload.error === 'string' ? ` (${payload.error})` : ''
    throw new Error(`Synthetic login failed with HTTP ${response.status}${reason}.`)
  }
  if (payload.success !== true) throw new Error('Synthetic login did not report success.')
  return cookieJar
}

async function requestWithSession(cookieJar, path) {
  const response = await fetch(`${appOrigin}${path}`, {
    redirect: 'manual',
    headers: { Cookie: cookieHeader(cookieJar) },
  })
  updateCookieJar(cookieJar, response)
  return { body: await response.text(), response }
}

function assertStatus(result, expected, label) {
  if (result.response.status !== expected) {
    throw new Error(`${label}: expected HTTP ${expected}, received ${result.response.status}.`)
  }
}

function assertContains(body, marker, label) {
  if (!body.includes(marker)) throw new Error(`${label}: expected marker was absent.`)
}

function assertNotContains(body, marker, label) {
  if (body.includes(marker)) throw new Error(`${label}: sensitive marker was exposed.`)
}

function assertRedirect(result, expectedPath, label) {
  if (![303, 307, 308].includes(result.response.status)) {
    throw new Error(`${label}: expected redirect, received HTTP ${result.response.status}.`)
  }
  const location = result.response.headers.get('location')
  if (!location || new URL(location, appOrigin).pathname !== expectedPath) {
    throw new Error(`${label}: redirected to an unexpected path.`)
  }
}

async function smokeRole(role, user, today) {
  const session = await login(user)
  const serviceOrders = await requestWithSession(session, '/service-orders')
  assertStatus(serviceOrders, 200, `${role} service-orders`)
  assertContains(serviceOrders.body, sensitiveMarkers.propertyName, `${role} visible order`)
  assertContains(serviceOrders.body, sensitiveMarkers.avgHours, `${role} authorized operational estimate`)

  const properties = await requestWithSession(session, '/properties')
  assertStatus(properties, 200, `${role} properties`)
  assertContains(properties.body, sensitiveMarkers.propertyName, `${role} visible property`)

  if (role === 'admin') {
    assertContains(properties.body, sensitiveMarkers.basePrice, 'admin property price')
    const employees = await requestWithSession(session, '/employees')
    assertStatus(employees, 200, 'admin employees')
    assertContains(employees.body, sensitiveMarkers.employeeRate, 'admin employee compensation')

    const newOrder = await requestWithSession(session, '/service-orders/new')
    assertStatus(newOrder, 200, 'admin new order')
    assertContains(newOrder.body, sensitiveMarkers.avgHours, 'admin order estimate')
    assertContains(newOrder.body, sensitiveMarkers.basePrice, 'admin order base price')

    const dashboard = await requestWithSession(session, '/dashboard')
    assertStatus(dashboard, 200, 'admin dashboard')

    const payable = await requestWithSession(session, '/statements/payable')
    assertStatus(payable, 200, 'admin payable screen')
    const receivable = await requestWithSession(session, '/statements/receivable')
    assertStatus(receivable, 200, 'admin receivable screen')

    const payableCsv = await requestWithSession(
      session,
      `/api/export/payable?start=${today}&end=${today}`,
    )
    assertStatus(payableCsv, 200, 'admin payable CSV')
    assertContains(payableCsv.body, sensitiveMarkers.propertyName, 'admin payable CSV property')
    const receivableCsv = await requestWithSession(
      session,
      `/api/export/receivable?start=${today}&end=${today}`,
    )
    assertStatus(receivableCsv, 200, 'admin receivable CSV')
    assertContains(receivableCsv.body, sensitiveMarkers.propertyName, 'admin receivable CSV property')
    assertContains(receivableCsv.body, sensitiveMarkers.orderTotal, 'admin receivable CSV total')
  } else {
    assertNotContains(properties.body, sensitiveMarkers.basePrice, `${role} property price`)
    assertNotContains(serviceOrders.body, sensitiveMarkers.orderTotal, `${role} order total`)
    assertNotContains(serviceOrders.body, sensitiveMarkers.employeeRate, `${role} employee compensation`)

    const employees = await requestWithSession(session, '/employees')
    assertRedirect(employees, '/service-orders', `${role} employees guard`)
    const dashboard = await requestWithSession(session, '/dashboard')
    assertRedirect(dashboard, '/service-orders', `${role} dashboard guard`)

    const payableCsv = await requestWithSession(
      session,
      `/api/export/payable?start=${today}&end=${today}`,
    )
    assertStatus(payableCsv, 403, `${role} payable CSV guard`)
    const receivableCsv = await requestWithSession(
      session,
      `/api/export/receivable?start=${today}&end=${today}`,
    )
    assertStatus(receivableCsv, 403, `${role} receivable CSV guard`)

    const newOrder = await requestWithSession(session, '/service-orders/new')
    if (role === 'secretaria') {
      assertStatus(newOrder, 200, 'secretaria new order')
      assertContains(newOrder.body, sensitiveMarkers.avgHours, 'secretaria order estimate')
      assertNotContains(newOrder.body, sensitiveMarkers.basePrice, 'secretaria order base price')
    } else {
      assertRedirect(newOrder, '/service-orders', `${role} new order guard`)
    }
  }

  process.stdout.write(`[Sensitive smoke] ${role}: PASS\n`)
}

async function runCriticalE2E(fixture, localStatus, consegna, collaboratorPlanning) {
  process.stdout.write('\n[Critical E2E] Run Playwright against the isolated application\n')
  const fixturePayload = {
    boundaryEndProperty: e2eMarkers.boundaryEndProperty,
    boundaryOutsideProperty: e2eMarkers.boundaryOutsideProperty,
    clientDeliveryOnlyNote: e2eMarkers.clientDeliveryOnlyNote,
    clientDeliveryOnlyOrderId: fixture.clientDeliveryOnlyOrderId,
    clientOldOpenNote: e2eMarkers.clientOldOpenNote,
    clientOldOpenOrderId: fixture.clientOldOpenOrderId,
    clientTodayOpenNote: e2eMarkers.clientTodayOpenNote,
    clientTodayOpenOrderId: fixture.clientTodayOpenOrderId,
    createNote: e2eMarkers.createNote,
    editNote: e2eMarkers.editNote,
    foreignOrderId: fixture.foreignOrderId,
    orderId: fixture.orderId,
    propertyId: fixture.propertyId,
    propertyName: sensitiveMarkers.propertyName,
    photoOrderId: fixture.photoOrderId,
    photoProperty: e2eMarkers.photoProperty,
    today: fixture.today,
    nextDay: fixture.nextDay,
    unassignedOrderId: fixture.unassignedOrderId,
    consegna,
    collaboratorPlanning,
    users: Object.fromEntries(
      [...fixture.users].map(([role, user]) => [role, { email: user.email, password: user.password }]),
    ),
  }
  const encodedFixture = Buffer.from(JSON.stringify(fixturePayload), 'utf8').toString('base64url')
  const processHandle = spawn(
    process.execPath,
    [playwrightEntrypoint, 'test', '--config', 'playwright.config.ts'],
    {
      cwd: repositoryRoot,
      env: {
        ...childEnvironment,
        E2E_BASE_URL: appOrigin,
        E2E_FIXTURE_B64: encodedFixture,
        E2E_SUPABASE_URL: localStatus.apiUrl,
        E2E_SUPABASE_PUBLISHABLE_KEY: localStatus.publishableKey,
      },
      stdio: ['ignore', 'pipe', 'pipe'],
      windowsHide: true,
    },
  )
  let bufferedOutput = ''
  const collect = chunk => {
    bufferedOutput = `${bufferedOutput}${chunk}`.slice(-(5 * 1024 * 1024))
  }
  processHandle.stdout.on('data', collect)
  processHandle.stderr.on('data', collect)
  const status = await new Promise((resolvePromise, rejectPromise) => {
    processHandle.once('error', rejectPromise)
    processHandle.once('exit', resolvePromise)
  })
  const output = redact(bufferedOutput).trim()
  if (output) process.stdout.write(`${output}\n`)
  if (status !== 0) {
    throw new Error(`Critical E2E failed with exit code ${status ?? 'unknown'}.`)
  }
}

async function verifyCriticalE2EEffects(localStatus, fixture) {
  const adminClient = createClient(localStatus.apiUrl, localStatus.secretKey, {
    auth: { autoRefreshToken: false, detectSessionInUrl: false, persistSession: false },
  })

  let result = await adminClient
    .from('service_orders')
    .select('id')
    .eq('property_id', fixture.propertyId)
    .eq('cleaning_notes', e2eMarkers.createNote)
    .maybeSingle()
  requireSuccess(result.error, 'Verify browser-created service order')
  if (!result.data) throw new Error('Browser-created service order was not persisted.')

  result = await adminClient
    .from('service_orders')
    .select('cleaning_notes')
    .eq('id', fixture.orderId)
    .single()
  requireSuccess(result.error, 'Verify browser-edited service order')
  if (result.data.cleaning_notes !== e2eMarkers.editNote) {
    throw new Error('Browser-edited service order did not preserve the expected note.')
  }

  result = await adminClient
    .from('auth_login_attempts')
    .select('failed_count, locked_until')
    .gte('failed_count', 4)
  requireSuccess(result.error, 'Verify browser login lockout state')
  if (result.data.length !== 1 || !result.data[0].locked_until) {
    throw new Error('Browser login lockout did not create exactly one locked synthetic identity.')
  }

  process.stdout.write('[Critical E2E] Persisted create/edit effects and lockout state: PASS\n')

  const photos = await adminClient.from('service_order_photos')
    .select('id, phase, status, display_path, thumbnail_path')
  requireSuccess(photos.error, 'Inspect isolated photo lifecycle effects')
  if (photos.data.length !== 9 || photos.data.some(photo => photo.status !== 'ready')) {
    throw new Error('Photo E2E left unexpected metadata or a pending reservation.')
  }
  for (const phase of ['before', 'after']) {
    const prefix = `${fixture.photoOrderId}/cycle-1/${phase}`
    const folders = await adminClient.storage.from('service-order-photos').list(prefix)
    requireSuccess(folders.error, 'Inspect isolated phase objects')
    const expected = photos.data.filter(photo => photo.phase === phase)
    if (folders.data.length !== expected.length) throw new Error('Photo E2E left an orphaned object folder.')
    for (const photo of expected) {
      const objects = await adminClient.storage.from('service-order-photos').list(`${prefix}/${photo.id}`)
      requireSuccess(objects.error, 'Inspect isolated photo variants')
      const names = objects.data.map(object => object.name).sort()
      const expectedNames = [basename(photo.display_path), basename(photo.thumbnail_path)].sort()
      if (JSON.stringify(names) !== JSON.stringify(expectedNames)) throw new Error('Photo E2E left missing or extra variants.')
    }
  }
  process.stdout.write('[Photo E2E] Nine ready photos, exact variant pairs, no pending rows or orphan folders: PASS\n')
}

async function main() {
  const runBrowserE2E = process.argv.includes('--e2e')
  const mobile = process.argv.includes('--mobile-photos')
  if (mobile && runBrowserE2E) throw new Error('Run automated E2E and interactive mobile tests separately.')
  const { projectId, temporaryRoot: workdir } = await prepareDisposableProject()
  let stackStarted = false
  let appProcess = null
  let mobileGateway = null

  try {
    executeCli('Start isolated local stack', [
      '--workdir', workdir,
      'start',
      '--exclude', 'studio,mailpit,realtime,imgproxy,edge-runtime,logflare,vector,supavisor',
    ])
    stackStarted = true
    executeCli('Rebuild disposable database from migration baseline', [
      '--workdir', workdir, 'db', 'reset', '--local', '--no-seed',
    ])
    const migrationList = executeCli('Verify local migration history', [
      '--workdir', workdir, 'migration', 'list', '--local',
    ])
    const migrationOutput = `${migrationList.stdout ?? ''}${migrationList.stderr ?? ''}`
    for (const expectedVersion of ['20260818031745', '20260819030134', '20261217003610']) {
      if (!migrationOutput.includes(expectedVersion)) {
        throw new Error(`Local migration history omitted ${expectedVersion}.`)
      }
    }

    const localStatus = readLocalStatus(workdir)
    const fixture = await createSyntheticFixtures(localStatus)
    await verifyLocalAuthPrerequisites(localStatus, fixture)
    await verifyDirectDataApiColumnBarrier(localStatus, fixture)
    let stopMobile
    const mobileStopped = new Promise(resolvePromise => { stopMobile = resolvePromise })
    if (mobile) {
      mobileGateway = await startLocalPhotoMobile({
        host: process.env.PHOTO_TEST_HOST, localStatus, fixture, appPort, onStop: stopMobile,
      })
    }
    const environment = appEnvironment(localStatus, mobileGateway?.publicApiUrl)
    await buildIsolatedApp(environment)
    appProcess = startApp(environment)
    await waitForApp(appProcess)

    if (mobile) {
      process.stdout.write('[Photo mobile] READY: local application and disposable database are running.\n')
      process.once('SIGINT', stopMobile)
      process.once('SIGTERM', stopMobile)
      await mobileStopped
      return
    }

    for (const role of roleNames) {
      await smokeRole(role, fixture.users.get(role), fixture.today)
    }
    if (runBrowserE2E) {
      const consegna = await createConsegnaFixtures(localStatus, fixture)
      executeCli('Enable Consegna only on the disposable test database', [
        '--workdir', workdir, 'db', 'query', '--local',
        'UPDATE private.service_order_consegna_settings SET enabled = true WHERE singleton',
      ])
      const collaboratorPlanning = await createCollaboratorPlanningFixtures(localStatus, fixture)
      await runCriticalE2E(fixture, localStatus, consegna, collaboratorPlanning)
      await verifyCriticalE2EEffects(localStatus, fixture)
      await verifyConcurrentConsegna(localStatus, fixture)
    }
    process.stdout.write('\nSensitive-data authenticated smoke passed for all five roles.\n')
  } catch (error) {
    if (appProcess?.safeOutput) process.stderr.write(`${appProcess.safeOutput()}\n`)
    throw error
  } finally {
    if (mobileGateway) await mobileGateway.close()
    if (appProcess && appProcess.exitCode === null) {
      appProcess.kill('SIGTERM')
      await new Promise(resolvePromise => appProcess.once('exit', resolvePromise))
    }
    if (stackStarted) {
      executeCli('Stop and delete only the isolated local stack', [
        '--workdir', workdir, 'stop', '--no-backup',
      ], { allowFailure: true })
    }
    await removeDisposableProject(workdir)
    process.stdout.write(`[Sensitive smoke] Isolated project ${projectId.replace(/\d+/g, '#')} removed.\n`)
  }
}

main().catch(error => {
  const safeError = redact(error instanceof Error ? `${error.name}: ${error.message}` : String(error))
  process.stderr.write(`[Sensitive smoke] ERROR ${JSON.stringify(safeError)}\n`)
  process.exitCode = 1
})
