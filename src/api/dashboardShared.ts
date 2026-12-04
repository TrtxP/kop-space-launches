import type { DashboardData, LaunchMission, LaunchQuery } from "../data/types.js"
import { isRecord } from "./parsers.js"

export const DASHBOARD_CACHE_DURATION = 10 * 60 * 1000

export function getDashboardCacheKey(
  now: Date,
  query: LaunchQuery,
): string {
  return JSON.stringify([
    now.getUTCFullYear(),
    query.search.trim(),
    query.agencyId,
    query.ordering,
  ])
}

export function sortLaunchesByNet(
  launches: readonly LaunchMission[],
  ordering: LaunchQuery["ordering"],
): LaunchMission[] {
  const direction = ordering === "net" ? 1 : -1

  return [...launches].sort((a, b) => {
    const timeA = a.net ? Date.parse(a.net) : Number.NaN
    const timeB = b.net ? Date.parse(b.net) : Number.NaN
    const validA = Number.isFinite(timeA)
    const validB = Number.isFinite(timeB)

    if (validA && validB && timeA !== timeB) {
      return (timeA - timeB) * direction
    }

    if (validA !== validB) {
      return validA ? -1 : 1
    }

    return a.id.localeCompare(b.id)
  })
}

export function isValidLaunchMission(raw: unknown): raw is LaunchMission {
  return (
    isRecord(raw) &&
    typeof raw.id === "string" &&
    typeof raw.name === "string" &&
    typeof raw.agency === "string" &&
    typeof raw.agencyId === "string" &&
    (raw.rocket === null || typeof raw.rocket === "string") &&
    (raw.pad === null || typeof raw.pad === "string") &&
    (raw.status === null || typeof raw.status === "string") &&
    (raw.statusId === null || typeof raw.statusId === "number") &&
    (raw.net === null || typeof raw.net === "string") &&
    typeof raw.isDateTentative === "boolean" &&
    (raw.orbitName === null || typeof raw.orbitName === "string") &&
    (raw.orbitAbbrev === null || typeof raw.orbitAbbrev === "string") &&
    (raw.celestialBody === null || typeof raw.celestialBody === "string")
  )
}

export function isValidDashboardData(raw: unknown): raw is DashboardData {
  return (
    isRecord(raw) &&
    typeof raw.year === "number" &&
    Number.isInteger(raw.year) &&
    Array.isArray(raw.launches) &&
    raw.launches.every(isValidLaunchMission) &&
    (raw.nextLaunch === null || isValidLaunchMission(raw.nextLaunch))
  )
}

export function isFreshDashboardData(
  data: unknown,
  savedAt: unknown,
  now: Date,
  ttlMs: number = DASHBOARD_CACHE_DURATION,
): data is DashboardData {
  if (typeof savedAt !== "number" || !Number.isFinite(savedAt)) {
    return false
  }

  const age = now.getTime() - savedAt

  if (
    !Number.isFinite(age) ||
    age < 0 ||
    age >= ttlMs ||
    !isValidDashboardData(data) ||
    data.year !== now.getUTCFullYear()
  ) {
    return false
  }

  const nextDate = data.nextLaunch?.net

  return (
    nextDate == null ||
    (typeof nextDate === "string" && Date.parse(nextDate) > now.getTime())
  )
}
