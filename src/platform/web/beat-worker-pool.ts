const IDLE_TIMEOUT_MS = 45_000

interface Entry {
  worker?: Worker
  ready: boolean
  busy: boolean
  controller: AbortController
  timer?: number
}

export interface BeatWorkerLease {
  readonly worker: Worker | undefined
  readonly ready: boolean
  readonly signal: AbortSignal
  attach(worker: Worker): void
  release(keep: boolean): void
}

// A single WASM instance is shared serially, including between neighbour builds.
let session: Entry | undefined
const waiters = new Set<() => void>()

function changed(): void {
  for (const listener of [...waiters]) listener()
}

function discard(entry: Entry): void {
  if (session !== entry) return
  session = undefined
  window.clearTimeout(entry.timer)
  entry.controller.abort()
  entry.worker?.terminate()
  changed()
}

export function invalidateBeatModelSessions(): void {
  if (session) discard(session)
}

if (import.meta.hot) import.meta.hot.dispose(() => invalidateBeatModelSessions())

export async function acquireBeatModelSession(signal: AbortSignal): Promise<BeatWorkerLease> {
  for (;;) {
    signal.throwIfAborted()
    let entry = session
    if (!entry?.busy) {
      if (!entry) {
        entry = { ready: false, busy: false, controller: new AbortController() }
        session = entry
      }
      window.clearTimeout(entry.timer)
      entry.busy = true
      const owned = entry
      let released = false
      return {
        get worker() {
          return owned.worker
        },
        get ready() {
          return owned.ready
        },
        signal: owned.controller.signal,
        attach(worker): void {
          owned.controller.signal.throwIfAborted()
          owned.worker = worker
        },
        release(keep): void {
          if (released) return
          released = true
          if (session !== owned || owned.controller.signal.aborted) return
          if (!keep || !owned.worker) {
            discard(owned)
            return
          }
          owned.ready = true
          owned.busy = false
          owned.worker.onerror = owned.worker.onmessageerror = (): void => discard(owned)
          owned.timer = window.setTimeout(() => discard(owned), IDLE_TIMEOUT_MS)
          changed()
        },
      }
    }
    await new Promise<void>((resolve, reject) => {
      const finish = (): void => {
        waiters.delete(wake)
        signal.removeEventListener('abort', abort)
      }
      const wake = (): void => {
        finish()
        resolve()
      }
      const abort = (): void => {
        finish()
        reject(new DOMException('Aborted', 'AbortError'))
      }
      waiters.add(wake)
      signal.addEventListener('abort', abort, { once: true })
      if (signal.aborted) abort()
    })
  }
}
