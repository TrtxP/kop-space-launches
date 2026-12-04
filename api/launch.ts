import { RateLimitError } from "../src/api/exceptionHandlers.js"
import { fetchLaunchById } from "../src/api/launches.js"
import type { LaunchMission } from "../src/data/types.js"
import {
  createErrorResponse,
  createRateLimitResponse,
  pruneMapLimit,
  runCoalesced,
  type CoalescedEntry,
} from "./_cache.js"

interface LaunchSnapshot {
  savedAt: number
  data: LaunchMission | null
}

const UUID_PATTERN =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
const LAUNCH_CACHE_DURATION = 10 * 60 * 1000
const MAX_CACHE_ENTRIES = 100
const REQUEST_TIMEOUT_MS = 25_000

const memoryCache = new Map<string, LaunchSnapshot>()
const inFlight = new Map<string, CoalescedEntry<LaunchMission | null>>()

function getFreshLaunch(id: string, nowMs: number): LaunchSnapshot | null {
  const entry = memoryCache.get(id)
  if (!entry) return null
  const age = nowMs - entry.savedAt
  if (age < 0 || age >= LAUNCH_CACHE_DURATION) {
    memoryCache.delete(id)
    return null
  }
  return entry
}

export async function GET(request: Request): Promise<Response> {
  const id = new URL(request.url).searchParams.get("id")?.trim() ?? ""

  if (!UUID_PATTERN.test(id)) {
    return createErrorResponse(400, "Некоректний ідентифікатор запуску.")
  }

  const normalizedId = id.toLowerCase()
  const nowMs = Date.now()
  const cached = getFreshLaunch(normalizedId, nowMs)

  if (cached) {
    if (cached.data === null) {
      return createErrorResponse(404, "Запуск не знайдено.")
    }

    return Response.json(cached.data, {
      headers: {
        "Cache-Control": "public, max-age=0, must-revalidate",
        "Vercel-CDN-Cache-Control":
          "public, s-maxage=600, stale-while-revalidate=300, stale-if-error=3600",
      },
    })
  }

  try {
    const launch = await runCoalesced(
      inFlight,
      normalizedId,
      request.signal,
      async (signal) => {
        const result = await fetchLaunchById(normalizedId, signal)
        if (result !== null) {
          memoryCache.delete(normalizedId)
          memoryCache.set(normalizedId, { savedAt: Date.now(), data: result })
          pruneMapLimit(memoryCache, MAX_CACHE_ENTRIES)
        }
        return result
      },
      REQUEST_TIMEOUT_MS,
    )

    if (launch === null) {
      return createErrorResponse(404, "Запуск не знайдено.")
    }

    return Response.json(launch, {
      headers: {
        "Cache-Control": "public, max-age=0, must-revalidate",
        "Vercel-CDN-Cache-Control":
          "public, s-maxage=600, stale-while-revalidate=300, stale-if-error=3600",
      },
    })
  } catch (error) {
    if (error instanceof RateLimitError) {
      return createRateLimitResponse(error)
    }

    console.error("Launch details loading failed:", error)
    return createErrorResponse(502, "Не вдалося завантажити деталі запуску.")
  }
}
