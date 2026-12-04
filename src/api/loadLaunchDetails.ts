import type { LaunchMission } from "../data/types"
import { pruneMapLimit, runCoalesced, type CoalescedEntry } from "./coalesce"
import {
  DASHBOARD_CACHE_DURATION,
  isValidLaunchMission,
} from "./dashboardShared"
import { HttpError } from "./exceptionHandlers"
import { fetchApiJson } from "./http"
import { findCachedLaunchById } from "./loadDashboardData"
import { INVALID_RESPONSE_MESSAGE } from "./parsers"

interface LaunchDetailsSnapshot {
  savedAt: number
  data: LaunchMission
}

const MAX_CACHE_ENTRIES = 50

const detailsCache = new Map<string, LaunchDetailsSnapshot>()
const inFlight = new Map<string, CoalescedEntry<LaunchMission | null>>()

function getCachedLaunchDetails(
  id: string,
  now: Date,
): LaunchMission | null {
  const normalizedId = id.trim().toLowerCase()
  const nowMs = now.getTime()

  for (const [key, entry] of detailsCache) {
    const age = nowMs - entry.savedAt
    if (age < 0 || age >= DASHBOARD_CACHE_DURATION) {
      detailsCache.delete(key)
    }
  }

  const cached = detailsCache.get(normalizedId)
  if (cached) {
    return cached.data
  }

  const fromDashboard = findCachedLaunchById(normalizedId, now)
  if (fromDashboard) {
    detailsCache.set(normalizedId, { savedAt: nowMs, data: fromDashboard })
    pruneMapLimit(detailsCache, MAX_CACHE_ENTRIES)
    return fromDashboard
  }

  return null
}

export async function loadLaunchDetails(
  id: string,
  signal: AbortSignal,
): Promise<LaunchMission | null> {
  signal.throwIfAborted()

  const normalizedId = id.trim().toLowerCase()
  const cached = getCachedLaunchDetails(normalizedId, new Date())
  if (cached !== null) {
    return cached
  }

  return await runCoalesced(
    inFlight,
    normalizedId,
    signal,
    async (requestSignal) => {
      const cachedInsideFlight = getCachedLaunchDetails(normalizedId, new Date())
      if (cachedInsideFlight !== null) {
        return cachedInsideFlight
      }

      try {
        const raw = await fetchApiJson(
          `/api/launch?id=${encodeURIComponent(normalizedId)}`,
          requestSignal,
        )
        requestSignal.throwIfAborted()

        if (!isValidLaunchMission(raw)) {
          throw new Error(INVALID_RESPONSE_MESSAGE)
        }

        detailsCache.delete(normalizedId)
        detailsCache.set(normalizedId, { savedAt: Date.now(), data: raw })
        pruneMapLimit(detailsCache, MAX_CACHE_ENTRIES)

        return raw
      } catch (error) {
        if (error instanceof HttpError && error.status === 404) {
          return null
        }

        throw error
      }
    },
  )
}
