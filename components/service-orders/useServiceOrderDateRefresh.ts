'use client'

import { useEffect, useTransition } from 'react'
import { useRouter } from 'next/navigation'
import { getRomeDateOnly, nextRomeCivilDay, romeCivilDateToUtcStart } from '@/lib/utils/date-rome'

export function useServiceOrderDateRefresh(romeDate: string | null, refreshAtMidnight: boolean) {
  const router = useRouter()
  const [isRefreshing, startTransition] = useTransition()

  useEffect(() => {
    if (!romeDate) return

    const refreshIfDateChanged = () => {
      if (getRomeDateOnly() !== romeDate) startTransition(() => router.refresh())
    }
    const refreshWhenVisible = () => {
      if (document.visibilityState === 'visible') refreshIfDateChanged()
    }

    let midnightTimer: number | undefined
    if (refreshAtMidnight) {
      const midnight = Date.parse(romeCivilDateToUtcStart(nextRomeCivilDay(romeDate)))
      midnightTimer = window.setTimeout(refreshIfDateChanged, Math.max(0, midnight - Date.now()))
    }

    window.addEventListener('focus', refreshIfDateChanged)
    document.addEventListener('visibilitychange', refreshWhenVisible)
    return () => {
      window.clearTimeout(midnightTimer)
      window.removeEventListener('focus', refreshIfDateChanged)
      document.removeEventListener('visibilitychange', refreshWhenVisible)
    }
  }, [refreshAtMidnight, romeDate, router])

  return isRefreshing
}
