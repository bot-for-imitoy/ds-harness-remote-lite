/**
 * Low-priority background cache pump.
 *
 * Remote round trips are slow and the page is far more useful than any single
 * prefetched row. The pump therefore runs at most one task at a time, only
 * after the user has been idle for a moment, and lets a newly selected row
 * preempt an older, lower-priority row. Tasks are idempotent by id so an
 * updated priority replaces the queued work instead of duplicating it.
 */

export interface CacheTask {
  readonly id: string
  /** Lower runs first. 0 is the row the user is looking at. */
  readonly priority: number
  readonly label: string
  readonly run: (signal: AbortSignal) => Promise<void>
}

export interface SchedulerSnapshot {
  readonly queued: number
  readonly running: string | undefined
  readonly runningPriority: number | undefined
  readonly paused: boolean
  readonly completed: number
  readonly failed: number
  readonly lastError: string | undefined
  readonly idle: boolean
}

type IdleDeadlineLike = { readonly timeRemaining?: () => number }

type RequestIdleCallback = (callback: (deadline: IdleDeadlineLike) => void, options?: { timeout?: number }) => number

const USER_IDLE_MS = 700
const MAX_CONSECUTIVE_FAILURES = 3

export class CacheScheduler {
  private readonly tasks = new Map<string, CacheTask>()
  private running: CacheTask | undefined
  private aborter: AbortController | undefined
  private timer: ReturnType<typeof setTimeout> | undefined
  private idleHandle: number | undefined
  private paused = false
  private disposed = false
  private completed = 0
  private failed = 0
  private lastError: string | undefined
  private lastActivity = 0
  private readonly failures = new Map<string, number>()
  private readonly listeners = new Set<() => void>()
  private readonly activityHandler = (): void => { this.lastActivity = Date.now() }

  constructor() {
    if (typeof document !== 'undefined') {
      for (const name of ['pointerdown', 'keydown', 'input', 'wheel', 'touchstart'] as const) {
        document.addEventListener(name, this.activityHandler, { passive: true, capture: true })
      }
      document.addEventListener('visibilitychange', this.visibilityHandler)
    }
  }

  private visibilityHandler = (): void => {
    if (typeof document !== 'undefined' && document.hidden) this.timer !== undefined && clearTimeout(this.timer)
    else this.pumpLater()
  }

  subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener)
    return () => { this.listeners.delete(listener) }
  }

  snapshot(): SchedulerSnapshot {
    return {
      queued: this.tasks.size,
      running: this.running?.label,
      runningPriority: this.running?.priority,
      paused: this.paused,
      completed: this.completed,
      failed: this.failed,
      lastError: this.lastError,
      idle: this.tasks.size === 0 && this.running === undefined,
    }
  }

  private changed(): void {
    for (const listener of [...this.listeners]) {
      try { listener() } catch { /* keep maintenance alive */ }
    }
  }

  /** Add or reprioritize one task. Higher priority replaces a queued lower one. */
  enqueue(task: CacheTask): void {
    if (this.disposed) return
    const existing = this.tasks.get(task.id)
    if (existing !== undefined && existing.priority <= task.priority) return
    this.tasks.set(task.id, task)
    if (this.running !== undefined && task.priority < this.running.priority) {
      // A row the user just selected should not wait behind a stale prefetch.
      this.aborter?.abort()
    }
    this.changed()
    this.pumpLater()
  }

  remove(id: string): void {
    if (!this.tasks.delete(id)) return
    this.changed()
  }

  has(id: string): boolean {
    return this.tasks.has(id)
  }

  pause(): void {
    if (this.paused) return
    this.paused = true
    this.aborter?.abort()
    this.changed()
  }

  resume(): void {
    if (!this.paused) return
    this.paused = false
    this.changed()
    this.pumpLater()
  }

  toggle(): void {
    if (this.paused) this.resume()
    else this.pause()
  }

  /** Drop pending work; used when the page tears down or the Host changes. */
  clear(): void {
    for (const id of [...this.tasks.keys()]) this.tasks.delete(id)
    this.aborter?.abort()
    this.changed()
  }

  dispose(): void {
    this.disposed = true
    this.clear()
    if (this.timer !== undefined) clearTimeout(this.timer)
    if (this.idleHandle !== undefined && typeof cancelIdleCallback === 'function') cancelIdleCallback(this.idleHandle)
    if (typeof document !== 'undefined') {
      for (const name of ['pointerdown', 'keydown', 'input', 'wheel', 'touchstart'] as const) {
        document.removeEventListener(name, this.activityHandler, { capture: true })
      }
      document.removeEventListener('visibilitychange', this.visibilityHandler)
    }
  }

  private pumpLater(delay = 0): void {
    if (this.disposed || this.paused || this.timer !== undefined || this.idleHandle !== undefined) return
    if (typeof document !== 'undefined' && document.hidden) return
    if (this.tasks.size === 0) return
    const wait = Math.max(delay, this.idleFor())
    const start = (): void => {
      this.idleHandle = undefined
      this.timer = undefined
      void this.pump()
    }
    const idle = (globalThis as { requestIdleCallback?: RequestIdleCallback }).requestIdleCallback
    if (wait === 0 && typeof idle === 'function') {
      this.idleHandle = idle(() => { this.timer = undefined; this.idleHandle = undefined; void this.pump() }, { timeout: 1200 })
      return
    }
    this.timer = setTimeout(start, wait)
  }

  private idleFor(): number {
    const since = Date.now() - this.lastActivity
    return since >= USER_IDLE_MS ? 0 : USER_IDLE_MS - since
  }

  private async pump(): Promise<void> {
    if (this.disposed || this.paused || (typeof document !== 'undefined' && document.hidden)) return
    if (this.running !== undefined) return
    if (this.idleFor() > 0) { this.pumpLater(); return }
    const next = this.nextTask()
    if (next === undefined) { this.changed(); return }
    this.tasks.delete(next.id)
    this.running = next
    const aborter = new AbortController()
    this.aborter = aborter
    this.changed()
    let aborted = false
    try {
      await next.run(aborter.signal)
      this.completed += 1
      this.failures.delete(next.id)
    } catch (error) {
      aborted = aborter.signal.aborted
      if (!aborted) {
        const count = (this.failures.get(next.id) ?? 0) + 1
        this.failures.set(next.id, count)
        this.failed += 1
        this.lastError = messageOf(error)
        const permanent = (error as { permanent?: unknown } | null)?.permanent === true
        // Retry transient failures a bounded number of times; a permanent
        // business answer (a removed Session, a denied file) is not a network
        // blip, so leave the row available to the next explicit selection.
        if (!permanent && count < MAX_CONSECUTIVE_FAILURES && !this.disposed) {
          this.tasks.set(next.id, next)
        }
      }
    } finally {
      if (this.running === next) this.running = undefined
      if (this.aborter === aborter) this.aborter = undefined
      if (aborted && !this.disposed) this.tasks.set(next.id, next)
      this.changed()
      if (!this.disposed) this.pumpLater()
    }
  }

  private nextTask(): CacheTask | undefined {
    let best: CacheTask | undefined
    for (const task of this.tasks.values()) {
      if (best === undefined || task.priority < best.priority) best = task
    }
    return best
  }
}

function messageOf(reason: unknown): string {
  if (reason instanceof Error) return reason.message
  const text = String(reason ?? '')
  return text.length > 240 ? `${text.slice(0, 237)}…` : text
}
