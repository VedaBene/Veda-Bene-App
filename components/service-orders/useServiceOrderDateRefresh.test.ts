import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { useServiceOrderDateRefresh } from './useServiceOrderDateRefresh'

const { refresh, cleanups } = vi.hoisted(() => ({
  refresh: vi.fn(),
  cleanups: [] as Array<() => void>,
}))

vi.mock('next/navigation', () => ({ useRouter: () => ({ refresh }) }))
vi.mock('react', () => ({
  useTransition: () => [false, (update: () => void) => update()],
  useEffect: (effect: () => (() => void) | undefined) => {
    const cleanup = effect()
    if (cleanup) cleanups.push(cleanup)
  },
}))

describe('refreshing service orders on the Rome date change', () => {
  beforeEach(() => {
    refresh.mockClear()
    vi.useFakeTimers()
    vi.stubGlobal('window', Object.assign(new EventTarget(), { setTimeout, clearTimeout }))
    vi.stubGlobal('document', Object.assign(new EventTarget(), { visibilityState: 'visible' }))
  })

  afterEach(() => {
    for (const cleanup of cleanups.splice(0)) cleanup()
    vi.unstubAllGlobals()
    vi.useRealTimers()
  })

  it.each([
    ['2026-12-16', '2026-12-16T22:59:59.900Z'],
    ['2026-03-29', '2026-03-29T21:59:59.900Z'],
    ['2026-10-25', '2026-10-25T22:59:59.900Z'],
  ])('refreshes at Rome midnight after %s, including DST change days', (romeDate, instant) => {
    vi.setSystemTime(new Date(instant))
    useServiceOrderDateRefresh(romeDate, true)

    vi.advanceTimersByTime(99)
    expect(refresh).not.toHaveBeenCalled()
    vi.advanceTimersByTime(1)
    expect(refresh).toHaveBeenCalledOnce()
  })

  it('refreshes when a customer navigates back to a previous day’s payload', () => {
    vi.setSystemTime(new Date('2026-12-16T23:00:00Z'))
    useServiceOrderDateRefresh('2026-12-16', true)

    vi.advanceTimersByTime(0)
    expect(refresh).toHaveBeenCalledOnce()
  })

  it('keeps the existing focus-based refresh when midnight scheduling is disabled', () => {
    vi.setSystemTime(new Date('2026-12-16T22:59:59.900Z'))
    useServiceOrderDateRefresh('2026-12-16', false)

    window.dispatchEvent(new Event('focus'))
    vi.advanceTimersByTime(100)
    expect(refresh).not.toHaveBeenCalled()
    document.dispatchEvent(new Event('visibilitychange'))
    expect(refresh).toHaveBeenCalledOnce()
  })

  it('cancels the timer and listeners when leaving the route', () => {
    vi.setSystemTime(new Date('2026-12-16T22:59:59.900Z'))
    useServiceOrderDateRefresh('2026-12-16', true)

    cleanups.pop()?.()
    vi.advanceTimersByTime(100)
    window.dispatchEvent(new Event('focus'))
    document.dispatchEvent(new Event('visibilitychange'))
    expect(refresh).not.toHaveBeenCalled()
  })
})
