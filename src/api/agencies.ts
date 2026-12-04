import type { AgencyOption } from "../data/types"
import { runCoalesced, type CoalescedEntry } from "./coalesce"
import { fetchApiJson } from "./http"
import { INVALID_RESPONSE_MESSAGE, isRecord } from "./parsers"

interface AgenciesSnapshot {
  savedAt: number
  data: AgencyOption[]
}

const STORAGE_KEY = "launch-agencies:v1"
const AGENCIES_CACHE_DURATION = 24 * 60 * 60 * 1000

let cachedSnapshot: AgenciesSnapshot | null = null
const inFlight = new Map<string, CoalescedEntry<AgencyOption[]>>()

function isValidAgencyOptionList(raw: unknown): raw is AgencyOption[] {
  return (
    Array.isArray(raw) &&
    raw.every(
      (item) =>
        isRecord(item) &&
        typeof item.id === "string" &&
        item.id !== "" &&
        typeof item.name === "string" &&
        item.name !== "",
    )
  )
}

function isFresh(
  snapshot: unknown,
  nowMs: number,
): snapshot is AgenciesSnapshot {
  if (!isRecord(snapshot)) return false
  if (typeof snapshot.savedAt !== "number" || !Number.isFinite(snapshot.savedAt)) {
    return false
  }
  const age = nowMs - snapshot.savedAt
  return (
    age >= 0 &&
    age < AGENCIES_CACHE_DURATION &&
    isValidAgencyOptionList(snapshot.data)
  )
}

export function getCachedAgencyOptions(): AgencyOption[] | null {
  const nowMs = Date.now()

  if (isFresh(cachedSnapshot, nowMs)) {
    return cachedSnapshot.data
  }

  cachedSnapshot = null

  if (typeof window === "undefined") return null

  try {
    const raw = window.localStorage.getItem(STORAGE_KEY)
    if (!raw) return null

    const parsed: unknown = JSON.parse(raw)
    if (!isFresh(parsed, nowMs)) return null

    cachedSnapshot = parsed
    return parsed.data
  } catch {
    return null
  }
}

export async function loadAgencyOptions(
  signal: AbortSignal,
): Promise<AgencyOption[]> {
  signal.throwIfAborted()

  const cached = getCachedAgencyOptions()
  if (cached !== null) return cached

  return await runCoalesced(
    inFlight,
    "agencies",
    signal,
    async (requestSignal) => {
      const cachedInsideFlight = getCachedAgencyOptions()
      if (cachedInsideFlight !== null) return cachedInsideFlight

      const raw = await fetchApiJson("/api/agencies", requestSignal)
      requestSignal.throwIfAborted()

      if (!isValidAgencyOptionList(raw)) {
        throw new Error(INVALID_RESPONSE_MESSAGE)
      }

      const snapshot: AgenciesSnapshot = {
        savedAt: Date.now(),
        data: raw,
      }

      cachedSnapshot = snapshot

      if (typeof window !== "undefined") {
        try {
          window.localStorage.setItem(STORAGE_KEY, JSON.stringify(snapshot))
        } catch {
          // Помилка сховища не перешкоджає показу довідника агенцій.
        }
      }

      return raw
    },
  )
}
