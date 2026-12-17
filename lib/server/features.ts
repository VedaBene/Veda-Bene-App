import 'server-only'
import type { SupabaseServerClient } from '@/lib/server/data-access/viewer'

export function isCleaningPhotosEnabled(): boolean {
  return process.env.CLEANING_PHOTOS_ENABLED !== 'false'
}

export async function isConsegnaWorkflowEnabled(supabase: SupabaseServerClient): Promise<boolean> {
  const { data, error } = await supabase.rpc('is_service_order_consegna_enabled')
  if (error) throw new Error('Não foi possível consultar a ativação da CONSEGNA.', { cause: error })
  return data === true
}
