import { useEffect, useState } from "react"
import { RateLimitError } from "../api/exceptionHandlers"

interface UseFetchOptions<T> {
    loader: (signal: AbortSignal) => Promise<T>
    initialData?: T | null
    enabled?: boolean
    rateLimitRetry?: 'auto' | 'manual'
}

interface UseFetchResult<T> {
    data: T | null
    loading: boolean
    error: string | null
    retry: () => void
    canRetry: boolean
}

interface FetchState<T> {
    loader: (signal: AbortSignal) => Promise<T>
    data: T | null
    loading: boolean
    settled: boolean
    error: string | null
    retryAt: number | null
    manualRetryRequired: boolean
}

export function useFetch<T>({ loader, initialData = null, enabled = true, rateLimitRetry = 'manual' }: UseFetchOptions<T>): UseFetchResult<T> {
    const [state, setState] = useState<FetchState<T>>(() => ({
        loader,
        data: initialData,
        loading: enabled && initialData === null,
        settled: false,
        error: null,
        retryAt: null,
        manualRetryRequired: false,
    }))
    const [reloadKey, setReloadKey] = useState(0)

    const isCurrentLoader = state.loader === loader
    const data = isCurrentLoader ? state.data : initialData
    const error = isCurrentLoader ? state.error : null
    const retryAt = isCurrentLoader ? state.retryAt : null
    const manualRetryRequired = isCurrentLoader ? state.manualRetryRequired : false
    const settled = isCurrentLoader ? state.settled : false
    const loading = enabled && (
        isCurrentLoader
            ? state.loading || (!settled && data === null && error === null)
            : data === null
    )

    const waitingForManualRetry = rateLimitRetry === 'manual' && manualRetryRequired

    useEffect(() => {
        if (!enabled || retryAt !== null || waitingForManualRetry) return

        const controller = new AbortController()

        Promise.resolve()
            .then(() => {
                controller.signal.throwIfAborted()

                setState(prev => ({
                    loader,
                    data: prev.loader === loader ? prev.data : initialData,
                    loading: true,
                    settled: prev.loader === loader ? prev.settled : false,
                    error: null,
                    retryAt: null,
                    manualRetryRequired: false,
                }))

                return loader(controller.signal)
            })
            .then(result => {
                if (controller.signal.aborted) return

                setState({
                    loader,
                    data: result,
                    loading: false,
                    settled: true,
                    error: null,
                    retryAt: null,
                    manualRetryRequired: false,
                })
            })
            .catch((reason: unknown) => {
                if (controller.signal.aborted) return

                controller.abort()

                if (reason instanceof RateLimitError) {
                    const retryTime = new Date(reason.retryAt).toLocaleTimeString('uk-UA')

                    const message = rateLimitRetry === 'auto'
                        ? reason.message + ' Автоматична повторна спроба після ' + retryTime + '.'
                        : reason.message + ' Повторіть після ' + retryTime + '.'

                    setState(prev => ({
                        loader,
                        data: prev.loader === loader ? prev.data : initialData,
                        loading: false,
                        settled: true,
                        error: message,
                        retryAt: reason.retryAt,
                        manualRetryRequired: rateLimitRetry === 'manual',
                    }))

                    return
                }

                setState(prev => ({
                    loader,
                    data: prev.loader === loader ? prev.data : initialData,
                    loading: false,
                    settled: true,
                    error: reason instanceof Error ? reason.message : 'Невідома помилка завантаження.',
                    retryAt: null,
                    manualRetryRequired: false,
                }))
            })
        return () => controller.abort()
    }, [loader, initialData, enabled, reloadKey, rateLimitRetry, retryAt, waitingForManualRetry])

    useEffect(() => {
        if (retryAt === null) return

        const timeoutId = window.setTimeout(() => {
            setState(prev => {
                if (prev.loader !== loader || prev.retryAt !== retryAt) {
                    return prev
                }

                if (rateLimitRetry === 'auto') {
                    return {
                        ...prev,
                        retryAt: null,
                        loading: true,
                        error: null,
                    }
                }

                return {
                    ...prev,
                    retryAt: null,
                }
            })
        }, Math.max(0, retryAt - Date.now()))

        return () => window.clearTimeout(timeoutId)
    }, [retryAt, loader, rateLimitRetry])

    const canRetry = enabled && !loading && retryAt === null && error !== null

    const retry = () => {
        if (!canRetry) return

        setState(prev => ({
            loader,
            data: prev.loader === loader ? prev.data : initialData,
            loading: true,
            settled: prev.loader === loader ? prev.settled : false,
            error: null,
            retryAt: null,
            manualRetryRequired: false,
        }))
        setReloadKey(key => key + 1)
    }

    return { data, loading, error, retry, canRetry }
}
