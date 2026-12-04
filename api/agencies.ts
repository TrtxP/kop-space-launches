import { RateLimitError } from "../src/api/exceptionHandlers.js"
import { fetchAgencyOptions } from "../src/api/fetchAgencies.js"
import type { AgencyOption } from "../src/data/types.js"
import {
  createErrorResponse,
  createRateLimitResponse,
  runCoalesced,
  type CoalescedEntry,
} from "./_cache.js"

interface AgenciesSnapshot {
  savedAt: number
  data: AgencyOption[]
}

const AGENCIES_CACHE_DURATION = 24 * 60 * 60 * 1000
const REQUEST_TIMEOUT_MS = 55_000
const CACHE_KEY = "agencies"

let cachedAgencies: AgenciesSnapshot | null = null
const inFlight = new Map<string, CoalescedEntry<AgencyOption[]>>()

function isFresh(snapshot: AgenciesSnapshot | null, nowMs: number): snapshot is AgenciesSnapshot {
  if (!snapshot) return false
  const age = nowMs - snapshot.savedAt
  return age >= 0 && age < AGENCIES_CACHE_DURATION
}

export async function GET(request: Request): Promise<Response> {
  const nowMs = Date.now()

  if (isFresh(cachedAgencies, nowMs)) {
    return Response.json(cachedAgencies.data, {
      headers: {
        "Cache-Control": "public, max-age=3600, must-revalidate",
        "Vercel-CDN-Cache-Control":
          "public, s-maxage=86400, stale-while-revalidate=86400, stale-if-error=86400",
      },
    })
  }

  try {
    const agencies = await runCoalesced(
      inFlight,
      CACHE_KEY,
      request.signal,
      async (signal) => {
        const list = await fetchAgencyOptions(signal)
        cachedAgencies = { savedAt: Date.now(), data: list }
        return list
      },
      REQUEST_TIMEOUT_MS,
    )

    return Response.json(agencies, {
      headers: {
        "Cache-Control": "public, max-age=3600, must-revalidate",
        "Vercel-CDN-Cache-Control":
          "public, s-maxage=86400, stale-while-revalidate=86400, stale-if-error=86400",
      },
    })
  } catch (error) {
    if (error instanceof RateLimitError) {
      return createRateLimitResponse(error)
    }

    console.error("Agencies loading failed:", error)
    return createErrorResponse(502, "Не вдалося завантажити список агенцій.")
  }
}
