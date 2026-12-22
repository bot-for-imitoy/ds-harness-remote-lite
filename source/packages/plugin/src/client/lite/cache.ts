/**
 * Local, offline-first storage for the Remote Lite page.
 *
 * The DSH web client already holds authoritative in-memory snapshots, but a
 * remote connection can take seconds to answer after a reload. This module
 * mirrors the small metadata a user navigates by (workspaces, session rows and
 * the model catalog) in `localStorage` so the page can paint before any
 * network round trip, keeps the larger per-session projection values in
 * IndexedDB, and exposes a revision source so React can re-read it cheaply.
 *
 * Nothing here talks to the Host. Transport and prefetch policy live in
 * `index.ts`; this file only validates, stores and merges plain JSON.
 */

export type LiteLang = 'zh' | 'en'

export interface RemoteTargetLike {
  readonly deviceId?: string
  readonly name?: string
}

export interface RemoteStatusLike {
  readonly mode?: string
  readonly connected?: boolean
  readonly target?: RemoteTargetLike
  readonly transport?: string
}

export interface LiteWorkspace {
  readonly workspaceId: string
  readonly path: string
  readonly title: string
  readonly sessionIds: readonly string[]
  readonly createdAt: string
  readonly updatedAt: string
}

export interface LiteSession {
  readonly id: string
  readonly title?: string
  readonly displayTitle: string
  readonly cwd?: string
  readonly parentId?: string
  readonly origin?: string
  readonly updatedAt: number
  readonly running: boolean
  readonly blank: boolean
  readonly formatStatus?: string
  /** Partial `SessionProjectionSummaryValues`; small JSON values only. */
  readonly projectionValues?: Readonly<Record<string, unknown>>
}

export interface LiteDetail {
  readonly sessionId: string
  readonly projectionValues?: Readonly<Record<string, unknown>>
  readonly fetchedAt: number
}

export interface LiteModelCatalog {
  readonly default: { readonly provider: string; readonly model: string; readonly reasoningEffort?: string }
  readonly routableProviders: readonly string[]
  readonly groups: readonly {
    readonly id: string
    readonly name: string
    readonly models: readonly {
      readonly id: string
      readonly name: string
      readonly description?: string
      readonly badge?: string
      readonly reasoning?: {
        readonly efforts: readonly { readonly id: string; readonly name: string; readonly description?: string }[]
        readonly defaultEffort?: string
      }
    }[]
  }[]
  readonly failures: readonly { readonly id: string; readonly name: string; readonly message: string }[]
}

export interface LiteIndex {
  version: 1
  hostKey: string
  savedAt: number
  workspaces: readonly LiteWorkspace[]
  sessions: readonly LiteSession[]
  archivedSessionIds: readonly string[]
  pinnedSessionIds: readonly string[]
  models?: LiteModelCatalog
  modelsFetchedAt?: number
  /** Session ids whose full projection values are known to be in IndexedDB. */
  detailIds?: readonly string[]
  workspaceState?: 'idle' | 'loading' | 'error'
  sessionState?: 'idle' | 'loading' | 'error'
}

export interface LiteCacheStats {
  readonly workspaces: number
  readonly sessions: number
  readonly details: number
  readonly models: number
  readonly savedAt: number
  readonly archived: number
  readonly pinned: number
}

const INDEX_VERSION = 1
const STORAGE_PREFIX = 'dsh-remote-lite:v1:index:'
const DB_NAME = 'dsh-remote-lite'
const DB_VERSION = 1
const DETAIL_STORE = 'details'
const INDEX_STORE = 'indexes'
const FILE_STORE = 'files'
/** Keep the synchronous mirror small enough for a 5 MiB origin quota. */
const SYNC_SESSION_LIMIT = 700
const SYNC_PROJECTION_LIMIT = 24 * 1024

export function emptyIndex(hostKey: string): LiteIndex {
  return {
    version: INDEX_VERSION,
    hostKey,
    savedAt: 0,
    workspaces: [],
    sessions: [],
    archivedSessionIds: [],
    pinnedSessionIds: [],
    detailIds: [],
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function stringValue(value: unknown, fallback = ''): string {
  return typeof value === 'string' ? value : fallback
}

function numberValue(value: unknown, fallback = 0): number {
  return typeof value === 'number' && Number.isFinite(value) ? value : fallback
}

function stringArray(value: unknown): string[] {
  return Array.isArray(value) ? value.filter((item): item is string => typeof item === 'string') : []
}

export function normalizeWorkspace(value: unknown): LiteWorkspace | undefined {
  if (!isRecord(value) || typeof value.workspaceId !== 'string' || typeof value.path !== 'string') return undefined
  return {
    workspaceId: value.workspaceId,
    path: value.path,
    title: stringValue(value.title, value.path),
    sessionIds: stringArray(value.sessionIds),
    createdAt: stringValue(value.createdAt),
    updatedAt: stringValue(value.updatedAt),
  }
}

export function normalizeSession(value: unknown): LiteSession | undefined {
  if (!isRecord(value) || typeof value.id !== 'string') return undefined
  const projections = isRecord(value.projectionValues)
    ? compactProjectionValues(value.projectionValues)
    : undefined
  return {
    id: value.id,
    ...(typeof value.title === 'string' && value.title !== '' ? { title: value.title } : {}),
    displayTitle: stringValue(value.displayTitle, value.id),
    ...(typeof value.cwd === 'string' ? { cwd: value.cwd } : {}),
    ...(typeof value.parentId === 'string' ? { parentId: value.parentId } : {}),
    ...(typeof value.origin === 'string' ? { origin: value.origin } : {}),
    updatedAt: numberValue(value.updatedAt),
    running: value.running === true,
    blank: value.blank === true,
    ...(typeof value.formatStatus === 'string' ? { formatStatus: value.formatStatus } : {}),
    ...(projections === undefined ? {} : { projectionValues: projections }),
  }
}

/** Strip values that can grow with a conversation; the sync mirror is metadata only. */
function compactProjectionValues(values: Readonly<Record<string, unknown>>): Record<string, unknown> | undefined {
  const kept: Record<string, unknown> = {}
  for (const [key, value] of Object.entries(values)) {
    if (value === null || typeof value === 'boolean' || typeof value === 'number') {
      kept[key] = value
      continue
    }
    if (typeof value === 'string') {
      if (value.length <= 2000) kept[key] = value
      continue
    }
    try {
      const encoded = JSON.stringify(value)
      if (encoded.length <= SYNC_PROJECTION_LIMIT) kept[key] = JSON.parse(encoded) as unknown
    } catch {
      // Non-JSON projection values are display-only; skip rather than risk the cache.
    }
  }
  return Object.keys(kept).length === 0 ? undefined : kept
}

export function normalizeIndex(value: unknown, hostKey: string): LiteIndex {
  if (!isRecord(value)) return emptyIndex(hostKey)
  const workspaces = Array.isArray(value.workspaces)
    ? value.workspaces.map(normalizeWorkspace).filter((item): item is LiteWorkspace => item !== undefined)
    : []
  const sessions = Array.isArray(value.sessions)
    ? value.sessions.map(normalizeSession).filter((item): item is LiteSession => item !== undefined)
    : []
  return {
    version: INDEX_VERSION,
    hostKey,
    savedAt: numberValue(value.savedAt),
    workspaces,
    sessions,
    archivedSessionIds: stringArray(value.archivedSessionIds),
    pinnedSessionIds: stringArray(value.pinnedSessionIds),
    ...(isRecord(value.models) ? { models: value.models as unknown as LiteModelCatalog } : {}),
    ...(typeof value.modelsFetchedAt === 'number' ? { modelsFetchedAt: value.modelsFetchedAt } : {}),
    detailIds: stringArray(value.detailIds),
    ...(value.workspaceState === 'idle' || value.workspaceState === 'loading' || value.workspaceState === 'error'
      ? { workspaceState: value.workspaceState } : {}),
    ...(value.sessionState === 'idle' || value.sessionState === 'loading' || value.sessionState === 'error'
      ? { sessionState: value.sessionState } : {}),
  }
}

/** Tiny observable used by the page and the prefetcher. */
export class LiteEmitter<T> {
  private readonly listeners = new Set<() => void>()

  get size(): number { return this.listeners.size }

  subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener)
    return () => { this.listeners.delete(listener) }
  }

  emit(): void {
    for (const listener of [...this.listeners]) {
      try { listener() } catch { /* a broken renderer must not stop cache maintenance */ }
    }
  }
}

export function openLiteDatabase(): Promise<IDBDatabase | undefined> {
  if (typeof indexedDB === 'undefined') return Promise.resolve(undefined)
  return new Promise(resolve => {
    let request: IDBOpenDBRequest
    try {
      request = indexedDB.open(DB_NAME, DB_VERSION)
    } catch {
      resolve(undefined)
      return
    }
    request.onupgradeneeded = () => {
      const db = request.result
      if (!db.objectStoreNames.contains(INDEX_STORE)) db.createObjectStore(INDEX_STORE)
      if (!db.objectStoreNames.contains(DETAIL_STORE)) db.createObjectStore(DETAIL_STORE)
      if (!db.objectStoreNames.contains(FILE_STORE)) db.createObjectStore(FILE_STORE)
    }
    request.onsuccess = () => resolve(request.result)
    request.onerror = () => resolve(undefined)
    request.onblocked = () => resolve(undefined)
  })
}

export function liteIdbGet<T>(db: IDBDatabase | undefined, store: string, key: string): Promise<T | undefined> {
  if (db === undefined) return Promise.resolve(undefined)
  return new Promise(resolve => {
    try {
      const request = db.transaction(store, 'readonly').objectStore(store).get(key)
      request.onsuccess = () => resolve(request.result as T | undefined)
      request.onerror = () => resolve(undefined)
    } catch { resolve(undefined) }
  })
}

export function liteIdbPut(db: IDBDatabase | undefined, store: string, key: string, value: unknown): Promise<void> {
  if (db === undefined) return Promise.resolve()
  return new Promise(resolve => {
    try {
      const request = db.transaction(store, 'readwrite').objectStore(store).put(value, key)
      request.onsuccess = () => resolve()
      request.onerror = () => resolve()
    } catch { resolve() }
  })
}

export function liteIdbDelete(db: IDBDatabase | undefined, store: string, key: string): Promise<void> {
  if (db === undefined) return Promise.resolve()
  return new Promise(resolve => {
    try {
      const request = db.transaction(store, 'readwrite').objectStore(store).delete(key)
      request.onsuccess = () => resolve()
      request.onerror = () => resolve()
    } catch { resolve() }
  })
}

/**
 * Cache owner. One instance lives for the client plugin; host keys keep a
 * local session list apart from every paired remote Host.
 */
export class LiteCache {
  readonly revision = new LiteEmitter<void>()
  private readonly indexes = new Map<string, LiteIndex>()
  private readonly details = new Map<string, LiteDetail>()
  private readonly writeTimers = new Map<string, ReturnType<typeof setTimeout>>()
  private db: Promise<IDBDatabase | undefined> | undefined

  constructor(private readonly storage: Storage | undefined = safeLocalStorage()) {}

  private database(): Promise<IDBDatabase | undefined> {
    this.db ??= openLiteDatabase()
    return this.db
  }

  /** Synchronous mirror; safe to call during the first render. */
  read(hostKey: string): LiteIndex {
    const existing = this.indexes.get(hostKey)
    if (existing !== undefined) return existing
    let parsed: unknown
    try {
      const raw = this.storage?.getItem(STORAGE_PREFIX + hostKey)
      parsed = raw === null || raw === undefined ? undefined : JSON.parse(raw)
    } catch {
      parsed = undefined
    }
    const index = normalizeIndex(parsed, hostKey)
    this.indexes.set(hostKey, index)
    return index
  }

  /** Merge the IndexedDB copy when it is newer than the synchronous mirror. */
  async hydrate(hostKey: string): Promise<void> {
    const db = await this.database()
    const stored = await liteIdbGet<unknown>(db, INDEX_STORE, hostKey)
    if (stored === undefined) return
    const normalized = normalizeIndex(stored, hostKey)
    const current = this.read(hostKey)
    if (normalized.savedAt > current.savedAt) {
      this.indexes.set(hostKey, normalized)
      this.revision.emit()
    }
  }

  /** Merge authoritative live snapshots without dropping richer cached details. */
  setLive(
    hostKey: string,
    input: {
      workspaces?: readonly unknown[]
      workspaceState?: LiteIndex['workspaceState']
      sessions?: readonly unknown[]
      sessionState?: LiteIndex['sessionState']
      archivedSessionIds?: readonly string[]
      pinnedSessionIds?: readonly string[]
    },
  ): void {
    const current = this.read(hostKey)
    const workspaces = input.workspaces === undefined
      ? current.workspaces
      : limitWorkspaces(input.workspaces.map(normalizeWorkspace).filter((item): item is LiteWorkspace => item !== undefined))
    const sessions = input.sessions === undefined
      ? current.sessions
      : limitSessions(input.sessions.map(normalizeSession).filter((item): item is LiteSession => item !== undefined))
    const next: LiteIndex = {
      ...current,
      savedAt: Date.now(),
      workspaces,
      sessions,
      archivedSessionIds: input.archivedSessionIds ?? current.archivedSessionIds,
      pinnedSessionIds: input.pinnedSessionIds ?? current.pinnedSessionIds,
      ...(input.workspaceState === undefined ? {} : { workspaceState: input.workspaceState }),
      ...(input.sessionState === undefined ? {} : { sessionState: input.sessionState }),
    }
    const changed = next.savedAt !== current.savedAt
      || next.workspaces !== current.workspaces
      || next.sessions !== current.sessions
      || next.archivedSessionIds !== current.archivedSessionIds
      || next.pinnedSessionIds !== current.pinnedSessionIds
      || next.workspaceState !== current.workspaceState
      || next.sessionState !== current.sessionState
    this.indexes.set(hostKey, next)
    if (changed) {
      this.revision.emit()
      this.scheduleWrite(hostKey)
    }
  }

  setModels(hostKey: string, models: LiteModelCatalog): void {
    const current = this.read(hostKey)
    this.indexes.set(hostKey, { ...current, models, modelsFetchedAt: Date.now(), savedAt: Date.now() })
    this.revision.emit()
    this.scheduleWrite(hostKey)
  }

  mergeDetail(hostKey: string, detail: LiteDetail): void {
    this.details.set(detailKey(hostKey, detail.sessionId), detail)
    const current = this.read(hostKey)
    if (current.sessions.length > 0) {
      const sessions = current.sessions.map(session => session.id === detail.sessionId
        && detail.projectionValues !== undefined
        ? { ...session, projectionValues: detail.projectionValues }
        : session)
      this.indexes.set(hostKey, {
        ...current,
        sessions,
        savedAt: Date.now(),
        detailIds: current.detailIds?.includes(detail.sessionId)
          ? current.detailIds
          : [...(current.detailIds ?? []), detail.sessionId],
      })
    } else {
      this.indexes.set(hostKey, {
        ...current,
        savedAt: Date.now(),
        detailIds: current.detailIds?.includes(detail.sessionId)
          ? current.detailIds
          : [...(current.detailIds ?? []), detail.sessionId],
      })
    }
    this.revision.emit()
    this.scheduleWrite(hostKey)
    void this.database().then(db => liteIdbPut(db, DETAIL_STORE, detailKey(hostKey, detail.sessionId), detail))
  }

  async readDetail(hostKey: string, sessionId: string): Promise<LiteDetail | undefined> {
    const key = detailKey(hostKey, sessionId)
    const memory = this.details.get(key)
    if (memory !== undefined) return memory
    const db = await this.database()
    const stored = await liteIdbGet<LiteDetail>(db, DETAIL_STORE, key)
    if (stored === undefined) return undefined
    this.details.set(key, stored)
    return stored
  }

  hasDetail(hostKey: string, sessionId: string): boolean {
    return this.details.has(detailKey(hostKey, sessionId))
      || (this.read(hostKey).detailIds?.includes(sessionId) ?? false)
  }

  /** Memory-only detail peek for first paint; IDB fills in through `readDetail`. */
  peekDetail(hostKey: string, sessionId: string): LiteDetail | undefined {
    return this.details.get(detailKey(hostKey, sessionId))
  }

  stats(hostKey: string): LiteCacheStats {
    const index = this.read(hostKey)
    const details = new Set(index.detailIds ?? [])
    const prefix = `${hostKey}\u0000`
    for (const key of this.details.keys()) if (key.startsWith(prefix)) details.add(key.slice(prefix.length))
    return {
      workspaces: index.workspaces.length,
      sessions: index.sessions.length,
      details: details.size,
      models: index.models?.groups.reduce((count, group) => count + group.models.length, 0) ?? 0,
      savedAt: index.savedAt,
      archived: index.archivedSessionIds.length,
      pinned: index.pinnedSessionIds.length,
    }
  }

  clear(hostKey: string): void {
    this.indexes.set(hostKey, emptyIndex(hostKey))
    const prefix = `${hostKey}\u0000`
    for (const key of [...this.details.keys()]) if (key.startsWith(prefix)) this.details.delete(key)
    try { this.storage?.removeItem(STORAGE_PREFIX + hostKey) } catch { /* storage may be unavailable */ }
    this.revision.emit()
    void this.database().then(db => liteIdbDelete(db, INDEX_STORE, hostKey))
  }

  private scheduleWrite(hostKey: string): void {
    const existing = this.writeTimers.get(hostKey)
    if (existing !== undefined) clearTimeout(existing)
    const timer = setTimeout(() => {
      this.writeTimers.delete(hostKey)
      this.flush(hostKey)
    }, 180)
    this.writeTimers.set(hostKey, timer)
  }

  /** Persist now; used by pagehide and by tests. */
  flush(hostKey: string): void {
    const index = this.indexes.get(hostKey)
    if (index === undefined) return
    const compact = compactIndex(index)
    try { this.storage?.setItem(STORAGE_PREFIX + hostKey, JSON.stringify(compact)) }
    catch {
      // A single oversized origin: drop the cheap-to-refetch projection hints.
      try {
        this.storage?.setItem(STORAGE_PREFIX + hostKey, JSON.stringify({
          ...compact,
          sessions: compact.sessions.slice(0, 120).map(session => ({ ...session, projectionValues: undefined })),
        }))
      } catch { /* localStorage is optional */ }
    }
    void this.database().then(db => liteIdbPut(db, INDEX_STORE, hostKey, compact))
  }

  flushAll(): void {
    for (const hostKey of this.indexes.keys()) this.flush(hostKey)
  }
}

function detailKey(hostKey: string, sessionId: string): string {
  return `${hostKey}\u0000${sessionId}`
}

function limitWorkspaces(workspaces: readonly LiteWorkspace[]): readonly LiteWorkspace[] {
  return workspaces
}

function limitSessions(sessions: readonly LiteSession[]): readonly LiteSession[] {
  if (sessions.length <= SYNC_SESSION_LIMIT) return sessions
  return [...sessions].sort((left, right) => right.updatedAt - left.updatedAt).slice(0, SYNC_SESSION_LIMIT)
}

function compactIndex(index: LiteIndex): LiteIndex {
  return {
    ...index,
    savedAt: Date.now(),
    sessions: index.sessions.map(session => ({
      ...session,
      projectionValues: session.projectionValues === undefined
        ? undefined
        : compactProjectionValues(session.projectionValues),
    })),
  }
}

function safeLocalStorage(): Storage | undefined {
  try {
    const storage = (globalThis as { localStorage?: Storage }).localStorage
    if (storage === undefined) return undefined
    const probe = '__dsh_remote_lite_probe__'
    storage.setItem(probe, '1')
    storage.removeItem(probe)
    return storage
  } catch {
    return undefined
  }
}

/** Host namespace shared by the cache, prefetcher and file store. */
export function hostKeyOf(status: RemoteStatusLike | undefined, origin: string): string {
  if (status?.mode === 'remote' && status.target?.deviceId !== undefined && status.target.deviceId !== '') {
    return `remote:${status.target.deviceId}`
  }
  return `local:${origin}`
}

/** Model catalog age used to skip unnecessary refreshes. */
export function modelsAreFresh(index: LiteIndex, maxAgeMs = 10 * 60_000): boolean {
  return index.models !== undefined && index.modelsFetchedAt !== undefined
    && Date.now() - index.modelsFetchedAt < maxAgeMs
}
