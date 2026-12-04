import { useCallback } from "react"
import { loadLaunchDetails } from "../api/loadLaunchDetails"
import { useFetch } from "./useFetch"
import type { LaunchMission } from "../data/types"

export function useLaunchDetails(id: string) {
    const loader = useCallback(
        (signal: AbortSignal) => loadLaunchDetails(id, signal),
        [id]
    )

    return useFetch<LaunchMission | null>({
        loader,
        rateLimitRetry: 'manual',
    })
}
