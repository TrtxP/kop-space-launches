import { ConnectionError, HttpError, JsonError, RateLimitError } from "./exceptionHandlers.js"

type ProcessEnvGlobal = typeof globalThis & {
    process?: { env?: Record<string, string | undefined> }
}

const LL2_ORIGIN = "https://ll.thespacedevs.com/"

function getServerRequestHeaders(url: string): Record<string, string> | undefined {
    if ("window" in globalThis) {
        return undefined
    }

    const headers: Record<string, string> = {
        Accept: "application/json",
        "User-Agent": "kop-space-launches/1.0",
    }

    const token = (globalThis as ProcessEnvGlobal).process?.env?.LL2_API_TOKEN?.trim()
    if (token && url.startsWith(LL2_ORIGIN)) {
        headers.Authorization = `Token ${token}`
    }

    return headers
}

export async function fetchJson(url: string, signal: AbortSignal): Promise<unknown> {
    let response: Response
    const headers = getServerRequestHeaders(url)

    try {
        response = await fetch(url, headers ? { signal, headers } : { signal })
    } catch (error) {
        if (signal.aborted) throw error
        throw new ConnectionError(error)
    }

    if (!response.ok) {
        if (response.status === 429) throw new RateLimitError(response)
        throw new HttpError(response.status)
    }

    try {
        return await response.json()
    } catch (error) {
        if (signal.aborted) throw error
        throw new JsonError(error)
    }
}

async function readApiErrorMessage(response: Response): Promise<string | null> {
    try {
        const body: unknown = await response.json()
        if (
            typeof body === "object" &&
            body !== null &&
            "message" in body &&
            typeof body.message === "string" &&
            body.message.trim() !== ""
        ) {
            return body.message.trim()
        }
    } catch {
        // Тіло помилки не є JSON — використаємо стандартне повідомлення HTTP.
    }

    return null
}

export async function fetchApiJson(url: string, signal: AbortSignal): Promise<unknown> {
    let response: Response

    try {
        response = await fetch(url, { signal })
    } catch (error) {
        if (signal.aborted) throw error
        throw new ConnectionError(error)
    }

    if (!response.ok) {
        if (response.status === 429) throw new RateLimitError(response)
        const serverMessage = await readApiErrorMessage(response)
        throw new HttpError(response.status, serverMessage ?? undefined)
    }

    try {
        return await response.json()
    } catch (error) {
        if (signal.aborted) throw error
        throw new JsonError(error)
    }
}
