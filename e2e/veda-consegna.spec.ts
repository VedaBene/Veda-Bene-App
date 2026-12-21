import { expect, test, type Browser, type Page } from '@playwright/test'
import { createClient } from '@supabase/supabase-js'

type Order = { id: string; order_number: number }
type Role = 'admin' | 'secretaria' | 'limpeza' | 'consegna' | 'cliente'
type Credentials = { email: string; password: string }
const fixture = JSON.parse(Buffer.from(process.env.E2E_FIXTURE_B64!, 'base64url').toString('utf8')) as {
  today: string
  nextDay: string
  users: Record<Role, Credentials>
  consegna: { mixed: Order; samePerson: Order; soloProperty: string }
  collaboratorPlanning: {
    date: string
    followingDate: string
    mixedOrderNumbers: number[]
    soloOrderNumber: number
    otherCollaboratorOrder: number
    cleaningOnlyOrder: number
    deliveryNote: string
  }
}

async function signIn(browser: Browser, role: Role) {
  const context = await browser.newContext({ baseURL: process.env.E2E_BASE_URL })
  const page = await context.newPage()
  await page.goto('/login')
  await page.getByLabel('Email').fill(fixture.users[role].email)
  await page.getByLabel('Password').fill(fixture.users[role].password)
  await page.getByRole('button', { name: 'Accedi', exact: true }).click()
  await expect(page).toHaveURL(/\/service-orders$/)
  return { context, page }
}

async function fetchCSV(page: Page, kind: 'receivable' | 'payable') {
  const response = await page.request.get(`/api/export/${kind}?start=${fixture.today}&end=${fixture.today}`)
  expect(response.status()).toBe(200)
  return response.text()
}

function findOrderInCsv(csv: string, number: number) {
  return csv.split('\n').slice(1).find(line => line.split(',', 3)[2] === String(number))
}

async function dashboardTotals(page: Page) {
  await page.goto('/dashboard')
  const revenue = await page.getByText('Receita do Mês', { exact: true }).locator('..').locator('p').nth(1).innerText()
  const hours = await page.getByText('Horas Trabalhadas', { exact: true }).locator('..').locator('p').nth(1).innerText()
  return { revenue: Number(revenue.replace('€', '').trim()), hours }
}

async function confirmCleaning(page: Page, action: 'Avvia Pulizia' | 'Completa Pulizia') {
  await page.getByRole('button', { name: action, exact: true }).click()
  await page.getByRole('button', { name: 'Conferma', exact: true }).click()
  await expect(page.getByRole('heading', { name: action, exact: true })).toHaveCount(0)
}

test('filters by a cleaner assigned to delivery and prints Solo Consegna by its scheduled date', async ({ browser }) => {
  const { context, page } = await signIn(browser, 'secretaria')
  const cleaner = 'Sensitive Smoke limpeza'
  const delivery = 'Sensitive Smoke consegna'
  const cleanerNote = 'Portare il kit di benvenuto'
  const deliveryNote = 'Lasciare le chiavi alla portineria'
  try {
    for (const [assignee, note] of [[cleaner, cleanerNote], [delivery, deliveryNote]]) {
      await page.goto('/service-orders/new')
      await page.getByRole('combobox').first().selectOption({ label: fixture.consegna.soloProperty })
      await page.getByRole('checkbox', { name: 'Solo Consegna' }).check()
      await page.getByLabel('Data Consegna').fill(fixture.nextDay)
      await page.getByRole('combobox', { name: 'Responsabile Consegna' }).selectOption({ label: assignee })
      await page.getByRole('button', { name: '4. Note sulla Pulizia' }).click()
      await page.getByPlaceholder('Indicazioni del cliente, punti di attenzione, richieste speciali di pulizia…').fill(note)
      await page.getByRole('button', { name: 'Crea O.L.' }).click()
      await expect(page).toHaveURL(/\/service-orders$/)
    }

    const deliveryFilter = page.getByRole('combobox', { name: 'Responsabile Consegna' })
    await expect(deliveryFilter.getByRole('option', { name: cleaner, exact: true })).toHaveCount(1)
    await expect(deliveryFilter.getByRole('option', { name: delivery, exact: true })).toHaveCount(1)
    await deliveryFilter.selectOption({ label: cleaner })
    await page.getByLabel('Data programmata dal').fill(fixture.nextDay)
    await page.getByLabel('Data programmata al').fill(fixture.nextDay)
    const reportButton = page.getByRole('button', { name: 'Programmazione (PDF)', exact: true })
    await expect(reportButton).toBeEnabled()
    await expect(page).toHaveURL(/consegnaStaffId=/)
    await expect(page).toHaveURL(new RegExp(`startDate=${fixture.nextDay}.*endDate=${fixture.nextDay}`))

    const popupPromise = page.waitForEvent('popup')
    await reportButton.click()
    const popup = await popupPromise
    await expect(popup.getByRole('columnheader', { name: 'Data programmata' })).toBeVisible()
    const row = popup.getByRole('row').filter({ hasText: cleanerNote })
    await expect(row).toHaveCount(1)
    await expect(row).toContainText(fixture.consegna.soloProperty)
    await expect(row).toContainText('Solo Consegna')
    await expect(row).toContainText(cleaner)
    await expect(row.getByRole('cell').nth(2)).toHaveText(fixture.nextDay.split('-').reverse().join('/'))
    await expect(row.getByRole('cell').nth(3)).toHaveText('—')
    await expect(popup.locator('body')).not.toContainText(deliveryNote)
    await popup.close()

    await page.getByLabel('Filtra per data di check-in').fill(fixture.nextDay)
    const checkinPopupPromise = page.waitForEvent('popup')
    await page.getByRole('button', { name: 'Report Check-in (PDF)', exact: true }).click()
    const checkinPopup = await checkinPopupPromise
    await expect(checkinPopup.getByRole('heading', { name: 'Veda Bene — Report Check-in' })).toBeVisible()
    await expect(checkinPopup.locator('body')).not.toContainText(cleanerNote)
    await checkinPopup.close()
  } finally {
    await context.close()
  }
})

test('prints Joe’s 22 December Planning with every assigned order exactly once', async ({ browser }) => {
  const { context, page } = await signIn(browser, 'secretaria')
  const planning = fixture.collaboratorPlanning
  const collaborator = page.getByRole('combobox', { name: 'Collaboratore', exact: true })
  const report = page.getByRole('button', { name: 'Programmazione (PDF)', exact: true })
  const listedOrder = (orderNumber: number) => page.getByRole('cell', { name: `#${orderNumber}`, exact: true })
  const expectedNumbers = [...planning.mixedOrderNumbers, planning.soloOrderNumber]

  try {
    await collaborator.selectOption({ label: 'Joe' })
    await page.getByLabel('Data programmata dal').fill(planning.date)
    await page.getByLabel('Data programmata al').fill(planning.date)
    await expect(report).toBeEnabled()
    await expect(page).toHaveURL(/collaboratorId=/)
    for (const number of expectedNumbers) {
      await expect(listedOrder(number)).toHaveCount(1)
    }
    await expect(listedOrder(planning.otherCollaboratorOrder)).toHaveCount(0)
    await expect(listedOrder(planning.cleaningOnlyOrder)).toHaveCount(0)

    const popupPromise = page.waitForEvent('popup')
    await report.click()
    const popup = await popupPromise
    const printedOrders = popup.locator('table').first().locator('tbody tr')
    await expect(printedOrders).toHaveCount(expectedNumbers.length)
    for (const number of expectedNumbers) {
      await expect(printedOrders.getByRole('cell', { name: `#${number}`, exact: true })).toHaveCount(1)
    }
    const solferino = printedOrders.filter({
      has: popup.getByRole('cell', { name: `#${planning.soloOrderNumber}`, exact: true }),
    })
    await expect(solferino).toContainText('Solferino')
    await expect(solferino).toContainText('Solo Consegna')
    await expect(solferino).toContainText('Joe')
    await expect(solferino).toContainText('22/12/2026')
    await expect(solferino).toContainText('17:15')
    await expect(solferino).toContainText(planning.deliveryNote)
    await expect(printedOrders.getByRole('cell', { name: /^(?=.*Joe)(?=.*Sensitive Smoke limpeza).+$/ })).toHaveCount(1)
    await popup.close()

    await page.getByLabel('Data programmata al').fill(planning.followingDate)
    await expect(listedOrder(planning.cleaningOnlyOrder)).toHaveCount(1)
    await expect(report).toBeEnabled()
    await page.reload()
    await expect(collaborator.locator('option:checked')).toHaveText('Joe')
    await expect(listedOrder(planning.cleaningOnlyOrder)).toHaveCount(1)
    await page.getByRole('button', { name: 'Cancella', exact: true }).click()
    await expect(page).not.toHaveURL(/collaboratorId=/)
    await expect(collaborator).toHaveValue('')
  } finally {
    await context.close()
  }
})

test('Solo Consegna exports the notes and extra description on a ten euro delivery', async ({ browser }) => {
  const office = await signIn(browser, 'secretaria')
  const delivery = await signIn(browser, 'consegna')
  const admin = await signIn(browser, 'admin')
  const notesTitle = '4. Note sulla Pulizia'
  const notesPlaceholder = 'Indicazioni del cliente, punti di attenzione, richieste speciali di pulizia…'
  const originalNote = 'Suonare al citofono'
  const updatedNote = 'Suonare al citofono della portineria'
  const extrasTitle = '5. Servizi Extra'
  const originalExtra = 'Consegnare asciugamani'
  const updatedExtra = 'Consegnare asciugamani, 2 set'
  const officeExtrasToggle = office.page.getByRole('button', { name: extrasTitle, exact: true })
  const officeExtraDescription = office.page.getByRole('textbox', { name: 'Descrizione dei servizi', exact: true })
  const pricingMode = office.page.getByText('Modalità di Prezzo', { exact: true })
  const manualExtra = office.page.getByText('Valore extra manuale (€)', { exact: true })
  try {
    const before = await dashboardTotals(admin.page)
    await office.page.goto('/service-orders/new')
    await office.page.getByRole('combobox').first().selectOption({ label: fixture.consegna.soloProperty })
    await officeExtrasToggle.click()
    await expect(pricingMode).toBeVisible()
    await office.page.getByRole('button', { name: /^Ripasso/ }).click()
    await manualExtra.locator('..').getByRole('spinbutton').fill('25')
    await office.page.getByRole('checkbox', { name: 'Solo Consegna' }).check()
    await expect(officeExtraDescription).toBeEditable()
    await expect(pricingMode).toHaveCount(0)
    await expect(manualExtra).toHaveCount(0)
    await officeExtraDescription.fill(originalExtra)
    await expect(office.page.getByText('Responsabile Pulizia', { exact: true })).toHaveCount(0)
    await office.page.getByRole('button', { name: 'Crea O.L.' }).click()
    await expect(office.page.getByText('Solo Consegna richiede una data e un addetto alla consegna.')).toBeVisible()
    await office.page.getByLabel('Data Consegna').fill(fixture.today)
    await office.page.getByRole('combobox', { name: 'Responsabile Consegna' })
      .selectOption({ label: 'Sensitive Smoke consegna' })
    const officeNotesToggle = office.page.getByRole('button', { name: notesTitle, exact: true })
    await expect(officeNotesToggle).toBeVisible()
    await officeNotesToggle.click()
    const officeNotes = office.page.getByPlaceholder(notesPlaceholder)
    await officeNotes.fill(originalNote)
    await office.page.getByRole('button', { name: 'Crea O.L.' }).click()
    await expect(office.page).toHaveURL(/\/service-orders$/)

    await delivery.page.reload()
    const row = delivery.page.getByRole('row').filter({ hasText: fixture.consegna.soloProperty })
    await expect(row).toHaveCount(1)
    await expect(row).toContainText(originalNote)
    await expect(row.getByRole('button', { name: 'Avvia' })).toHaveCount(0)
    const href = (await row.getByRole('link', { name: 'Vedi' }).getAttribute('href'))!
    await expect(row.getByRole('button', { name: 'Completa consegna' })).toBeVisible()

    await office.page.goto(href)
    await officeNotesToggle.click()
    await officeExtrasToggle.click()
    await expect(officeNotes).toHaveValue(originalNote)
    await expect(officeExtraDescription).toHaveValue(originalExtra)
    await officeNotes.clear()
    await officeExtraDescription.clear()
    await office.page.getByRole('button', { name: 'Salva Modifiche' }).click()
    await expect(office.page.getByText('O.L. salvato con successo.')).toBeVisible()
    await office.page.reload()
    await officeNotesToggle.click()
    await officeExtrasToggle.click()
    await expect(officeNotes).toHaveValue('')
    await expect(officeExtraDescription).toHaveValue('')
    await officeNotes.fill(updatedNote)
    await officeExtraDescription.fill(updatedExtra)
    await office.page.getByRole('button', { name: 'Salva Modifiche' }).click()
    await expect(office.page.getByText('O.L. salvato con successo.')).toBeVisible()

    await delivery.page.goto(href)
    const deliveryNotesToggle = delivery.page.getByRole('button', { name: notesTitle, exact: true })
    const deliveryNotes = delivery.page.getByPlaceholder(notesPlaceholder)
    await expect(delivery.page.getByRole('button', { name: extrasTitle, exact: true })).toHaveCount(0)
    await deliveryNotesToggle.click()
    await expect(deliveryNotes).toHaveValue(updatedNote)
    await expect(deliveryNotes).toBeDisabled()

    await admin.page.goto('/service-orders')
    const adminRow = admin.page.getByRole('row').filter({ hasText: fixture.consegna.soloProperty })
    await adminRow.getByRole('button', { name: 'Completa consegna' }).click()
    await expect(adminRow.getByText('Completato', { exact: true })).toBeVisible()
    await delivery.page.goto(href)
    await expect(delivery.page.locator('time[datetime]')).toBeVisible()
    await deliveryNotesToggle.click()
    await expect(deliveryNotes).toHaveValue(updatedNote)

    const csv = await fetchCSV(admin.page, 'receivable')
    const records = csv.split('\n')
    expect(records[0]).toContain('Immobile,Responsável pela limpeza,Responsável pela CONSEGNA,Status Preço')
    expect(records[0]).toMatch(/,Descrizione servizio extra,Valore servizio extra,Consegna,Totale OS$/)
    const soloRows = records.filter(line => line.startsWith('Solo Consegna,') && line.includes(fixture.consegna.soloProperty))
    expect(soloRows).toHaveLength(1)
    expect(soloRows[0]).toContain(`,${fixture.consegna.soloProperty},,Sensitive Smoke consegna,CALCULADO,`)
    expect(soloRows[0]).toContain(updatedNote)
    expect(soloRows[0]).toContain(`,"${updatedExtra}",0,10,10`)
    expect(await fetchCSV(admin.page, 'payable')).not.toContain(fixture.consegna.soloProperty)
    const after = await dashboardTotals(admin.page)
    expect(after.revenue - before.revenue).toBeCloseTo(10, 2)
    expect(after.hours).toBe(before.hours)
  } finally {
    await Promise.all([office.context.close(), delivery.context.close(), admin.context.close()])
  }
})

test('the secretary closes a mixed order with yellow pending state, protected timestamp and existing CSV attribution', async ({ browser }) => {
  const order = fixture.consegna.mixed
  const path = `/service-orders/${order.id}`
  const cleaner = await signIn(browser, 'limpeza')
  const delivery = await signIn(browser, 'consegna')
  const office = await signIn(browser, 'secretaria')
  const admin = await signIn(browser, 'admin')
  const customer = await signIn(browser, 'cliente')
  try {
    await cleaner.page.goto(path)
    await confirmCleaning(cleaner.page, 'Avvia Pulizia')
    await confirmCleaning(cleaner.page, 'Completa Pulizia')
    await expect(cleaner.page.getByText('Consegna da completare')).toBeVisible()
    await expect(cleaner.page.getByRole('button', { name: 'Completa consegna' })).toHaveCount(0)
    await expect(cleaner.page.getByText('Tempo totale:', { exact: false })).toBeVisible()
    await expect(cleaner.page.getByRole('button', { name: 'Completa Pulizia' })).toHaveCount(0)
    await expect(cleaner.page.getByText('In corso da')).toHaveCount(0)
    await office.page.goto(path)
    const pending = office.page.getByRole('button', { name: 'Completa consegna' })
    await expect(pending).toBeVisible()
    await expect(pending).toHaveClass(/bg-warning-bg/)
    const payableBefore = findOrderInCsv(await fetchCSV(admin.page, 'payable'), order.order_number)
    expect(payableBefore).toBeDefined()
    expect(findOrderInCsv(await fetchCSV(admin.page, 'receivable'), order.order_number)).toBeUndefined()

    await delivery.page.goto(path)
    await expect(delivery.page.getByRole('button', { name: 'Avvia Pulizia' })).toHaveCount(0)
    await expect(delivery.page.getByRole('button', { name: 'Completa consegna' })).toHaveClass(/bg-warning-bg/)
    await pending.click()
    const confirmationTime = office.page.locator('time[datetime]')
    await expect(confirmationTime).toBeVisible()
    const timestamp = await confirmationTime.getAttribute('datetime')
    expect(timestamp).toBeTruthy()

    for (const viewer of [delivery, cleaner, admin]) {
      await viewer.page.goto(path)
      await expect(viewer.page.locator('time[datetime]')).toHaveAttribute('datetime', timestamp!)
    }
    await customer.page.goto(path)
    await expect(customer.page.locator('time[datetime]')).toHaveCount(0)
    const response = await customer.page.request.get(path)
    expect(response.status()).toBe(200)
    expect(await response.text()).not.toContain(timestamp)
    const paid = findOrderInCsv(await fetchCSV(admin.page, 'receivable'), order.order_number)
    expect(paid).toMatch(/^Out Long Stay,.*CALCULADO,/)
    expect(paid).toContain(',Sensitive Smoke limpeza,Sensitive Smoke consegna,CALCULADO,')
    expect(findOrderInCsv(await fetchCSV(admin.page, 'payable'), order.order_number)).toBe(payableBefore)
  } finally {
    await Promise.all([cleaner.context.close(), delivery.context.close(), office.context.close(), admin.context.close(), customer.context.close()])
  }
})

test('the same employee sees the two actions side by side on desktop and stacked on a phone', async ({ browser }) => {
  const order = fixture.consegna.samePerson
  const { page, context } = await signIn(browser, 'limpeza')
  try {
    await page.setViewportSize({ width: 1440, height: 950 })
    const row = page.getByRole('row').filter({ hasText: `#${order.order_number}` })
    const desktopConsegna = row.getByRole('button', { name: 'Completa consegna' })
    const desktopCleaning = row.getByRole('button', { name: 'Avvia', exact: true })
    await expect(desktopConsegna).toBeVisible()
    await expect(desktopCleaning).toBeVisible()
    const desktopDeliveryBox = (await desktopConsegna.boundingBox())!
    const desktopCleaningBox = (await desktopCleaning.boundingBox())!
    expect(desktopDeliveryBox.x + desktopDeliveryBox.width).toBeLessThan(desktopCleaningBox.x)
    expect(Math.abs(desktopDeliveryBox.y - desktopCleaningBox.y)).toBeLessThan(12)

    await page.setViewportSize({ width: 390, height: 840 })
    const card = page.locator(`a[href="/service-orders/${order.id}"]`).filter({ visible: true }).locator('..')
    const mobileConsegna = card.getByRole('button', { name: 'Completa consegna' })
    const mobileCleaning = card.getByRole('button', { name: 'Avvia Pulizia' })
    await expect(mobileConsegna).toBeVisible()
    await expect(mobileCleaning).toBeVisible()
    const mobileDeliveryBox = (await mobileConsegna.boundingBox())!
    expect(mobileDeliveryBox.height).toBeGreaterThanOrEqual(44)
    expect(mobileDeliveryBox.y + mobileDeliveryBox.height).toBeLessThan((await mobileCleaning.boundingBox())!.y)

    await mobileConsegna.click()
    await expect(card.getByText('Consegna completata')).toBeVisible()
    await expect(mobileCleaning).toBeVisible()
    await page.goto(`/service-orders/${order.id}`)
    await confirmCleaning(page, 'Avvia Pulizia')
    await confirmCleaning(page, 'Completa Pulizia')
    await expect(page.locator('time[datetime]')).toBeVisible()

    const dataApi = createClient(process.env.E2E_SUPABASE_URL!, process.env.E2E_SUPABASE_PUBLISHABLE_KEY!, {
      auth: { persistSession: false, autoRefreshToken: false },
    })
    const auth = await dataApi.auth.signInWithPassword(fixture.users.limpeza)
    expect(auth.error).toBeNull()
    const result = await dataApi.from('service_orders')
      .select('status, consegna_done').eq('id', order.id).single()
    expect(result.data).toEqual({ status: 'done', consegna_done: true })
    const protectedFields = await dataApi.from('service_orders')
      .select('consegna_completed_at, closed_at').eq('id', order.id).single()
    expect(protectedFields.error?.code).toBe('42501')
  } finally {
    await context.close()
  }
})
