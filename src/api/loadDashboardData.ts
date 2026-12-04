import type { DashboardData, LaunchMission, LaunchQuery } from "../data/types"
import { pruneMapLimit, runCoalesced, type CoalescedEntry } from "./coalesce"
import {
  DASHBOARD_CACHE_DURATION,
  getDashboardCacheKey,
  isFreshDashboardData,
  isValidDashboardData,
  sortLaunchesByNet,
} from "./dashboardShared"
import { fetchApiJson } from "./http"
import { INVALID_RESPONSE_MESSAGE, isRecord } from "./parsers"

export { getDashboardCacheKey }

interface DashboardSnapshot {
  key: string
  savedAt: number
  data: DashboardData
}

const STORAGE_KEY = "launch-dashboard:v2"
const MAX_MEMORY_CACHE_ENTRIES = 25
const MAX_PERSISTED_SNAPSHOTS = 4

// Зберігає результати різних фільтрів у поточній вкладці.
const cache = new Map<string, DashboardSnapshot>()
const inFlight = new Map<string, CoalescedEntry<DashboardData>>()

function isFresh(snapshot: unknown, now: Date): snapshot is DashboardSnapshot {
  return (
    isRecord(snapshot) &&
    typeof snapshot.key === "string" &&
    isFreshDashboardData(
      snapshot.data,
      snapshot.savedAt,
      now,
      DASHBOARD_CACHE_DURATION,
    )
  )
}

function pruneStaleMemoryEntries(now: Date): void {
  for (const [cachedKey, snapshot] of cache) {
    if (!isFresh(snapshot, now)) {
      cache.delete(cachedKey)
    }
  }
}

function readPersistedSnapshots(now: Date): DashboardSnapshot[] {
  if (typeof window === "undefined") return []

  try {
    const raw = window.localStorage.getItem(STORAGE_KEY)
    if (!raw) return []

    const parsed: unknown = JSON.parse(raw)
    const candidates = Array.isArray(parsed) ? parsed : [parsed]

    return candidates.filter((entry): entry is DashboardSnapshot =>
      isFresh(entry, now),
    )
  } catch {
    return []
  }
}

function persistSnapshots(now: Date, latest: DashboardSnapshot): void {
  if (typeof window === "undefined") return

  const defaultKeys = new Set([
    getDashboardCacheKey(now, { search: "", agencyId: "", ordering: "-net" }),
    getDashboardCacheKey(now, { search: "", agencyId: "", ordering: "net" }),
  ])

  const ordered = [...cache.values()].filter((entry) => isFresh(entry, now))
  const defaultEntries = ordered.filter((entry) => defaultKeys.has(entry.key))
  const filteredEntries = ordered
    .filter((entry) => !defaultKeys.has(entry.key))
    .slice(-(MAX_PERSISTED_SNAPSHOTS - defaultEntries.length))

  const toSave = [...defaultEntries, ...filteredEntries].slice(
    -MAX_PERSISTED_SNAPSHOTS,
  )

  try {
    window.localStorage.setItem(STORAGE_KEY, JSON.stringify(toSave))
  } catch {
    try {
      window.localStorage.setItem(STORAGE_KEY, JSON.stringify([latest]))
    } catch {
      // Помилка сховища не перешкоджає показу даних.
    }
  }
}

function saveMemorySnapshot(snapshot: DashboardSnapshot): void {
  cache.delete(snapshot.key)
  cache.set(snapshot.key, snapshot)
  pruneMapLimit(cache, MAX_MEMORY_CACHE_ENTRIES)
}

function deriveOppositeOrdering(
  now: Date,
  query: LaunchQuery,
  exactKey: string,
): DashboardData | null {
  const oppositeOrdering: LaunchQuery["ordering"] =
    query.ordering === "net" ? "-net" : "net"
  const oppositeKey = getDashboardCacheKey(now, {
    ...query,
    ordering: oppositeOrdering,
  })

  const opposite = cache.get(oppositeKey)
  if (!opposite || !isFresh(opposite, now)) return null

  const derivedData: DashboardData = {
    ...opposite.data,
    launches: sortLaunchesByNet(opposite.data.launches, query.ordering),
  }

  saveMemorySnapshot({
    key: exactKey,
    savedAt: opposite.savedAt,
    data: derivedData,
  })

  return derivedData
}

export function getCachedDashboardData(
  now: Date,
  query: LaunchQuery,
): DashboardData | null {
  const normalizedQuery: LaunchQuery = {
    search: query.search.trim(),
    agencyId: query.agencyId,
    ordering: query.ordering,
  }
  const key = getDashboardCacheKey(now, normalizedQuery)

  pruneStaleMemoryEntries(now)

  const memorySnapshot = cache.get(key)
  if (memorySnapshot) {
    return memorySnapshot.data
  }

  const derivedFromMemory = deriveOppositeOrdering(now, normalizedQuery, key)
  if (derivedFromMemory) {
    return derivedFromMemory
  }

  const persisted = readPersistedSnapshots(now)
  if (persisted.length === 0) return null

  // Відновлюємо свіжі записи у пам’яті після перезавантаження.
  for (const snapshot of persisted) {
    if (!cache.has(snapshot.key)) {
      saveMemorySnapshot(snapshot)
    }
  }

  const restored = cache.get(key)
  if (restored) {
    return restored.data
  }

  return deriveOppositeOrdering(now, normalizedQuery, key)
}

export function findCachedLaunchById(
  id: string,
  now: Date = new Date(),
): LaunchMission | null {
  const normalizedId = id.trim().toLowerCase()
  if (!normalizedId) return null

  pruneStaleMemoryEntries(now)

  if (cache.size === 0) {
    for (const snapshot of readPersistedSnapshots(now)) {
      saveMemorySnapshot(snapshot)
    }
  }

  for (const snapshot of cache.values()) {
    if (
      snapshot.data.nextLaunch &&
      snapshot.data.nextLaunch.id.toLowerCase() === normalizedId
    ) {
      return snapshot.data.nextLaunch
    }

    const match = snapshot.data.launches.find(
      (mission) => mission.id.toLowerCase() === normalizedId,
    )
    if (match) {
      return match
    }
  }

  return null
}

export async function loadDashboardData(
  signal: AbortSignal,
  now: Date,
  query: LaunchQuery,
): Promise<DashboardData> {
  signal.throwIfAborted()

  const normalizedQuery: LaunchQuery = {
    search: query.search.trim(),
    agencyId: query.agencyId,
    ordering: query.ordering,
  }

  const cached = getCachedDashboardData(now, normalizedQuery)

  // Актуальний кеш — жодних повторних запитів до API.
  if (cached !== null) {
    return cached
  }

  const key = getDashboardCacheKey(now, normalizedQuery)

  return await runCoalesced(inFlight, key, signal, async (requestSignal) => {
    const cachedInsideFlight = getCachedDashboardData(now, normalizedQuery)
    if (cachedInsideFlight !== null) {
      return cachedInsideFlight
    }

    const params = new URLSearchParams({
      year: String(now.getUTCFullYear()),
      ordering: normalizedQuery.ordering,
    })

    if (normalizedQuery.search) {
      params.set("search", normalizedQuery.search)
    }

    if (normalizedQuery.agencyId) {
      params.set("agencyId", normalizedQuery.agencyId)
    }

    const raw = await fetchApiJson(`/api/dashboard?${params}`, requestSignal)
    requestSignal.throwIfAborted()

    if (!isValidDashboardData(raw) || raw.year !== now.getUTCFullYear()) {
      throw new Error(INVALID_RESPONSE_MESSAGE)
    }

    const snapshot: DashboardSnapshot = {
      key,
      savedAt: now.getTime(),
      data: raw,
    }

    saveMemorySnapshot(snapshot)
    persistSnapshots(now, snapshot)

    return raw
  })
}
