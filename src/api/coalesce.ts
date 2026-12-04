export interface CoalescedEntry<T> {
  promise: Promise<T>
  controller: AbortController
  waiters: number
}

export function pruneMapLimit<K, V>(map: Map<K, V>, maxSize: number): void {
  while (map.size > maxSize) {
    const oldestKey = map.keys().next().value
    if (oldestKey === undefined) break
    map.delete(oldestKey)
  }
}

export async function runCoalesced<T>(
  inFlight: Map<string, CoalescedEntry<T>>,
  key: string,
  callerSignal: AbortSignal,
  task: (signal: AbortSignal) => Promise<T>,
  timeoutMs?: number,
): Promise<T> {
  callerSignal.throwIfAborted()

  let entry = inFlight.get(key)

  if (!entry) {
    const controller = new AbortController()
    const timeout =
      timeoutMs !== undefined
        ? setTimeout(() => controller.abort(), timeoutMs)
        : undefined

    const currentEntry: CoalescedEntry<T> = {
      controller,
      waiters: 0,
      promise: Promise.resolve() as Promise<T>,
    }

    const taskPromise = task(controller.signal).finally(() => {
      if (timeout !== undefined) clearTimeout(timeout)
      if (inFlight.get(key) === currentEntry) {
        inFlight.delete(key)
      }
    })

    // Запобігає UnhandledPromiseRejection, якщо всі очікувачі скасували запит раніше.
    taskPromise.catch(() => {})

    currentEntry.promise = taskPromise
    entry = currentEntry
    inFlight.set(key, entry)
  }

  entry.waiters += 1

  return await new Promise<T>((resolve, reject) => {
    let settled = false

    const cleanup = () => {
      callerSignal.removeEventListener("abort", onAbort)
    }

    const onAbort = () => {
      if (settled) return
      settled = true
      cleanup()
      entry.waiters -= 1
      if (entry.waiters <= 0) {
        entry.controller.abort()
      }
      reject(callerSignal.reason ?? new DOMException("Aborted", "AbortError"))
    }

    callerSignal.addEventListener("abort", onAbort, { once: true })

    entry.promise.then(
      (value) => {
        if (settled) return
        settled = true
        cleanup()
        entry.waiters -= 1
        resolve(value)
      },
      (error) => {
        if (settled) return
        settled = true
        cleanup()
        entry.waiters -= 1
        reject(error)
      },
    )
  })
}
