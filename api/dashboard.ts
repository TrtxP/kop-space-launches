import {
  fetchLaunchesThisYear,
  fetchNextLaunch,
} from "../src/api/launches.js"
import { RateLimitError } from "../src/api/exceptionHandlers.js"
import {
  DASHBOARD_CACHE_DURATION,
  getDashboardCacheKey,
  isFreshDashboardData,
  sortLaunchesByNet,
} from "../src/api/dashboardShared.js"
import type {
  DashboardData,
  LaunchQuery,
} from "../src/data/types.js"
import {
  createErrorResponse,
  createRateLimitResponse,
  pruneMapLimit,
  runCoalesced,
  type CoalescedEntry,
} from "./_cache.js"

interface ServerDashboardSnapshot {
  savedAt: number
  data: DashboardData
}

const MAX_CACHE_ENTRIES = 50
const REQUEST_TIMEOUT_MS = 55_000

const memoryCache = new Map<string, ServerDashboardSnapshot>()
const inFlight = new Map<string, CoalescedEntry<ServerDashboardSnapshot>>()

function readFreshSnapshot(
  key: string,
  now: Date,
): ServerDashboardSnapshot | null {
  const entry = memoryCache.get(key)
  if (!entry) return null

  if (!isFreshDashboardData(entry.data, entry.savedAt, now, DASHBOARD_CACHE_DURATION)) {
    memoryCache.delete(key)
    return null
  }

  return entry
}

function saveSnapshot(key: string, snapshot: ServerDashboardSnapshot): void {
  memoryCache.delete(key)
  memoryCache.set(key, snapshot)
  pruneMapLimit(memoryCache, MAX_CACHE_ENTRIES)
}

function findDerivedSnapshot(
  now: Date,
  query: LaunchQuery,
): ServerDashboardSnapshot | null {
  const exactKey = getDashboardCacheKey(now, query)
  const exact = readFreshSnapshot(exactKey, now)
  if (exact) return exact

  const oppositeOrdering: LaunchQuery["ordering"] =
    query.ordering === "net" ? "-net" : "net"
  const oppositeKey = getDashboardCacheKey(now, {
    ...query,
    ordering: oppositeOrdering,
  })
  const opposite = readFreshSnapshot(oppositeKey, now)
  if (opposite) {
    const derived: ServerDashboardSnapshot = {
      savedAt: opposite.savedAt,
      data: {
        ...opposite.data,
        launches: sortLaunchesByNet(opposite.data.launches, query.ordering),
      },
    }
    saveSnapshot(exactKey, derived)
    return derived
  }

  return null
}

function findUnfilteredSnapshot(now: Date): ServerDashboardSnapshot | null {
  return (
    readFreshSnapshot(
      getDashboardCacheKey(now, { search: "", agencyId: "", ordering: "-net" }),
      now,
    ) ??
    readFreshSnapshot(
      getDashboardCacheKey(now, { search: "", agencyId: "", ordering: "net" }),
      now,
    )
  )
}

export async function GET(request: Request): Promise<Response> {
  const params = new URL(request.url).searchParams
  const now = new Date()

  const search = (params.get("search") ?? "").trim()
  const agencyId = params.get("agencyId") ?? ""
  const ordering = params.get("ordering") ?? "-net"

  // Рік входить у URL, щоб кеш попереднього року
  // не використовувався після зміни календарного року.
  const year = params.get("year")

  if (
    year !== String(now.getUTCFullYear()) ||
    search.length > 200 ||
    (agencyId !== "" && !/^\d+$/.test(agencyId)) ||
    (ordering !== "net" && ordering !== "-net")
  ) {
    return createErrorResponse(400, "Некоректні параметри запиту.")
  }

  const query: LaunchQuery = {
    search,
    agencyId,
    ordering,
  }

  const cacheKey = getDashboardCacheKey(now, query)

  try {
    for (const [key, entry] of memoryCache) {
      if (!isFreshDashboardData(entry.data, entry.savedAt, now, DASHBOARD_CACHE_DURATION)) {
        memoryCache.delete(key)
      }
    }

    const cached = findDerivedSnapshot(now, query)
    if (cached) {
      return Response.json(cached.data, {
        headers: {
          "Cache-Control": "public, max-age=0, must-revalidate",
          "Vercel-CDN-Cache-Control":
            "public, s-maxage=600, stale-while-revalidate=300, stale-if-error=3600",
        },
      })
    }

    const snapshot = await runCoalesced(
      inFlight,
      cacheKey,
      request.signal,
      async (signal) => {
        const cachedInsideFlight = findDerivedSnapshot(now, query)
        if (cachedInsideFlight) {
          return cachedInsideFlight
        }

        // Якщо повний список запусків року вже є в теплій пам’яті сервера,
        // фільтрація за агенцією не потребує повторного вивантаження сторінок /launches/.
        if (query.search === "" && query.agencyId !== "") {
          const unfiltered = findUnfilteredSnapshot(now)
          if (unfiltered) {
            const launches = sortLaunchesByNet(
              unfiltered.data.launches.filter(
                (mission) => mission.agencyId === query.agencyId,
              ),
              query.ordering,
            )

            const reusableNextLaunch =
              unfiltered.data.nextLaunch === null ||
              unfiltered.data.nextLaunch.agencyId === query.agencyId

            const nextLaunch = reusableNextLaunch
              ? unfiltered.data.nextLaunch
              : await fetchNextLaunch(signal, now, query)

            const derived: ServerDashboardSnapshot = {
              savedAt: reusableNextLaunch ? unfiltered.savedAt : Date.now(),
              data: {
                launches,
                nextLaunch,
                year: now.getUTCFullYear(),
              },
            }

            saveSnapshot(cacheKey, derived)
            return derived
          }
        }

        const [launches, nextLaunch] = await Promise.all([
          fetchLaunchesThisYear(signal, now, query),
          fetchNextLaunch(signal, now, query),
        ])

        const freshSnapshot: ServerDashboardSnapshot = {
          savedAt: Date.now(),
          data: {
            launches,
            nextLaunch,
            year: now.getUTCFullYear(),
          },
        }

        saveSnapshot(cacheKey, freshSnapshot)
        return freshSnapshot
      },
      REQUEST_TIMEOUT_MS,
    )

    return Response.json(snapshot.data, {
      headers: {
        // Браузер перевіряє відповідь через сервер.
        "Cache-Control": "public, max-age=0, must-revalidate",

        // CDN зберігає відповідь 10 хвилин.
        // Наступні 5 хвилин може віддати збережену
        // відповідь і оновити її у фоні,
        // або використати при помилці походження.
        "Vercel-CDN-Cache-Control":
          "public, s-maxage=600, stale-while-revalidate=300, stale-if-error=3600",
      },
    })
  } catch (error) {
    if (error instanceof RateLimitError) {
      return createRateLimitResponse(error)
    }

    console.error("Dashboard loading failed:", error)
    return createErrorResponse(502, "Не вдалося завантажити дані місій.")
  }
}
