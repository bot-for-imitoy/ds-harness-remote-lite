/**
 * Local copies of remote workspace files used by the deliverables menu and
 * attachment previews. A cached file opens without a round trip; a missing
 * file is fetched once, stored in IndexedDB and reused across reloads.
 */

import {
  liteIdbDelete,
  liteIdbGet,
  liteIdbPut,
  LiteEmitter,
  openLiteDatabase,
} from './cache.js'

export interface CachedFile {
  readonly sessionId: string
  readonly path: string
  readonly version: number
  readonly bytes: number
  readonly contentType: string
  readonly data: ArrayBuffer
  readonly fetchedAt: number
}

export interface FileCacheStats {
  readonly files: number
  readonly bytes: number
  readonly pending: number
}

export interface FileCacheRequest {
  readonly hostKey: string
  readonly sessionId: string
  readonly path: string
  readonly signal?: AbortSignal
}

interface RemoteBytesLike {
  readonly data?: unknown
  readonly version?: unknown
  readonly bytes?: unknown
}

const STORE = 'files'
/** Mirrors the Host preview read cap; larger files stay remote-only. */
const MAX_FILE_BYTES = 32 * 1024 * 1024
const MAX_FILES = 240
const MAX_TOTAL_BYTES = 192 * 1024 * 1024

export function contentTypeOf(path: string): string {
  const extension = path.slice(path.lastIndexOf('.') + 1).toLowerCase()
  switch (extension) {
    case 'png': return 'image/png'
    case 'jpg':
    case 'jpeg': return 'image/jpeg'
    case 'gif': return 'image/gif'
    case 'webp': return 'image/webp'
    case 'svg': return 'image/svg+xml'
    case 'pdf': return 'application/pdf'
    case 'json': return 'application/json'
    case 'md':
    case 'markdown': return 'text/markdown;charset=utf-8'
    case 'csv': return 'text/csv;charset=utf-8'
    case 'html':
    case 'htm': return 'text/html;charset=utf-8'
    case 'css': return 'text/css;charset=utf-8'
    case 'js':
    case 'mjs':
    case 'cjs':
    case 'ts':
    case 'tsx':
    case 'jsx':
    case 'py':
    case 'rs':
    case 'go':
    case 'java':
    case 'c':
    case 'h':
    case 'cpp':
    case 'sh':
    case 'yaml':
    case 'yml':
    case 'toml':
    case 'xml':
    case 'txt':
    case 'log': return 'text/plain;charset=utf-8'
    default: return 'application/octet-stream'
  }
}

export function fileNameOf(path: string): string {
  const at = Math.max(path.lastIndexOf('/'), path.lastIndexOf('\\'))
  return at === -1 ? path : path.slice(at + 1)
}

export class LiteFileCache {
  readonly revision = new LiteEmitter<void>()
  private readonly memory = new Map<string, CachedFile>()
  private readonly inflight = new Map<string, Promise<CachedFile>>()
  private db: Promise<IDBDatabase | undefined> | undefined
  private evicted = false

  private database(): Promise<IDBDatabase | undefined> {
    this.db ??= openLiteDatabase()
    return this.db
  }

  subscribe = this.revision.subscribe

  stats(): FileCacheStats {
    let bytes = 0
    for (const file of this.memory.values()) bytes += file.bytes
    return { files: this.memory.size, bytes, pending: this.inflight.size }
  }

  peek(hostKey: string, sessionId: string, path: string): CachedFile | undefined {
    return this.memory.get(fileKey(hostKey, sessionId, path))
  }

  async load(hostKey: string, sessionId: string, path: string): Promise<CachedFile | undefined> {
    const key = fileKey(hostKey, sessionId, path)
    const memory = this.memory.get(key)
    if (memory !== undefined) return memory
    const db = await this.database()
    const stored = await liteIdbGet<CachedFile>(db, STORE, key)
    if (stored === undefined) return undefined
    this.memory.set(key, stored)
    return stored
  }

  /**
   * Return the cached copy, otherwise read it once and persist it. Concurrent
   * callers share one request; cancellation only aborts the read when every
   * caller has gone away.
   */
  async ensure(
    hostKey: string,
    sessionId: string,
    path: string,
    remote: () => RemoteFilesLike | undefined,
    signal?: AbortSignal,
  ): Promise<CachedFile> {
    const key = fileKey(hostKey, sessionId, path)
    const memory = this.memory.get(key)
    if (memory !== undefined) return memory
    const stored = await this.load(hostKey, sessionId, path)
    if (stored !== undefined) return stored
    const existing = this.inflight.get(key)
    if (existing !== undefined) return existing
    const promise = this.fetch(hostKey, sessionId, path, remote, signal).finally(() => {
      this.inflight.delete(key)
      this.revision.emit()
    })
    this.inflight.set(key, promise)
    this.revision.emit()
    return promise
  }

  /**
   * Cache bytes that do not come from `workspaceFiles` (for example a Session
   * image attachment read through `session.readAttachment`). The loader is
   * shared with an in-flight request; the bytes still go through the same
   * IndexedDB store, size cap and LRU eviction as workspace files.
   */
  async ensureBytes(
    hostKey: string,
    sessionId: string,
    path: string,
    loader: (signal: AbortSignal) => Promise<{ data: unknown; contentType?: string; version?: number }>,
    signal?: AbortSignal,
  ): Promise<CachedFile> {
    const key = fileKey(hostKey, sessionId, path)
    const memory = this.memory.get(key)
    if (memory !== undefined) return memory
    const stored = await this.load(hostKey, sessionId, path)
    if (stored !== undefined) return stored
    const existing = this.inflight.get(key)
    if (existing !== undefined) return existing
    const controller = new AbortController()
    const abort = (): void => controller.abort(signal?.reason)
    if (signal?.aborted === true) abort()
    else signal?.addEventListener('abort', abort, { once: true })
    const promise = this.fetchBytes(hostKey, sessionId, path, loader, controller.signal)
      .finally(() => {
        signal?.removeEventListener('abort', abort)
        this.inflight.delete(key)
        this.revision.emit()
      })
    this.inflight.set(key, promise)
    this.revision.emit()
    return promise
  }

  /** Remove a cached copy (the UI does not expose this yet, tests use it). */
  async forget(hostKey: string, sessionId: string, path: string): Promise<void> {
    const key = fileKey(hostKey, sessionId, path)
    this.memory.delete(key)
    this.revision.emit()
    const db = await this.database()
    await liteIdbDelete(db, STORE, key)
  }

  blob(file: CachedFile): Blob {
    return new Blob([file.data], { type: file.contentType })
  }

  /** Open a cached copy in a new tab without another remote round trip. */
  open(file: CachedFile): void {
    const url = URL.createObjectURL(this.blob(file))
    const anchor = document.createElement('a')
    anchor.href = url
    anchor.target = '_blank'
    anchor.rel = 'noopener noreferrer'
    document.body.append(anchor)
    try { anchor.click() } finally {
      anchor.remove()
      setTimeout(() => URL.revokeObjectURL(url), 60_000)
    }
  }

  /** Save the cached bytes with the original file name. */
  download(file: CachedFile): void {
    const url = URL.createObjectURL(this.blob(file))
    const anchor = document.createElement('a')
    anchor.href = url
    anchor.download = fileNameOf(file.path)
    document.body.append(anchor)
    try { anchor.click() } finally {
      anchor.remove()
      setTimeout(() => URL.revokeObjectURL(url), 60_000)
    }
  }

  private async fetch(
    hostKey: string,
    sessionId: string,
    path: string,
    remote: () => RemoteFilesLike | undefined,
    signal?: AbortSignal,
  ): Promise<CachedFile> {
    const files = remote()
    if (files === undefined || typeof files.readBytes !== 'function') {
      throw new Error('Remote file access is unavailable.')
    }
    const result = await files.readBytes(sessionId, path, {}, signal)
    if (result === undefined || result === null) throw new Error('The Host returned no file data.')
    if (typeof result === 'object' && (result as { ok?: unknown }).ok === false) {
      const error = (result as { error?: { message?: unknown; code?: unknown } }).error
      throw new Error(typeof error?.message === 'string' ? error.message : 'The remote file read failed.')
    }
    const value = (typeof result === 'object' && (result as { ok?: unknown }).ok === true
      ? (result as { value?: unknown }).value
      : result) as RemoteBytesLike
    const buffer = toArrayBuffer(value.data)
    if (buffer === undefined) throw new Error('The Host returned no file bytes.')
    if (buffer.byteLength > MAX_FILE_BYTES) throw new Error('The file exceeds the 32 MiB local cache limit.')
    const file: CachedFile = {
      sessionId,
      path,
      version: typeof value.version === 'number' ? value.version : 0,
      bytes: buffer.byteLength,
      contentType: contentTypeOf(path),
      data: buffer,
      fetchedAt: Date.now(),
    }
    this.memory.set(fileKey(hostKey, sessionId, path), file)
    this.revision.emit()
    await this.evict()
    const db = await this.database()
    await liteIdbPut(db, STORE, fileKey(hostKey, sessionId, path), file)
    return file
  }

  private async fetchBytes(
    hostKey: string,
    sessionId: string,
    path: string,
    loader: (signal: AbortSignal) => Promise<{ data: unknown; contentType?: string; version?: number }>,
    signal: AbortSignal,
  ): Promise<CachedFile> {
    const value = await loader(signal)
    if (signal.aborted) throw new DOMException('The image read was cancelled.', 'AbortError')
    const buffer = toArrayBuffer(value.data)
    if (buffer === undefined) throw new Error('The Host returned no bytes.')
    if (buffer.byteLength > MAX_FILE_BYTES) throw new Error('The file exceeds the 32 MiB local cache limit.')
    const file: CachedFile = {
      sessionId,
      path,
      version: typeof value.version === 'number' ? value.version : 0,
      bytes: buffer.byteLength,
      contentType: value.contentType ?? contentTypeOf(path),
      data: buffer,
      fetchedAt: Date.now(),
    }
    this.memory.set(fileKey(hostKey, sessionId, path), file)
    this.revision.emit()
    await this.evict()
    const db = await this.database()
    await liteIdbPut(db, STORE, fileKey(hostKey, sessionId, path), file)
    return file
  }

  private async evict(): Promise<void> {
    if (this.evicted || this.memory.size <= MAX_FILES) return
    this.evicted = true
    const files = [...this.memory.entries()].sort((left, right) => left[1].fetchedAt - right[1].fetchedAt)
    let bytes = files.reduce((sum, entry) => sum + entry[1].bytes, 0)
    const db = await this.database()
    while (files.length > 0 && (files.length > MAX_FILES || bytes > MAX_TOTAL_BYTES)) {
      const next = files.shift()
      if (next === undefined) break
      this.memory.delete(next[0])
      bytes -= next[1].bytes
      await liteIdbDelete(db, STORE, next[0])
    }
    this.evicted = false
    this.revision.emit()
  }
}

export interface RemoteFilesLike {
  readBytes(sessionId: string, path: string, options: Record<string, unknown>, signal?: AbortSignal): Promise<unknown>
}

function fileKey(hostKey: string, sessionId: string, path: string): string {
  return `${hostKey}\u0000${sessionId}\u0000${path}`
}

function toArrayBuffer(value: unknown): ArrayBuffer | undefined {
  if (value instanceof ArrayBuffer) return value
  if (ArrayBuffer.isView(value)) {
    const view = value as ArrayBufferView
    return view.buffer.slice(view.byteOffset, view.byteOffset + view.byteLength) as ArrayBuffer
  }
  if (typeof value === 'object' && value !== null && 'buffer' in value) {
    const buffer = (value as { buffer?: unknown }).buffer
    if (buffer instanceof ArrayBuffer) return buffer
  }
  return undefined
}
