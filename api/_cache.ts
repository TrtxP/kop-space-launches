import { RateLimitError } from "../src/api/exceptionHandlers.js"
export {
  pruneMapLimit,
  runCoalesced,
  type CoalescedEntry,
} from "../src/api/coalesce.js"

export const NO_STORE_HEADERS: Record<string, string> = {
  "Cache-Control": "no-store",
  "Vercel-CDN-Cache-Control": "no-store",
}

export function createRateLimitResponse(error: RateLimitError): Response {
  const retryAfter = Math.max(1, Math.ceil((error.retryAt - Date.now()) / 1000))

  return Response.json(
    { message: error.message },
    {
      status: 429,
      headers: {
        ...NO_STORE_HEADERS,
        "Retry-After": String(retryAfter),
      },
    },
  )
}

export function createErrorResponse(status: number, message: string): Response {
  return Response.json(
    { message },
    {
      status,
      headers: NO_STORE_HEADERS,
    },
  )
}
