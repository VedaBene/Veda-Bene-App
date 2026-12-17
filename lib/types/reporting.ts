import type { PricingMode } from '@/lib/types/database'

export type PayableRow = {
  employee_id: string
  full_name: string
  os_count: number
  total_hours: number
  hourly_rate: number | null
  monthly_salary: number | null
  total_amount: number | null
}

export type EmployeeOption = {
  id: string
  full_name: string
}

export type ClientOption = {
  id: string
  name: string
}

export type ReceivablePendingReason =
  | 'missing_property_base_price'
  | 'missing_total_price'
  | 'invalid_financial_data'

export type ReceivableSectionMode = PricingMode | 'solo_consegna'

type ReceivableOrderBase = {
  section: ReceivableSectionMode
  orderId: string
  orderNumber: number
  cleaningDate: string
  propertyName: string
  clientName: string
  occupancy: {
    guests: number | null
    doubleBeds: number
    singleBeds: number
    sofaBeds: number
    bathrooms: number
    bidets: number
    cribs: number
  }
  currentBasePrice: number | null
  // Included only when the CSV route requests notes.
  cleaningNotes?: string | null
  completionNotes?: string | null
  cleaningStaffNames?: string[]
  consegnaStaffName?: string | null
  extraDescription: string | null
}

export type ReceivableOrderRow = ReceivableOrderBase & (
  | {
      financialStatus: 'complete'
      pendingReason: null
      consideredAmount: number
      extraAmount: number
      consegnaFee: number
      totalPrice: number
    }
  | {
      financialStatus: 'pending'
      pendingReason: ReceivablePendingReason
      consideredAmount: number | null
      extraAmount: number | null
      consegnaFee: number | null
      totalPrice: number | null
    }
)

export type ReceivableSection = {
  mode: ReceivableSectionMode
  rows: ReceivableOrderRow[]
  orderCount: number
  completeOrderCount: number
  pendingCount: number
  consideredTotal: number
  extraTotal: number
  consegnaTotal: number
  sectionTotal: number
}

export type ReceivableReport = {
  period: {
    startDate: string
    endDate: string
  }
  standard: ReceivableSection
  ripasso: ReceivableSection
  outLongStay: ReceivableSection
  soloConsegna?: ReceivableSection
  orderCount: number
  completeOrderCount: number
  pendingCount: number
  grandTotal: number
}

export type PayableDetailRow = {
  employee_id: string
  employee_name: string
  order_id: string
  order_number: number
  completed_at: string | null
  property_name: string
  hours: number
  hourly_rate: number | null
  monthly_salary: number | null
  os_total: number | null
}
