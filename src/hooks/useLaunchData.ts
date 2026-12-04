import { useCallback, useMemo } from "react"
import type { DashboardData, LaunchQuery } from "../data/types"
import {
  getCachedDashboardData,
  getDashboardCacheKey,
  loadDashboardData,
} from "../api/loadDashboardData"
import { useFetch } from "./useFetch"

interface LoadedDashboard {
  key: string
  data: DashboardData
}

export function useLaunchData(query: LaunchQuery) {
  const search = query.search.trim()
  const { agencyId, ordering } = query

  const now = new Date()
  const renderYear = now.getUTCFullYear()

  const key = getDashboardCacheKey(now, {
    search,
    agencyId,
    ordering,
  })

  // Потрібно для показу кешу вже на першому рендері,
  // до запуску ефекту всередині useFetch.
  const initialData = useMemo<LoadedDashboard | null>(() => {
    const data = getCachedDashboardData(new Date(), {
      search,
      agencyId,
      ordering,
    })

    return data === null ? null : { key, data }
  }, [key, search, agencyId, ordering])

  const loader = useCallback(
    async (signal: AbortSignal): Promise<LoadedDashboard> => {
      const fetchNow = new Date()
      const normalizedQuery: LaunchQuery = { search, agencyId, ordering }
      const effectiveNow =
        fetchNow.getUTCFullYear() >= renderYear
          ? fetchNow
          : new Date(Date.UTC(renderYear, 0, 1))
      const data = await loadDashboardData(
        signal,
        effectiveNow,
        normalizedQuery,
      )

      return {
        key: getDashboardCacheKey(effectiveNow, normalizedQuery),
        data,
      }
    },
    [renderYear, search, agencyId, ordering],
  )

  const result = useFetch<LoadedDashboard>({
    loader,
    initialData,
    rateLimitRetry: "auto",
  })

  // useFetch зберігає попередній результат у стані.
  // Перевірка ключа не дозволяє показати його
  // під новими фільтрами.
  const current =
    result.data?.key === key
      ? result.data
      : initialData

  const data = current?.data ?? null

  return {
    data,

    loading:
      data === null &&
      (result.loading || result.error === null),

    error: data === null ? result.error : null,
    refreshError: data !== null ? result.error : null,
    refreshing: result.loading,

    retry: result.retry,
    canRetry: result.canRetry,
  }
}
