export function abortError(): DOMException {
  return new DOMException('Aborted', 'AbortError')
}

/** Stop waiting on cancellation or timeout, even if the underlying work settles later. */
export function cancellable<T>(
  task: () => Promise<T>,
  signal: AbortSignal,
  timeoutMs: number,
  timeoutMessage: string,
): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    if (signal.aborted) {
      reject(abortError())
      return
    }
    let settled = false
    const finish = (action: () => void): void => {
      if (settled) return
      settled = true
      window.clearTimeout(timer)
      signal.removeEventListener('abort', abort)
      action()
    }
    const abort = (): void => finish(() => reject(abortError()))
    const timer = window.setTimeout(
      () => finish(() => reject(new Error(timeoutMessage))),
      timeoutMs,
    )
    signal.addEventListener('abort', abort, { once: true })
    Promise.resolve()
      .then(() => {
        signal.throwIfAborted()
        return task()
      })
      .then(
        (value) => finish(() => resolve(value)),
        (error: unknown) => finish(() => reject(error)),
      )
  })
}
