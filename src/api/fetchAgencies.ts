import type { AgencyOption } from "../data/types.js"
import { fetchJson } from "./http.js"
import { API_BASE } from "./launches.js"
import { INVALID_RESPONSE_MESSAGE, parseAgencyPage } from "./parsers.js"

export async function fetchAgencyOptions(
  signal: AbortSignal,
): Promise<AgencyOption[]> {
  signal.throwIfAborted()

  const params = new URLSearchParams({
    mode: "list",
    limit: "100",
    ordering: "name",
  })

  const agenciesById = new Map<string, AgencyOption>()
  const visitedUrls = new Set<string>()
  let url: string | null = `${API_BASE}/agencies/?${params}`

  while (url !== null) {
    if (visitedUrls.has(url)) throw new Error(INVALID_RESPONSE_MESSAGE)
    visitedUrls.add(url)

    const page = parseAgencyPage(await fetchJson(url, signal), API_BASE)
    for (const agency of page.results) {
      if (!agenciesById.has(agency.id)) agenciesById.set(agency.id, agency)
    }
    url = page.next
  }

  signal.throwIfAborted()

  return [...agenciesById.values()].sort(
    (a, b) => a.name.localeCompare(b.name, "uk") || Number(a.id) - Number(b.id),
  )
}
