/**
 * Remote Lite runtime: one cache, one idle pump and one selection model shared
 * by the page and the deliverables menu.
 *
 * The page itself is deliberately thin. Every authoritative snapshot still
 * comes from the official Web client services; this runtime only mirrors it
 * into local storage, decides what to prefetch while idle, and keeps the
 * optimistic UI state the page renders instantly.
 */

import {
  hostKeyOf,
  LiteCache,
  LiteEmitter,
  modelsAreFresh,
  type LiteDetail,
  type LiteIndex,
  type LiteModelCatalog,
  type LiteSession,
  type LiteWorkspace,
  type RemoteStatusLike,
} from './cache.js'
import { CacheScheduler } from './scheduler.js'
import { fileNameOf, LiteFileCache, type CachedFile } from './file-cache.js'
import { extractChatMessages, resultErrorMessage, type LiteChatFile, type LiteChatImage, type LiteChatMessage } from './chat.js'
import { messageFileAttachment, messageFilePath } from '../../message-file-attachment.js'
import { openListedSession } from '../task-notifications.js'

export const LITE_PANEL_ID = 'ds-remote-lite'

export type LiteTab = 'workspaces' | 'sessions' | 'models'

export interface LiteUiState {
  readonly revision: number
  readonly hostKey: string
  readonly status: RemoteStatusLike | undefined
  readonly online: boolean
  readonly selectedWorkspaceId: string | undefined
  readonly selectedSessionId: string | undefined
  readonly tab: LiteTab
  readonly query: string
  readonly modelQuery: string
  readonly detail: LiteDetail | undefined
  readonly detailLoading: boolean
  readonly pendingModel: LitePendingModel | undefined
  readonly modelLoading: boolean
  readonly chatOpen: boolean
  readonly chat: LiteChatState | undefined
  readonly hostPickerOpen: boolean
  readonly hosts: readonly RemoteDeviceLike[]
  readonly hostsLoading: boolean
  readonly hostsError: string | undefined
  readonly connectingHost: string | undefined
}

export interface LitePendingModel {
  readonly sessionId: string
  readonly provider: string
  readonly model: string
  readonly reasoningEffort?: string
}

export interface LiteToast {
  readonly id: number
  readonly text: string
  readonly kind: 'info' | 'success' | 'error'
}

export interface LitePendingUser {
  readonly id: number
  readonly text: string
  readonly time: number
}

export interface LiteAttachmentView {
  readonly id: string
  readonly name: string
  readonly kind: 'file' | 'image'
  readonly status: 'uploading' | 'ready' | 'error'
  readonly loaded?: number
  readonly total?: number
  readonly error?: string
}

export interface LiteChatState {
  readonly sessionId: string
  readonly loading: boolean
  readonly error?: string
  readonly messages: readonly LiteChatMessage[]
  readonly pending: readonly LitePendingUser[]
  readonly attachments: readonly LiteAttachmentView[]
  readonly running: boolean
  readonly blank: boolean
  readonly hasMore: boolean
  readonly openState: string
  readonly sending: boolean
  readonly stopping: boolean
}

export interface RemoteDeviceLike {
  readonly deviceId: string
  readonly name: string
  readonly platform?: string
  readonly online?: boolean
  readonly clientVersion?: string
  readonly harnessVersion?: string
}

interface SnapshotSource<T> {
  getSnapshot(): T
  subscribe(listener: () => void): () => void
}

interface StatusFeedLike {
  getSnapshot(): RemoteStatusLike | undefined
  subscribe(listener: (status: RemoteStatusLike) => void): () => void
}

export interface LiteDeps {
  readonly workspaces: { readonly list: SnapshotSource<Record<string, unknown>>; connectWorkspace?(id: string): Promise<unknown> }
  readonly sessions: {
    readonly list: SnapshotSource<Record<string, unknown>>
    refresh?(): Promise<void>
    refreshProjections?(id: string): Promise<void>
    retain?(id: string, options: Record<string, unknown>): unknown
    create?(options: Record<string, unknown>): Promise<string>
  }
  readonly remote: () => RemoteNamespaceLike | undefined
  readonly modelDirectories: () => unknown
  readonly uiWorkspace: () => UiWorkspaceLike | undefined
  readonly uiConversation: () => UiConversationLike | undefined
  readonly layout: () => LayoutLike | undefined
  readonly statusFeed: StatusFeedLike
  readonly locale: { getLocale(): { active: string } }
  /** Root control route used for the original plugin's host discovery and mode switch. */
  readonly control?: <T>(endpoint: string, payload?: unknown) => Promise<T>
  /** Opens the original Remote popup for login, pairing and authorization. */
  readonly openRemote?: () => void
  readonly isHostcTunnel?: boolean
  /** Official Conversation draft/upload facade, used for client attachments. */
  readonly getConversation?: () => ConversationLike | undefined
  readonly portal?: unknown
}

export interface RemoteNamespaceLike {
  readonly models?: { catalog(): Promise<unknown> }
  readonly session?: {
    selectModel?(request: { sessionId: string; provider: string; model: string; reasoningEffort?: string }): Promise<unknown>
  }
  readonly workspaceFiles?: {
    readBytes(sessionId: string, path: string, options: Record<string, unknown>, signal?: AbortSignal): Promise<unknown>
  }
}

export interface ConversationDraftLike {
  readonly id: string
  readonly kind: 'file' | 'image'
  readonly name?: string
  readonly file?: File
}

interface UploadStateLike {
  readonly status?: unknown
  readonly loaded?: unknown
  readonly total?: unknown
  readonly message?: unknown
}

export interface ConversationLike {
  createDrafts?(sessionId: string, files: readonly File[], uploadImages: boolean): readonly ConversationDraftLike[]
  sendSession?(
    session: unknown,
    text: string,
    attachmentIds: readonly string[],
    mode: 'queue' | 'steer',
    signal?: AbortSignal,
  ): Promise<{ readonly kind?: unknown; readonly text?: unknown }>
  releaseDraftAttachment?(id: string): void
  releaseDraftAttachments?(drafts: readonly unknown[]): void
  readonly fileUploads?: SnapshotSource<Record<string, UploadStateLike>>
}

export interface UiWorkspaceLike {
  openSession?(id: string): Promise<unknown> | unknown
  openWorkspace?(id: string): Promise<unknown> | unknown
  connectWorkspace?(id: string): Promise<unknown>
}

export interface UiConversationLike {
  binding?(source: unknown): {
    target?(name: 'chat'): SnapshotSource<unknown> | undefined
  } | undefined
}

export interface LayoutLike {
  selectPanel?(id: string | null): void
  panelInfo?: SnapshotSource<{ activePanelId?: string }>
}

interface SessionSnapshotLike {
  readonly running?: boolean
  readonly blank?: boolean
  readonly hasMore?: boolean
  readonly openState?: string
  readonly openError?: { message?: string } | null
}

interface RetainedSessionLike {
  readonly ready: Promise<unknown>
  readonly binding: {
    readonly session: SnapshotSource<SessionSnapshotLike> & {
      prompt?(content: readonly unknown[], mode: 'queue' | 'steer'): Promise<unknown>
      cancel?(): Promise<unknown>
      loadOlder?(): Promise<void>
    }
  }
  release(): void
}

export interface SchedulerView {
  readonly queued: number
  readonly running: string | undefined
  readonly paused: boolean
  readonly completed: number
  readonly failed: number
  readonly lastError: string | undefined
  readonly idle: boolean
}

const MAX_PREFETCH_SESSIONS = 600
const MAX_RECENT_PRIORITY = 40
const LITE_REOPEN_KEY = 'dsh-remote-lite:reopen'

export class RemoteLiteRuntime {
  readonly cache = new LiteCache()
  readonly scheduler = new CacheScheduler()
  readonly files = new LiteFileCache()
  readonly revision = new LiteEmitter<void>()
  readonly toasts = new LiteEmitter<void>()

  private readonly disposers: (() => void)[] = []
  private readonly listeners = new Set<() => void>()
  private readonly toastItems: LiteToast[] = []
  private toastSequence = 0
  private modelGeneration = 0
  private chatGeneration = 0
  private chatRef: RetainedSessionLike | undefined
  private chatTarget: SnapshotSource<unknown> | undefined
  private chatUnsubscribe: (() => void) | undefined
  private chatSessionUnsubscribe: (() => void) | undefined
  private chatPendingSequence = 0
  private readonly chatDrafts = new Map<string, ConversationDraftLike>()
  private uploadTimer: ReturnType<typeof setInterval> | undefined
  private readonly imageUrls = new Map<string, string>()
  private state: LiteUiState
  private readonly sessionsByHost = new Map<string, LiteSession[]>()
  private readonly workspacesByHost = new Map<string, LiteWorkspace[]>()
  private lastSessionsSnapshot: unknown
  private lastSessionsRows: readonly LiteSession[] | undefined
  private lastWorkspacesSnapshot: unknown
  private lastWorkspacesRows: readonly LiteWorkspace[] | undefined
  private lastSyncSignature = ''
  private syncTimer: ReturnType<typeof setTimeout> | undefined
  private scanTimer: ReturnType<typeof setTimeout> | undefined
  private observer: MutationObserver | undefined
  private disposed = false
  private started = false
  private hostActivations = new Set<string>()
  private readonly onPageHide = (): void => { this.cache.flushAll() }

  constructor(private readonly deps: LiteDeps) {
    const origin = typeof location === 'undefined' ? 'local' : location.origin
    const hostKey = hostKeyOf(deps.statusFeed.getSnapshot(), origin)
    this.state = {
      revision: 0,
      hostKey,
      status: deps.statusFeed.getSnapshot(),
      online: isOnlineStatus(deps.statusFeed.getSnapshot()),
      selectedWorkspaceId: undefined,
      selectedSessionId: undefined,
      tab: 'sessions',
      query: '',
      modelQuery: '',
      detail: undefined,
      detailLoading: false,
      pendingModel: undefined,
      modelLoading: false,
      chatOpen: false,
      chat: undefined,
      hostPickerOpen: false,
      hosts: [],
      hostsLoading: false,
      hostsError: undefined,
      connectingHost: undefined,
    }
  }

  // ---- external subscription surfaces -------------------------------------

  subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener)
    return () => { this.listeners.delete(listener) }
  }

  getSnapshot = (): LiteUiState => this.state

  private notify(): void {
    this.state = { ...this.state, revision: this.state.revision + 1 }
    for (const listener of [...this.listeners]) {
      try { listener() } catch { /* keep the page alive */ }
    }
    this.revision.emit()
  }

  private patch(patch: Partial<LiteUiState>): void {
    this.state = { ...this.state, ...patch }
    this.notify()
  }

  schedulerView(): SchedulerView {
    const snapshot = this.scheduler.snapshot()
    return {
      queued: snapshot.queued,
      running: snapshot.running,
      paused: snapshot.paused,
      completed: snapshot.completed,
      failed: snapshot.failed,
      lastError: snapshot.lastError,
      idle: snapshot.idle,
    }
  }

  // ---- lifecycle ----------------------------------------------------------

  start(): void {
    if (this.started || this.disposed) return
    this.started = true
    this.disposers.push(
      this.deps.statusFeed.subscribe(status => this.onStatus(status)),
      this.deps.workspaces.list.subscribe(() => this.scheduleSync()),
      this.deps.sessions.list.subscribe(() => this.scheduleSync()),
      this.scheduler.subscribe(() => this.notify()),
      this.cache.revision.subscribe(() => this.notify()),
      this.files.revision.subscribe(() => this.notify()),
    )
    if (typeof document !== 'undefined') {
      document.addEventListener('visibilitychange', this.onVisibility)
      window.addEventListener('pagehide', this.onPageHide)
      this.installFileObserver()
    }
    const initial = this.deps.statusFeed.getSnapshot()
    this.onStatus(initial ?? this.fallbackStatus())
    this.cache.flushAll()
    this.scheduleReopen()
  }

  dispose(): void {
    if (this.disposed) return
    this.disposed = true
    for (const dispose of this.disposers) {
      try { dispose() } catch { /* already detached */ }
    }
    this.disposers.length = 0
    this.releaseChat()
    this.observer?.disconnect()
    if (this.syncTimer !== undefined) clearTimeout(this.syncTimer)
    if (this.scanTimer !== undefined) clearTimeout(this.scanTimer)
    if (typeof document !== 'undefined') {
      document.removeEventListener('visibilitychange', this.onVisibility)
      window.removeEventListener('pagehide', this.onPageHide)
    }
    this.cache.flushAll()
    this.scheduler.dispose()
  }

  private fallbackStatus(): RemoteStatusLike {
    return { mode: 'local', connected: true }
  }

  private onVisibility = (): void => {
    if (typeof document !== 'undefined' && !document.hidden) {
      this.scheduleSync()
      this.scheduler.resume()
    }
  }

  private onStatus(status: RemoteStatusLike | undefined): void {
    const origin = typeof location === 'undefined' ? 'local' : location.origin
    const hostKey = hostKeyOf(status, origin)
    const changedHost = hostKey !== this.state.hostKey
    if (changedHost) this.releaseChat()
    this.patch({
      status,
      online: isOnlineStatus(status),
      ...(changedHost ? {
        hostKey,
        selectedWorkspaceId: undefined,
        selectedSessionId: undefined,
        detail: undefined,
        detailLoading: false,
        pendingModel: undefined,
        chatOpen: false,
        chat: undefined,
        hostPickerOpen: false,
        hosts: [],
        hostsError: undefined,
        connectingHost: undefined,
      } : {}),
    })
    if (changedHost) {
      this.scheduler.clear()
      this.lastSyncSignature = ''
      this.lastSessionsSnapshot = undefined
      this.lastSessionsRows = undefined
      this.lastWorkspacesSnapshot = undefined
      this.lastWorkspacesRows = undefined
    }
    if (!this.hostActivations.has(hostKey)) void this.activate(hostKey).catch(() => { /* the cache is optional */ })
    else this.scheduleSync()
  }

  private async activate(hostKey: string): Promise<void> {
    if (this.hostActivations.has(hostKey)) {
      this.scheduleSync()
      return
    }
    this.hostActivations.add(hostKey)
    try {
      await this.cache.hydrate(hostKey)
      if (this.disposed) return
      this.scheduleSync()
      this.enqueueModels(false)
      this.enqueueDetails(false)
      if (this.state.selectedSessionId !== undefined) this.promoteSession(this.state.selectedSessionId)
      this.notify()
    } catch (error) {
      // Storage is an optimization; never let a blocked IndexedDB abort the page.
      console.warn('ds-harness-remote: lite cache activation failed', error)
    }
  }

  /** Make the page visible in the main column. */
  open(): boolean {
    const layout = this.deps.layout()
    if (layout?.selectPanel !== undefined) {
      try {
        layout.selectPanel(LITE_PANEL_ID)
        return true
      } catch {
        this.toast(this.text('openFailed'), 'error')
        return false
      }
    }
    return false
  }

  close(): void {
    const layout = this.deps.layout()
    if (layout?.selectPanel !== undefined) layout.selectPanel(null)
  }

  /**
   * A Host switch reloads the whole DSH Web page just like the original Remote
   * popup. The flag makes the page return to Lite instead of dropping the user
   * back into the conversation view.
   */
  private scheduleReopen(): void {
    let flagged = false
    try { flagged = sessionStorage.getItem(LITE_REOPEN_KEY) === '1' } catch { /* storage may be blocked */ }
    if (!flagged) return
    let tries = 0
    const tick = (): void => {
      if (this.disposed) return
      if (this.open()) {
        try { sessionStorage.removeItem(LITE_REOPEN_KEY) } catch { /* storage may be blocked */ }
        return
      }
      tries += 1
      if (tries < 60) setTimeout(tick, 50)
    }
    setTimeout(tick, 40)
  }

  // ---- page actions -------------------------------------------------------

  setTab(tab: LiteTab): void {
    if (this.state.chatOpen) this.closeChat()
    this.patch({ tab })
    if (tab === 'models' && this.cache.read(this.state.hostKey).models === undefined) {
      void this.loadModels(false)
    }
  }

  setQuery(query: string): void {
    this.patch({ query })
  }

  setModelQuery(query: string): void {
    this.patch({ modelQuery: query })
  }

  selectWorkspace(workspaceId: string | undefined): void {
    if (this.state.chatOpen) this.closeChat()
    this.patch({ selectedWorkspaceId: workspaceId, tab: 'sessions' })
    this.enqueueDetails(false)
  }

  selectSession(sessionId: string | undefined): void {
    if (sessionId === undefined) this.closeChat()
    if (sessionId !== undefined && this.state.chatOpen
      && this.state.selectedSessionId === sessionId
      && this.state.chat?.sessionId === sessionId) {
      this.patch({ detail: this.cache.peekDetail(this.state.hostKey, sessionId), detailLoading: false })
      return
    }
    const detail = sessionId === undefined ? undefined : this.cache.peekDetail(this.state.hostKey, sessionId)
    this.patch({
      selectedSessionId: sessionId,
      detail,
      detailLoading: sessionId !== undefined && detail === undefined,
      pendingModel: undefined,
      ...(sessionId === undefined ? {} : { chatOpen: true }),
    })
    if (sessionId === undefined) return
    void this.openChat(sessionId)
    void this.loadDetail(sessionId)
    this.enqueueFilesForSession(sessionId, 1)
  }

  async openSession(sessionId: string): Promise<void> {
    this.releaseChat()
    this.patch({ selectedSessionId: sessionId, chatOpen: false, chat: undefined })
    try {
      await openListedSession(
        sessionId,
        this.deps.workspaces as never,
        this.deps.sessions as never,
        this.deps.uiWorkspace() as never,
      )
    } catch {
      this.toast(this.text('openFailed'), 'error')
    }
  }

  async openWorkspace(workspaceId: string): Promise<void> {
    if (this.state.chatOpen) this.closeChat()
    this.patch({ selectedWorkspaceId: workspaceId })
    try {
      const ui = this.deps.uiWorkspace()
      if (ui?.openWorkspace !== undefined) await ui.openWorkspace(workspaceId)
      else if (ui?.connectWorkspace !== undefined) await ui.connectWorkspace(workspaceId)
      else if (this.deps.workspaces.connectWorkspace !== undefined) await this.deps.workspaces.connectWorkspace(workspaceId)
      else throw new Error('Workspace navigation unavailable')
    } catch {
      this.toast(this.text('openFailed'), 'error')
    }
  }

  // ---- basic chat ---------------------------------------------------------

  private emptyChat(sessionId: string): LiteChatState {
    return {
      sessionId,
      loading: true,
      messages: [],
      pending: [],
      attachments: [],
      running: false,
      blank: false,
      hasMore: false,
      openState: 'loading',
      sending: false,
      stopping: false,
    }
  }

  /** Create a blank Session in the selected workspace and open its chat. */
  async createSession(): Promise<void> {
    const create = this.deps.sessions.create
    if (create === undefined) {
      this.toast(this.text('chatUnavailable'), 'error')
      return
    }
    const workspaceId = this.state.selectedWorkspaceId
      ?? this.cache.read(this.state.hostKey).workspaces[0]?.workspaceId
    if (workspaceId === undefined) {
      this.toast(this.text('noWorkspaces'), 'error')
      return
    }
    try {
      const sessionId = await create.call(this.deps.sessions, { workspaceId })
      await this.deps.sessions.refresh?.()
      this.selectWorkspace(workspaceId)
      this.selectSession(sessionId)
    } catch (error) {
      this.toast(`${this.text('newSessionFailed')} ${errorMessage(error)}`.trim(), 'error')
    }
  }

  /** Open the selected Session in Lite's local chat view and load its history. */
  async openChat(sessionId: string): Promise<void> {
    this.releaseChat()
    const generation = this.chatGeneration
    this.patch({ chatOpen: true, chat: this.emptyChat(sessionId) })
    try {
      if (this.deps.sessions.retain === undefined) throw new Error(this.text('chatUnavailable'))
      const reference = this.deps.sessions.retain(sessionId, {
        source: 'remoteLiteChat',
        connection: true,
        facets: { conversation: true },
      }) as RetainedSessionLike
      this.chatRef = reference
      await reference.ready
      if (this.disposed || generation !== this.chatGeneration) {
        reference.release()
        return
      }
      const binding = this.deps.uiConversation()?.binding?.(reference.binding)
      const target = binding?.target?.('chat')
      if (target === undefined) throw new Error(this.text('chatUnavailable'))
      this.chatTarget = target
      this.chatUnsubscribe = target.subscribe(() => this.syncChat())
      this.chatSessionUnsubscribe = reference.binding.session.subscribe(() => this.syncChat())
      this.syncChat()
    } catch (error) {
      if (generation !== this.chatGeneration || this.disposed) return
      const current = this.state.chat
      if (current !== undefined && current.sessionId === sessionId) {
        this.patch({
          chat: { ...current, loading: false, error: errorMessage(error), openState: 'error' },
        })
      }
    }
  }

  private syncChat(): void {
    const reference = this.chatRef
    const current = this.state.chat
    if (reference === undefined || current === undefined || this.disposed) return
    const session = reference.binding.session.getSnapshot()
    const snapshot = this.chatTarget?.getSnapshot()
    const messages = extractChatMessages(snapshot)
    const pending = current.pending.filter(item => !messages.some(message =>
      message.role === 'user'
      && (message.text.trim() === item.text.trim() || message.text.includes(item.text))
      && (message.time === undefined || message.time >= item.time - 5_000)))
    const openError = session.openError?.message
    this.patch({
      chat: {
        ...current,
        loading: false,
        error: openError,
        messages,
        pending,
        running: session.running === true,
        blank: session.blank === true,
        hasMore: session.hasMore === true,
        openState: typeof session.openState === 'string' ? session.openState : current.openState,
      },
    })
  }

  /** A visible image asks for its bytes at the head of the idle queue. */
  prioritizeImage(sessionId: string, image: LiteChatImage): void {
    const hostKey = this.state.hostKey
    if (image.src !== undefined && /^(?:https?:|data:|blob:)/i.test(image.src)) return
    if (image.src !== undefined) {
      const parsed = imagePathOf(image.src, sessionId)
      if (parsed === undefined) return
      if (this.files.peek(hostKey, parsed.sessionId, parsed.path) !== undefined) return
      this.enqueueFile(hostKey, parsed.sessionId, parsed.path, 0)
      return
    }
    const attachment = isRecord(image.attachment) ? image.attachment : undefined
    const attachmentId = textValue(attachment?.attachmentId)
    if (attachmentId === '') return
    const path = `.dsh-remote-image/${attachmentId}.${extensionOf(textValue(attachment?.mediaType))}`
    if (this.files.peek(hostKey, sessionId, path) !== undefined) return
    const id = `image-attachment:${hostKey}:${sessionId}:${attachmentId}`
    if (this.scheduler.has(id)) return
    this.scheduler.enqueue({
      id,
      priority: 0,
      label: `image ${attachmentId.slice(0, 12)}`,
      run: signal => this.files.ensureBytes(
        hostKey,
        sessionId,
        path,
        async () => this.readAttachmentBytes(sessionId, image.attachment),
        signal,
      ),
    })
  }

  /** Add browser files to the open Session through the official upload facade. */
  attachFiles(files: readonly File[]): void {
    const current = this.state.chat
    const reference = this.chatRef
    const conversation = this.deps.getConversation?.()
    if (current === undefined || reference === undefined || files.length === 0) return
    if (conversation?.createDrafts === undefined) {
      this.toast(this.text('attachUnavailable'), 'error')
      return
    }
    try {
      const drafts = conversation.createDrafts(current.sessionId, files, true)
      for (const draft of drafts) this.chatDrafts.set(draft.id, draft)
      this.refreshAttachmentViews()
      this.watchUploads()
    } catch (error) {
      this.toast(`${this.text('attachFailed')} ${errorMessage(error)}`.trim(), 'error')
    }
  }

  removeAttachment(id: string): void {
    this.deps.getConversation?.()?.releaseDraftAttachment?.(id)
    this.chatDrafts.delete(id)
    this.refreshAttachmentViews()
  }

  private watchUploads(): void {
    if (this.uploadTimer !== undefined) return
    this.uploadTimer = setInterval(() => {
      this.refreshAttachmentViews()
      if (this.chatDrafts.size === 0 || this.attachmentsSettled()) this.stopUploadWatch()
    }, 250)
  }

  private stopUploadWatch(): void {
    if (this.uploadTimer === undefined) return
    clearInterval(this.uploadTimer)
    this.uploadTimer = undefined
  }

  private attachmentsSettled(): boolean {
    const current = this.state.chat
    return current === undefined || current.attachments.every(view => view.status !== 'uploading')
  }

  private refreshAttachmentViews(): void {
    const current = this.state.chat
    const conversation = this.deps.getConversation?.()
    if (current === undefined) return
    const uploads = conversation?.fileUploads?.getSnapshot() ?? {}
    const views: LiteAttachmentView[] = []
    for (const draft of this.chatDrafts.values()) {
      const upload = uploads[draft.id]
      const status = textValue(upload?.status)
      const name = draft.name ?? draft.file?.name ?? (draft.kind === 'image' ? 'image' : 'file')
      if (status === 'ready') {
        views.push({ id: draft.id, name, kind: draft.kind, status: 'ready' })
      } else if (status === 'error') {
        views.push({
          id: draft.id,
          name,
          kind: draft.kind,
          status: 'error',
          error: textValue(upload?.message) || this.text('attachFailed'),
        })
      } else {
        views.push({
          id: draft.id,
          name,
          kind: draft.kind,
          status: 'uploading',
          ...(typeof upload?.loaded === 'number' ? { loaded: upload.loaded } : {}),
          ...(typeof upload?.total === 'number' ? { total: upload.total } : {}),
        })
      }
    }
    this.patch({ chat: { ...current, attachments: views } })
  }

  private clearAttachments(release: boolean): void {
    const conversation = this.deps.getConversation?.()
    for (const draft of this.chatDrafts.values()) {
      if (!release) continue
      try { conversation?.releaseDraftAttachment?.(draft.id) } catch { /* already settled */ }
    }
    this.chatDrafts.clear()
    this.stopUploadWatch()
    const current = this.state.chat
    if (current !== undefined) this.patch({ chat: { ...current, attachments: [] } })
  }

  /** Send text and pending attachments to the open Session. */
  async sendChat(text: string): Promise<void> {
    const value = text.trim()
    const reference = this.chatRef
    const current = this.state.chat
    if ((value === '' && (current?.attachments.length ?? 0) === 0) || reference === undefined || current === undefined) return
    if (current.attachments.some(view => view.status === 'uploading')) {
      this.toast(this.text('attachUploading'), 'info')
      return
    }
    if (current.attachments.some(view => view.status === 'error')) {
      this.toast(this.text('attachFailed'), 'error')
      return
    }
    const attachmentNames = current.attachments.map(view => view.name).join(', ')
    const pending: LitePendingUser = {
      id: ++this.chatPendingSequence,
      text: value || `[${attachmentNames}]`,
      time: Date.now(),
    }
    this.patch({ chat: { ...current, pending: [...current.pending, pending], sending: true } })
    try {
      if (current.attachments.length > 0) {
        const conversation = this.deps.getConversation?.()
        if (conversation?.sendSession === undefined) throw new Error(this.text('attachUnavailable'))
        const outcome = await conversation.sendSession(
          reference.binding.session,
          value,
          current.attachments.map(view => view.id),
          'queue',
        )
        if (outcome?.kind === 'error') throw new Error(textValue(outcome.text) || this.text('chatSendFailed'))
        this.chatDrafts.clear()
        this.stopUploadWatch()
        const latest = this.state.chat
        if (latest !== undefined) this.patch({ chat: { ...latest, attachments: [] } })
      } else {
        const prompt = reference.binding.session.prompt
        if (prompt === undefined) throw new Error(this.text('chatUnavailable'))
        const result = await prompt.call(reference.binding.session, [{ type: 'text', text: value }], 'queue')
        const failure = resultErrorMessage(result)
        if (failure !== undefined) throw new Error(failure)
      }
      const latest = this.state.chat
      if (latest !== undefined) this.patch({ chat: { ...latest, sending: false } })
      this.syncChat()
      setTimeout(() => {
        const currentChat = this.state.chat
        if (currentChat === undefined) return
        this.patch({ chat: { ...currentChat, pending: currentChat.pending.filter(item => item.id !== pending.id) } })
      }, 5_000)
    } catch (error) {
      const latest = this.state.chat
      if (latest !== undefined) {
        this.patch({
          chat: {
            ...latest,
            pending: latest.pending.filter(item => item.id !== pending.id),
            sending: false,
          },
        })
      }
      this.toast(`${this.text('chatSendFailed')} ${errorMessage(error)}`.trim(), 'error')
      throw error
    }
  }

  /** Download one remote artifact into the browser's local file cache. */
  async downloadFile(sessionId: string, file: LiteChatFile): Promise<void> {
    const path = localPathOf(file.path)
    if (path === undefined) {
      this.toast(this.text('downloadUnavailable'), 'error')
      return
    }
    try {
      this.toast(this.text('downloadStarted'), 'info')
      const cached = await this.files.ensure(this.state.hostKey, sessionId, path, () => this.deps.remote()?.workspaceFiles)
      this.files.download(cached)
      this.toast(this.text('downloadDone'), 'success')
    } catch (error) {
      this.toast(`${this.text('downloadFailed')} ${errorMessage(error)}`.trim(), 'error')
    }
  }

  /** Resolve a chat image to a blob URL backed by the local byte cache. */
  async resolveImage(sessionId: string, image: LiteChatImage, signal?: AbortSignal): Promise<string | undefined> {
    if (image.src !== undefined) {
      const src = image.src
      if (/^(?:https?:|data:|blob:)/i.test(src)) return src
      const parsed = imagePathOf(src, sessionId)
      if (parsed === undefined) return undefined
      const key = imageUrlKey(this.state.hostKey, parsed.sessionId, parsed.path)
      const existing = this.imageUrls.get(key)
      if (existing !== undefined) return existing
      const file = await this.files.ensure(
        this.state.hostKey,
        parsed.sessionId,
        parsed.path,
        () => this.deps.remote()?.workspaceFiles,
        signal,
      )
      return this.imageUrlFor(key, file)
    }
    if (image.attachment !== undefined) {
      const attachment = isRecord(image.attachment) ? image.attachment : undefined
      const attachmentId = textValue(attachment?.attachmentId)
      if (attachmentId === '') return undefined
      const key = imageUrlKey(this.state.hostKey, sessionId, `attachment:${attachmentId}`)
      const existing = this.imageUrls.get(key)
      if (existing !== undefined) return existing
      const path = `.dsh-remote-image/${attachmentId}.${extensionOf(textValue(attachment?.mediaType))}`
      const file = await this.files.ensureBytes(
        this.state.hostKey,
        sessionId,
        path,
        async () => this.readAttachmentBytes(sessionId, image.attachment),
        signal,
      )
      return this.imageUrlFor(key, file)
    }
    return undefined
  }

  private imageUrlFor(key: string, file: CachedFile): string {
    const existing = this.imageUrls.get(key)
    if (existing !== undefined) return existing
    const url = URL.createObjectURL(this.files.blob(file))
    this.imageUrls.set(key, url)
    return url
  }

  private async readAttachmentBytes(
    sessionId: string,
    attachment: unknown,
  ): Promise<{ data: unknown; contentType?: string; version?: number }> {
    const reference = this.chatRef
    const read = reference?.binding.session.readAttachment
    if (reference === undefined || reference.binding.session === undefined || read === undefined
      || reference.binding.session.sessionId !== sessionId) {
      throw new Error(this.text('imageUnavailable'))
    }
    const result = await read.call(reference.binding.session, attachment)
    if (result === undefined || result === null) throw new Error(this.text('imageUnavailable'))
    if (typeof result === 'object' && (result as { ok?: unknown }).ok === false) {
      const failure = resultErrorMessage(result)
      throw new Error(failure ?? this.text('imageUnavailable'))
    }
    const value = (typeof result === 'object' && (result as { ok?: unknown }).ok === true
      ? (result as { value?: unknown }).value
      : result) as { data?: unknown; attachment?: Record<string, unknown> }
    const valueRecord = isRecord(value) ? value : undefined
    const attachmentRecord = isRecord(attachment) ? attachment : undefined
    const mediaType = textValue(valueRecord?.attachment && isRecord(valueRecord.attachment)
      ? valueRecord.attachment.mediaType
      : undefined) || textValue(attachmentRecord?.mediaType)
    return {
      data: valueRecord?.data ?? value,
      ...(mediaType === '' ? {} : { contentType: mediaType }),
    }
  }


  async stopChat(): Promise<void> {
    const reference = this.chatRef
    const current = this.state.chat
    if (reference === undefined || current === undefined || current.stopping) return
    this.patch({ chat: { ...current, stopping: true } })
    try {
      const cancel = reference.binding.session.cancel
      if (cancel === undefined) throw new Error(this.text('chatUnavailable'))
      const result = await cancel.call(reference.binding.session)
      const failure = resultErrorMessage(result)
      if (failure !== undefined) throw new Error(failure)
      this.toast(this.text('chatStopped'), 'success')
    } catch (error) {
      this.toast(`${this.text('chatStopFailed')} ${errorMessage(error)}`.trim(), 'error')
    } finally {
      const latest = this.state.chat
      if (latest !== undefined) this.patch({ chat: { ...latest, stopping: false } })
      this.syncChat()
    }
  }

  async loadOlderChat(): Promise<void> {
    const reference = this.chatRef
    if (reference === undefined) return
    try {
      await reference.binding.session.loadOlder?.()
      this.syncChat()
    } catch (error) {
      this.toast(`${this.text('chatHistoryFailed')} ${errorMessage(error)}`.trim(), 'error')
    }
  }

  closeChat(): void {
    this.releaseChat()
    this.patch({ chatOpen: false, chat: undefined })
  }

  private releaseChat(): void {
    this.chatGeneration += 1
    this.clearAttachments(true)
    for (const url of this.imageUrls.values()) URL.revokeObjectURL(url)
    this.imageUrls.clear()
    this.chatUnsubscribe?.()
    this.chatSessionUnsubscribe?.()
    this.chatUnsubscribe = undefined
    this.chatSessionUnsubscribe = undefined
    this.chatTarget = undefined
    const reference = this.chatRef
    this.chatRef = undefined
    try { reference?.release() } catch { /* already released */ }
  }

  // ---- Host picker --------------------------------------------------------

  openHostPicker(): void {
    this.patch({ hostPickerOpen: true })
    void this.loadHosts(false)
  }

  closeHostPicker(): void {
    this.patch({ hostPickerOpen: false })
  }

  async loadHosts(force: boolean): Promise<void> {
    if (this.deps.isHostcTunnel === true) {
      this.patch({
        hosts: [],
        hostsLoading: false,
        hostsError: this.text('hostsTunnelHint'),
      })
      return
    }
    if (this.state.hostsLoading && !force) return
    if (this.deps.control === undefined) {
      this.patch({ hostsLoading: false, hostsError: this.text('hostsUnavailable') })
      return
    }
    this.patch({ hostsLoading: true, hostsError: undefined })
    try {
      const devices = await this.deps.control<RemoteDeviceLike[]>('devices')
      const hosts = Array.isArray(devices)
        ? devices.filter((device): device is RemoteDeviceLike =>
          typeof device === 'object' && device !== null
          && typeof (device as RemoteDeviceLike).deviceId === 'string'
          && typeof (device as RemoteDeviceLike).name === 'string')
        : []
      this.patch({ hosts, hostsLoading: false })
    } catch (error) {
      this.patch({
        hostsLoading: false,
        hostsError: `${this.text('hostsAuthHint')} ${errorMessage(error)}`.trim(),
      })
    }
  }

  openRemoteLogin(): void {
    this.patch({ hostPickerOpen: false })
    try { this.deps.openRemote?.() } catch { /* the original popup may be unavailable */ }
  }

  async connectHost(deviceId: string | undefined): Promise<void> {
    if (this.state.connectingHost !== undefined) return
    if (this.deps.isHostcTunnel === true) {
      this.toast(this.text('hostsTunnelHint'), 'error')
      return
    }
    if (this.deps.control === undefined) {
      this.toast(this.text('hostsUnavailable'), 'error')
      return
    }
    const connecting = deviceId ?? 'local'
    this.patch({ connectingHost: connecting, hostsError: undefined })
    try {
      await this.deps.control('mode.set', deviceId === undefined
        ? { mode: 'local' }
        : { mode: 'remote', targetDeviceId: deviceId })
      try { sessionStorage.setItem(LITE_REOPEN_KEY, '1') } catch { /* storage may be blocked */ }
      this.patch({ hostPickerOpen: false })
      if (typeof location !== 'undefined') location.reload()
    } catch (error) {
      this.patch({
        connectingHost: undefined,
        hostsError: `${this.text('hostsConnectFailed')} ${errorMessage(error)}`.trim(),
      })
      this.toast(`${this.text('hostsConnectFailed')} ${errorMessage(error)}`.trim(), 'error')
    }
  }

  async loadDetail(sessionId: string): Promise<void> {
    const hostKey = this.state.hostKey
    const cached = this.cache.peekDetail(hostKey, sessionId)
    if (cached !== undefined) {
      if (this.state.selectedSessionId === sessionId) this.patch({ detail: cached, detailLoading: false })
      return
    }
    this.patch({ detailLoading: true })
    const stored = await this.cache.readDetail(hostKey, sessionId)
    if (this.disposed || this.state.hostKey !== hostKey || this.state.selectedSessionId !== sessionId) return
    if (stored !== undefined) {
      this.patch({ detail: stored, detailLoading: false })
    }
    const taskId = this.detailTaskId(hostKey, sessionId)
    this.scheduler.enqueue({
      id: taskId,
      priority: stored === undefined ? 0 : 3,
      label: this.sessionLabel(hostKey, sessionId),
      run: signal => this.cacheDetail(hostKey, sessionId, signal, true),
    })
  }

  private promoteSession(sessionId: string): void {
    const hostKey = this.state.hostKey
    if (this.cache.hasDetail(hostKey, sessionId)) return
    this.scheduler.enqueue({
      id: this.detailTaskId(hostKey, sessionId),
      priority: 0,
      label: this.sessionLabel(hostKey, sessionId),
      run: signal => this.cacheDetail(hostKey, sessionId, signal, true),
    })
  }

  private sessionLabel(hostKey: string, sessionId: string): string {
    return this.cache.read(hostKey).sessions.find(session => session.id === sessionId)?.displayTitle
      ?? sessionId
  }

  async selectModel(input: LitePendingModel): Promise<void> {
    const pending: LitePendingModel = input
    const generation = ++this.modelGeneration
    this.patch({ pendingModel: pending })
    const remote = this.deps.remote()
    if (remote?.session?.selectModel === undefined) {
      this.patch({ pendingModel: undefined })
      this.toast(this.text('modelFailed'), 'error')
      return
    }
    try {
      const result = await remote.session.selectModel({
        sessionId: input.sessionId,
        provider: input.provider,
        model: input.model,
        ...(input.reasoningEffort === undefined ? {} : { reasoningEffort: input.reasoningEffort }),
      })
      if (generation !== this.modelGeneration) return
      if (isRemoteFailure(result)) throw new Error(errorMessage(result))
      const hostKey = this.state.hostKey
      const current = this.cache.read(hostKey).sessions.find(session => session.id === input.sessionId)
      const projectionValues = {
        ...(current?.projectionValues ?? {}),
        modelSelection: {
          lastUsed: { provider: input.provider, model: input.model, ...(input.reasoningEffort === undefined ? {} : { reasoningEffort: input.reasoningEffort }) },
          next: { provider: input.provider, model: input.model, ...(input.reasoningEffort === undefined ? {} : { reasoningEffort: input.reasoningEffort }) },
        },
      }
      this.cache.mergeDetail(hostKey, {
        sessionId: input.sessionId,
        projectionValues,
        fetchedAt: Date.now(),
      })
      const selected = this.state.hostKey === hostKey && this.state.selectedSessionId === input.sessionId
      this.patch({
        pendingModel: undefined,
        ...(selected ? { detail: this.cache.peekDetail(hostKey, input.sessionId) } : {}),
      })
      this.toast(this.text('modelUpdated'), 'success')
    } catch (error) {
      if (generation !== this.modelGeneration) return
      this.patch({ pendingModel: undefined })
      this.toast(`${this.text('modelFailed')} ${errorMessage(error)}`.trim(), 'error')
    }
  }

  cacheNow(): void {
    this.scheduler.resume()
    this.enqueueModels(true)
    this.enqueueDetails(true)
    if (this.state.selectedSessionId !== undefined) {
      this.promoteSession(this.state.selectedSessionId)
      this.enqueueFilesForSession(this.state.selectedSessionId, 1)
    }
    if (this.schedulerView().queued === 0) this.toast(this.text('allCached'), 'info')
    else this.toast(this.text('cacheNowToast'), 'info')
  }

  toggleCache(): void {
    if (this.scheduler.snapshot().paused) {
      this.scheduler.resume()
      this.toast(this.text('cacheResumedToast'), 'info')
    } else {
      this.scheduler.pause()
      this.toast(this.text('cachePausedToast'), 'info')
    }
  }

  async refresh(): Promise<void> {
    try { await this.deps.sessions.refresh?.() } catch { /* surfaced by the store */ }
    await this.loadModels(true)
  }

  clearCache(): void {
    this.cache.clear(this.state.hostKey)
    this.patch({ detail: undefined, detailLoading: false })
    this.toast(this.text('cacheCleared'), 'success')
  }

  async loadModels(force: boolean): Promise<void> {
    const hostKey = this.state.hostKey
    const remote = this.deps.remote()
    if (remote?.models?.catalog === undefined) return
    this.patch({ modelLoading: true })
    try {
      const result = await remote.models.catalog()
      if (isRemoteFailure(result)) throw new Error(errorMessage(result))
      const value = remoteValue(result)
      const catalog = normalizeCatalog(value)
      if (catalog === undefined) throw new Error('The Host returned an unsupported model catalog.')
      this.cache.setModels(hostKey, catalog)
      if (force) this.toast(this.text('refreshDone'), 'success')
    } catch (error) {
      if (force) this.toast(`${this.text('modelFailed')} ${errorMessage(error)}`.trim(), 'error')
    } finally {
      this.patch({ modelLoading: false })
    }
  }

  /** Cache one known workspace file immediately (also used by diagnostics). */
  async cacheFileNow(sessionId: string, path: string): Promise<{ bytes: number; contentType: string }> {
    const files = this.deps.remote()?.workspaceFiles
    if (files === undefined) throw new Error(this.text('fileCacheFailed'))
    const file = await this.files.ensure(this.state.hostKey, sessionId, path, () => files)
    return { bytes: file.bytes, contentType: file.contentType }
  }

  async cacheSessionFiles(sessionId: string): Promise<void> {
    const count = this.enqueueFilesForSession(sessionId, 1)
    if (count === 0) {
      this.toast(this.text('allCached'), 'info')
      return
    }
    this.scheduler.resume()
    this.toast(this.text('fileQueued'), 'info')
  }

  // ---- prefetch -----------------------------------------------------------

  private scheduleSync(): void {
    if (this.disposed) return
    if (this.syncTimer !== undefined) clearTimeout(this.syncTimer)
    this.syncTimer = setTimeout(() => {
      this.syncTimer = undefined
      this.syncLive()
    }, 260)
  }

  private syncLive(): void {
    if (this.disposed) return
    try { this.syncLiveUnsafe() } catch (error) { console.warn('ds-harness-remote: lite sync failed', error) }
  }

  private syncLiveUnsafe(): void {
    const hostKey = this.state.hostKey
    const workspaces = this.deps.workspaces.list.getSnapshot()
    const sessions = this.deps.sessions.list.getSnapshot()
    const workspaceItems = Array.isArray(workspaces.items) ? workspaces.items as Record<string, unknown>[] : undefined
    const sessionIds = Array.isArray(sessions.ids) ? sessions.ids as string[] : undefined
    const byId = isRecord(sessions.byId) ? sessions.byId as Record<string, Record<string, unknown>> : undefined
    const workspaceReady = workspaceItems !== undefined
      && (workspaces.phase === 'ready' || workspaceItems.length > 0)
    const sessionReady = sessionIds !== undefined && byId !== undefined
      && (sessions.phase === 'ready' || sessionIds.length > 0)
    const rows = sessionReady
      ? sessionIds.map(id => ({ ...(byId[id] ?? {}), id })).filter(row => typeof row.id === 'string')
      : undefined
    const signature = JSON.stringify({
      w: workspaceReady ? workspaceItems.map(item => [item.workspaceId, item.title, item.path, item.sessionIds, item.updatedAt]) : null,
      s: rows === undefined ? null : rows.map(row => [row.id, row.title, row.displayTitle, row.updatedAt, row.running, row.blank, row.projectionValues?.modelSelection]),
      a: workspaces.archivedSessionIds,
      p: workspaces.pinnedSessionIds,
      ws: workspaces.state,
      ss: sessions.state,
    })
    if (signature === this.lastSyncSignature) return
    this.lastSyncSignature = signature
    this.cache.setLive(hostKey, {
      ...(workspaceReady ? { workspaces: workspaceItems } : {}),
      ...(rows === undefined ? {} : { sessions: rows }),
      ...(Array.isArray(workspaces.archivedSessionIds) ? { archivedSessionIds: workspaces.archivedSessionIds as string[] } : {}),
      ...(Array.isArray(workspaces.pinnedSessionIds) ? { pinnedSessionIds: workspaces.pinnedSessionIds as string[] } : {}),
      workspaceState: workspaceState(workspaces.state),
      sessionState: workspaceState(sessions.state),
    })
    if (workspaceReady) this.workspacesByHost.set(hostKey, this.cache.read(hostKey).workspaces.slice())
    if (rows !== undefined) this.sessionsByHost.set(hostKey, this.cache.read(hostKey).sessions.slice())
    if (this.state.selectedWorkspaceId !== undefined
      && !this.cache.read(hostKey).workspaces.some(workspace => workspace.workspaceId === this.state.selectedWorkspaceId)) {
      this.patch({ selectedWorkspaceId: undefined })
    }
    if (this.state.selectedSessionId !== undefined
      && !this.cache.read(hostKey).sessions.some(session => session.id === this.state.selectedSessionId)) {
      this.patch({ selectedSessionId: undefined, detail: undefined })
    }
    this.enqueueModels(false)
    this.enqueueDetails(false)
    this.enqueueSelectedFiles()
  }

  private enqueueModels(force: boolean): void {
    const hostKey = this.state.hostKey
    if (this.deps.remote()?.models?.catalog === undefined) return
    const index = this.cache.read(hostKey)
    if (!force && modelsAreFresh(index)) return
    this.scheduler.enqueue({
      id: `models:${hostKey}`,
      priority: 1,
      label: 'model catalog',
      run: async signal => {
        if (signal.aborted) return
        const remote = this.deps.remote()
        if (remote?.models?.catalog === undefined) return
        const result = await remote.models.catalog()
        if (signal.aborted) return
        if (isRemoteFailure(result)) throw new Error(errorMessage(result))
        const catalog = normalizeCatalog(remoteValue(result))
        if (catalog === undefined) throw new Error('Unsupported model catalog')
        this.cache.setModels(hostKey, catalog)
      },
    })
  }

  private enqueueDetails(force: boolean): void {
    if (this.scheduler.snapshot().paused) return
    const hostKey = this.state.hostKey
    const status = this.state.status
    if (status?.mode === 'remote' && status.connected === false) return
    const sessions = this.cache.read(hostKey).sessions
    if (sessions.length === 0) return
    const selectedSession = this.state.selectedSessionId
    const selectedWorkspace = this.state.selectedWorkspaceId
    const workspaceIds = workspaceMap(this.cache.read(hostKey).workspaces)
    const recent = [...sessions].sort((left, right) => right.updatedAt - left.updatedAt)
    const recentIds = new Set(recent.slice(0, MAX_RECENT_PRIORITY).map(session => session.id))
    let count = 0
    for (const session of recent.slice(0, MAX_PREFETCH_SESSIONS)) {
      if (count >= 160) break
      if (!force && this.cache.hasDetail(hostKey, session.id)) continue
      if (this.scheduler.has(this.detailTaskId(hostKey, session.id))) continue
      const workspaceId = workspaceIds.get(session.id)
      const priority = session.id === selectedSession
        ? 0
        : selectedWorkspace !== undefined && workspaceId === selectedWorkspace
          ? 2
          : recentIds.has(session.id) ? 3 : 5
      this.scheduler.enqueue({
        id: this.detailTaskId(hostKey, session.id),
        priority,
        label: session.displayTitle,
        run: signal => this.cacheDetail(hostKey, session.id, signal, false),
      })
      count += 1
    }
  }

  private detailTaskId(hostKey: string, sessionId: string): string {
    return `detail:${hostKey}:${sessionId}`
  }

  private async cacheDetail(hostKey: string, sessionId: string, signal: AbortSignal, selected: boolean): Promise<void> {
    try {
      if (signal.aborted) return
      await this.deps.sessions.refreshProjections?.(sessionId)
      if (signal.aborted) return
      const snapshot = this.deps.sessions.list.getSnapshot()
      const byId = isRecord(snapshot.byId) ? snapshot.byId as Record<string, Record<string, unknown>> : undefined
      const row = byId?.[sessionId]
      if (row === undefined) {
        const error = Object.assign(new Error('The session is no longer listed.'), { permanent: true })
        throw error
      }
      const detail: LiteDetail = {
        sessionId,
        ...(isRecord(row.projectionValues) ? { projectionValues: row.projectionValues } : {}),
        fetchedAt: Date.now(),
      }
      this.cache.mergeDetail(hostKey, detail)
      if (selected && this.state.selectedSessionId === sessionId && this.state.hostKey === hostKey) {
        this.patch({ detail, detailLoading: false })
      }
    } catch (error) {
      if (selected && this.state.selectedSessionId === sessionId && this.state.hostKey === hostKey) {
        this.patch({ detailLoading: false })
      }
      throw error
    }
  }

  private enqueueSelectedFiles(): void {
    const sessionId = this.state.selectedSessionId
    if (sessionId === undefined) return
    this.enqueueFilesForSession(sessionId, 2)
  }

  // ---- files --------------------------------------------------------------

  private enqueueFilesForSession(sessionId: string, priority: number): number {
    const hostKey = this.state.hostKey
    const conversation = this.deps.uiConversation()
    const binding = conversation?.binding?.(sessionId)
    const target = binding?.target?.('chat')
    const snapshot = target?.getSnapshot?.()
    const nodes = snapshot?.nodes
    if (nodes?.values === undefined) return 0
    let count = 0
    const seen = new Set<string>()
    for (const node of nodes.values()) {
      const data = isRecord(node) && isRecord(node.data) ? node.data : undefined
      const content = Array.isArray(data?.content) ? data.content : undefined
      if (content === undefined) continue
      for (const block of content) {
        const ref = messageFileAttachment(block)
        if (ref === undefined) continue
        const path = messageFilePath(ref)
        if (seen.has(path) || this.files.peek(hostKey, sessionId, path) !== undefined) continue
        seen.add(path)
        this.enqueueFile(hostKey, sessionId, path, priority)
        count += 1
      }
    }
    return count
  }

  private enqueueFile(hostKey: string, sessionId: string, path: string, priority: number): void {
    if (path.length === 0 || path.length > 4096) return
    if (this.files.peek(hostKey, sessionId, path) !== undefined) return
    const id = `file:${hostKey}:${sessionId}:${path}`
    if (this.scheduler.has(id)) return
    this.scheduler.enqueue({
      id,
      priority,
      label: fileNameOf(path),
      run: signal => this.cacheFile(hostKey, sessionId, path, signal),
    })
  }

  private async cacheFile(hostKey: string, sessionId: string, path: string, signal: AbortSignal): Promise<void> {
    if (signal.aborted) return
    const files = this.deps.remote()?.workspaceFiles
    if (files === undefined) throw new Error('Remote files are unavailable.')
    await this.files.ensure(hostKey, sessionId, path, () => files, signal)
  }

  private installFileObserver(): void {
    if (typeof MutationObserver === 'undefined') return
    this.observer = new MutationObserver(() => {
      if (this.scanTimer !== undefined) return
      this.scanTimer = setTimeout(() => {
        this.scanTimer = undefined
        this.scanVisibleFiles()
      }, 420)
    })
    this.observer.observe(document.body, { childList: true, subtree: true })
    this.scanVisibleFiles()
  }

  private scanVisibleFiles(): void {
    if (this.disposed) return
    if (this.state.status?.mode === 'remote' && this.state.status.connected === false) return
    const hostKey = this.state.hostKey
    let queued = 0
    for (const card of Array.from(document.querySelectorAll<HTMLElement>('[data-presented-file]'))) {
      const trigger = card.querySelector<HTMLElement>('button[title]')
      const sessionId = card.closest<HTMLElement>('[data-conversation-session]')?.getAttribute('data-conversation-session')
      const path = trigger?.getAttribute('title') ?? undefined
      if (sessionId === undefined || path === undefined || path === '') continue
      if (this.files.peek(hostKey, sessionId, path) !== undefined) continue
      this.enqueueFile(hostKey, sessionId, path, sessionId === this.state.selectedSessionId ? 1 : 4)
      queued += 1
      if (queued >= 24) break
    }
    const sessionId = document.querySelector<HTMLElement>('[data-conversation-session]')?.getAttribute('data-conversation-session')
    if (sessionId !== undefined && document.querySelector('[data-message-attachments]') !== null) {
      this.enqueueFilesForSession(sessionId, 4)
    }
  }

  // ---- toasts -------------------------------------------------------------

  toast(text: string, kind: LiteToast['kind'] = 'info'): void {
    if (text.trim() === '') return
    const item: LiteToast = { id: ++this.toastSequence, text, kind }
    this.toastItems.push(item)
    if (this.toastItems.length > 3) this.toastItems.shift()
    this.toasts.emit()
    this.notify()
    setTimeout(() => {
      const at = this.toastItems.findIndex(candidate => candidate.id === item.id)
      if (at >= 0) this.toastItems.splice(at, 1)
      this.toasts.emit()
      this.notify()
    }, 3600)
  }

  getToasts(): readonly LiteToast[] {
    return this.toastItems
  }

  // ---- text helpers -------------------------------------------------------

  text(key: LiteTextKey): string {
    return this.deps.locale.getLocale().active === 'zh'
      ? ZH[key] ?? key
      : EN[key] ?? key
  }

  get lang(): 'zh' | 'en' {
    return this.deps.locale.getLocale().active === 'zh' ? 'zh' : 'en'
  }

  // ---- page data ----------------------------------------------------------

  cachedIndex(): LiteIndex {
    return this.cache.read(this.state.hostKey)
  }

  liveWorkspaces(): readonly LiteWorkspace[] {
    const snapshot = this.deps.workspaces.list.getSnapshot()
    if (snapshot === this.lastWorkspacesSnapshot && this.lastWorkspacesRows !== undefined) {
      return this.lastWorkspacesRows
    }
    const items = Array.isArray(snapshot.items) ? snapshot.items as unknown[] : []
    const normalized = items
      .map(item => normalizeWorkspace(item))
      .filter((item): item is LiteWorkspace => item !== undefined)
    let rows: readonly LiteWorkspace[]
    if (normalized.length > 0 || snapshot.phase === 'ready') {
      if (normalized.length > 0) this.workspacesByHost.set(this.state.hostKey, normalized)
      rows = normalized.length > 0 ? normalized : this.workspacesByHost.get(this.state.hostKey) ?? []
    } else {
      rows = this.cache.read(this.state.hostKey).workspaces
    }
    this.lastWorkspacesSnapshot = snapshot
    this.lastWorkspacesRows = rows
    return rows
  }

  liveSessions(): readonly LiteSession[] {
    const snapshot = this.deps.sessions.list.getSnapshot()
    if (snapshot === this.lastSessionsSnapshot && this.lastSessionsRows !== undefined) {
      return this.lastSessionsRows
    }
    const ids = Array.isArray(snapshot.ids) ? snapshot.ids as string[] : []
    const byId = isRecord(snapshot.byId) ? snapshot.byId as Record<string, Record<string, unknown>> : {}
    const normalized = ids
      .map(id => normalizeSession({ ...(byId[id] ?? {}), id }))
      .filter((item): item is LiteSession => item !== undefined)
    let rows: readonly LiteSession[]
    if (normalized.length > 0 || snapshot.phase === 'ready') {
      if (normalized.length > 0) this.sessionsByHost.set(this.state.hostKey, normalized)
      rows = normalized.length > 0 ? normalized : this.sessionsByHost.get(this.state.hostKey) ?? []
    } else {
      rows = this.cache.read(this.state.hostKey).sessions
    }
    this.lastSessionsSnapshot = snapshot
    this.lastSessionsRows = rows
    return rows
  }

  /** Cache detail peek used by the page before the async IDB read settles. */
  peekDetail(sessionId: string): LiteDetail | undefined {
    return this.cache.peekDetail(this.state.hostKey, sessionId)
  }
}

// ---- pure helpers ---------------------------------------------------------

export type LiteTextKey = keyof typeof EN

const ZH: Record<LiteTextKey, string> = {
  openFailed: '打开失败。',
  refreshDone: '已刷新。',
  ...{
    title: '远程轻量界面',
    subtitle: '只显示工作区、会话与模型；数据优先来自本机缓存',
    tabsWorkspaces: '工作区', tabsSessions: '会话', tabsModels: '模型',
    search: '搜索工作区、会话或模型', allSessions: '全部会话', open: '打开', openFull: '打开完整对话',
    openWorkspace: '打开工作区', openSession: '打开会话', viewSessions: '查看会话', cachePaused: '缓存已暂停',
    pauseCache: '暂停后台缓存', resumeCache: '继续后台缓存', cacheNow: '立即缓存', clearCache: '清除缓存',
    clearCacheConfirm: '清除本机的远程轻量缓存？会话仍保留在远端。', cacheCleared: '本机缓存已清除。',
    cacheSummary: '缓存 {sessions} 个会话 · {details} 个详情 · {models} 个模型', cacheIdle: '后台缓存空闲',
    cacheQueue: '队列 {count}', cacheRunning: '正在缓存：{label}', cacheLastSync: '上次同步 {time}',
    cacheNever: '尚未同步', online: '已连接', offline: '离线', localHost: '本机', remoteHost: '远程主机',
    noWorkspaces: '还没有工作区。连接远程主机后会自动缓存。', noSessions: '没有匹配的会话。',
    noModels: '尚未读取到模型目录。', loading: '读取中…', cached: '本地缓存', live: '实时', notCached: '未缓存',
    model: '模型', defaultModel: '默认模型', selectSessionForModel: '先选择一个会话，才能切换它的模型。',
    selectModel: '选择模型', modelUpdated: '模型已切换。', modelFailed: '模型切换失败。', reasoning: '推理强度',
    reasoningDefault: '默认', workspace: '工作区', sessionCount: '共 {count} 个会话', updated: '更新于 {time}',
    running: '运行中', idle: '空闲', blank: '空白会话', details: '会话详情',
    detailsHint: '点击左侧或中间的会话查看缓存详情。', detailsLoading: '正在从远端读取会话详情…',
    detailsCached: '详情已缓存', lastTurn: '最近轮次', cwd: '目录', parent: '父会话', path: '路径',
    sessionsHint: '会话元数据会立即从本机缓存显示，同时在空闲时后台补齐。',
    workspacesHint: '工作区来自本机快照与缓存；点击即可查看其中的会话。',
    modelsHint: '模型目录会缓存在本机，切换只影响当前会话。',
    filesCached: '已缓存 {count} 个文件（{size}）',
    filesHint: '交付产物与消息附件在空闲时会预取到本机，右键菜单可直接打开本地副本。',
    cacheFiles: '缓存本会话文件', fileQueued: '已加入本地缓存队列。', fileCached: '文件已缓存到本机。',
    fileCacheFailed: '文件缓存失败。', openCached: '打开本地副本', saveCached: '保存本地副本',
    openAndCache: '打开并缓存到本机', saveAndCache: '缓存并保存到本机', cacheNowToast: '已开始优先缓存。',
    cachePausedToast: '后台缓存已暂停。', cacheResumedToast: '后台缓存已继续。', allCached: '没有需要补缓存的会话。',
    refresh: '刷新', localOnlyNotice: '当前是本机工作区；连接远程主机后会自动启用后台缓存。',
    archive: '归档', archived: '已归档', pinned: '置顶', copyPath: '复制路径', copied: '已复制。',
    searchModels: '搜索模型', providerFailures: '部分提供方读取失败', noMatch: '没有匹配结果。', retry: '重试',
    close: '关闭', closeLabel: '关闭轻量界面', openLite: '轻量界面', backToChat: '返回对话',
    chatUnavailable: '对话服务暂不可用。', newSession: '新建会话', newSessionFailed: '新建会话失败。', attachUnavailable: '附件传输服务不可用。', attachFailed: '附件上传失败。', attachUploading: '附件仍在上传，请稍候。', attachAdd: '添加附件', attachRemove: '移除附件', download: '下载', downloadStarted: '开始下载远端文件…', downloadDone: '文件已保存到本机。', downloadFailed: '下载失败。', downloadUnavailable: '该文件地址无法下载。', imageUnavailable: '图片读取失败。', imageLoading: '图片加载中…', chatLoading: '正在加载对话…', chatEmpty: '还没有消息，发送第一条消息开始对话。',
    chatSendFailed: '发送失败。', chatStopped: '已请求停止本轮。', chatStopFailed: '停止失败。', chatHistoryFailed: '加载更早历史失败。',
    chatPlaceholder: '输入消息，Enter 发送，Shift+Enter 换行…', chatSend: '发送', chatStop: '停止', chatBack: '返回会话列表',
    chatOlder: '加载更早的消息', chatReasoning: '思考过程', chatThinking: '正在思考…', chatPending: '发送中',
    chatFull: '完整界面', chatNoSession: '先选择一个会话。', chatOnlyText: '基础模式仅发送文本消息。',
    switchHost: '切换主机', hostsTitle: '选择远程主机', hostsHint: '远程主机列表由原插件的设备发现提供。',
    hostsLocal: '本机', hostsCurrent: '当前', hostsConnect: '连接', hostsConnecting: '连接中…', hostsLogin: '登录 / 配对远程账号',
    hostsRefresh: '刷新主机', hostsEmpty: '没有发现可用的远程主机。', hostsAuthHint: '需要先在原 Remote 面板登录或完成设备配对。',
    hostsUnavailable: '主机发现服务不可用。', hostsTunnelHint: '当前页面通过远程 Web 隧道打开，不能在此切换 Host。',
    hostsConnectFailed: '连接主机失败。', hostsClose: '关闭', hostOnline: '在线', hostOffline: '离线',
  },
} as Record<LiteTextKey, string>

const EN: Record<string, string> = {
  openFailed: 'Could not open it.',
  refreshDone: 'Refreshed.',
  title: 'Remote Lite',
  subtitle: 'Workspaces, sessions and models only — cached locally first',
  tabsWorkspaces: 'Workspaces', tabsSessions: 'Sessions', tabsModels: 'Models',
  search: 'Search workspaces, sessions or models', allSessions: 'All sessions', open: 'Open', openFull: 'Open full conversation',
  openWorkspace: 'Open workspace', openSession: 'Open session', viewSessions: 'View sessions', cachePaused: 'Caching paused',
  pauseCache: 'Pause background cache', resumeCache: 'Resume background cache', cacheNow: 'Cache now', clearCache: 'Clear cache',
  clearCacheConfirm: 'Clear the local Remote Lite cache? Remote sessions are untouched.', cacheCleared: 'Local cache cleared.',
  cacheSummary: '{sessions} sessions · {details} details · {models} models cached', cacheIdle: 'Background cache idle',
  cacheQueue: '{count} queued', cacheRunning: 'Caching: {label}', cacheLastSync: 'Last sync {time}', cacheNever: 'Not synced yet',
  online: 'Connected', offline: 'Offline', localHost: 'This device', remoteHost: 'Remote Host',
  noWorkspaces: 'No workspaces yet. Connect a Remote Host to start caching.', noSessions: 'No matching sessions.',
  noModels: 'The model catalog has not been read yet.', loading: 'Loading…', cached: 'Local cache', live: 'Live', notCached: 'Not cached',
  model: 'Model', defaultModel: 'Default model', selectSessionForModel: 'Select a session before switching its model.',
  selectModel: 'Select model', modelUpdated: 'Model switched.', modelFailed: 'Could not switch the model.', reasoning: 'Reasoning',
  reasoningDefault: 'Default', workspace: 'Workspace', sessionCount: '{count} sessions', updated: 'Updated {time}',
  running: 'Running', idle: 'Idle', blank: 'Blank session', details: 'Session detail',
  detailsHint: 'Pick a session to see its cached detail.', detailsLoading: 'Reading session detail from the Host…',
  detailsCached: 'Detail cached', lastTurn: 'Last turn', cwd: 'Directory', parent: 'Parent', path: 'Path',
  sessionsHint: 'Session metadata paints from the local cache, then fills in while idle.',
  workspacesHint: 'Workspaces come from live snapshots and the local cache.',
  modelsHint: 'The model catalog is cached locally; switching affects the selected session only.',
  filesCached: '{count} files cached ({size})',
  filesHint: 'Deliverables and attachments are prefetched while idle; the context menu opens the local copy.',
  cacheFiles: 'Cache this session’s files', fileQueued: 'Added to the local cache queue.', fileCached: 'File cached locally.',
  fileCacheFailed: 'File caching failed.', openCached: 'Open local copy', saveCached: 'Save local copy',
  openAndCache: 'Open and cache locally', saveAndCache: 'Cache and save locally', cacheNowToast: 'Priority caching started.',
  cachePausedToast: 'Background caching paused.', cacheResumedToast: 'Background caching resumed.', allCached: 'No sessions need caching.',
  refresh: 'Refresh', localOnlyNotice: 'This is the local workspace. Background caching turns on after you connect a Remote Host.',
  archive: 'Archive', archived: 'Archived', pinned: 'Pinned', copyPath: 'Copy path', copied: 'Copied.',
  searchModels: 'Search models', providerFailures: 'Some providers failed', noMatch: 'No matches.', retry: 'Retry',
  close: 'Close', closeLabel: 'Close Remote Lite', openLite: 'Lite UI', backToChat: 'Back to conversation',
  chatUnavailable: 'Chat is unavailable.', newSession: 'New session', newSessionFailed: 'Could not create a session.', attachUnavailable: 'Attachment transfer is unavailable.', attachFailed: 'Attachment upload failed.', attachUploading: 'Attachments are still uploading.', attachAdd: 'Add attachment', attachRemove: 'Remove attachment', download: 'Download', downloadStarted: 'Downloading the remote file…', downloadDone: 'File saved locally.', downloadFailed: 'Download failed.', downloadUnavailable: 'This file address cannot be downloaded.', imageUnavailable: 'Could not read the image.', imageLoading: 'Loading image…', chatLoading: 'Loading conversation…', chatEmpty: 'No messages yet. Send one to start.',
  chatSendFailed: 'Could not send.', chatStopped: 'Stop requested.', chatStopFailed: 'Could not stop.', chatHistoryFailed: 'Could not load older history.',
  chatPlaceholder: 'Send a message. Enter sends, Shift+Enter adds a line…', chatSend: 'Send', chatStop: 'Stop', chatBack: 'Back to sessions',
  chatOlder: 'Load older messages', chatReasoning: 'Reasoning', chatThinking: 'Thinking…', chatPending: 'Sending',
  chatFull: 'Full UI', chatNoSession: 'Select a session first.', chatOnlyText: 'Basic mode sends text only.',
  switchHost: 'Switch Host', hostsTitle: 'Choose a Remote Host', hostsHint: 'The Host list comes from the original plugin’s device discovery.',
  hostsLocal: 'This device', hostsCurrent: 'Current', hostsConnect: 'Connect', hostsConnecting: 'Connecting…', hostsLogin: 'Sign in / pair account',
  hostsRefresh: 'Refresh Hosts', hostsEmpty: 'No Remote Hosts found.', hostsAuthHint: 'Sign in or complete device pairing in the original Remote panel first.',
  hostsUnavailable: 'Host discovery is unavailable.', hostsTunnelHint: 'This page runs through the Remote Web tunnel and cannot switch Hosts.',
  hostsConnectFailed: 'Could not connect to the Host.', hostsClose: 'Close', hostOnline: 'Online', hostOffline: 'Offline',
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function normalizeWorkspace(value: unknown): LiteWorkspace | undefined {
  if (!isRecord(value) || typeof value.workspaceId !== 'string' || typeof value.path !== 'string') return undefined
  return {
    workspaceId: value.workspaceId,
    path: value.path,
    title: typeof value.title === 'string' && value.title !== '' ? value.title : value.path,
    sessionIds: Array.isArray(value.sessionIds) ? value.sessionIds.filter((item): item is string => typeof item === 'string') : [],
    createdAt: typeof value.createdAt === 'string' ? value.createdAt : '',
    updatedAt: typeof value.updatedAt === 'string' ? value.updatedAt : '',
  }
}

function normalizeSession(value: unknown): LiteSession | undefined {
  if (!isRecord(value) || typeof value.id !== 'string') return undefined
  return {
    id: value.id,
    ...(typeof value.title === 'string' && value.title !== '' ? { title: value.title } : {}),
    displayTitle: typeof value.displayTitle === 'string' && value.displayTitle !== '' ? value.displayTitle : value.id,
    ...(typeof value.cwd === 'string' ? { cwd: value.cwd } : {}),
    ...(typeof value.parentId === 'string' ? { parentId: value.parentId } : {}),
    ...(typeof value.origin === 'string' ? { origin: value.origin } : {}),
    updatedAt: typeof value.updatedAt === 'number' ? value.updatedAt : 0,
    running: value.running === true,
    blank: value.blank === true,
    ...(typeof value.formatStatus === 'string' ? { formatStatus: value.formatStatus } : {}),
    ...(isRecord(value.projectionValues) ? { projectionValues: value.projectionValues } : {}),
  }
}

function workspaceState(value: unknown): LiteIndex['workspaceState'] {
  return value === 'loading' || value === 'error' ? value : 'idle'
}

function workspaceMap(workspaces: readonly LiteWorkspace[]): Map<string, string> {
  const map = new Map<string, string>()
  for (const workspace of workspaces) {
    for (const sessionId of workspace.sessionIds) map.set(sessionId, workspace.workspaceId)
  }
  return map
}

function isRemoteFailure(value: unknown): boolean {
  return isRecord(value) && value.ok === false
}

function remoteValue(value: unknown): unknown {
  return isRecord(value) && value.ok === true ? value.value : value
}


function textValue(value: unknown): string {
  return typeof value === 'string' ? value : ''
}

function extensionOf(mediaType: string): string {
  switch (mediaType.toLowerCase().split(';')[0]?.trim()) {
    case 'image/png': return 'png'
    case 'image/jpeg': case 'image/jpg': return 'jpg'
    case 'image/gif': return 'gif'
    case 'image/webp': return 'webp'
    case 'image/svg+xml': return 'svg'
    default: return 'bin'
  }
}

function imageUrlKey(hostKey: string, sessionId: string, path: string): string {
  return `${hostKey}\u0000${sessionId}\u0000${path}`
}

/**
 * Resolve a Markdown/attachment image to a Session-relative or absolute path.
 * Full HTTP/data/blob URLs are left to the browser; custom DSH addresses name
 * their own Session.
 */
function imagePathOf(src: string, sessionId: string): { sessionId: string; path: string } | undefined {
  if (src === '') return undefined
  if (src.startsWith('dsh-resource://file/session/')) {
    const rest = src.slice('dsh-resource://file/session/'.length)
    const slash = rest.indexOf('/')
    if (slash <= 0) return undefined
    try {
      return {
        sessionId: decodeURIComponent(rest.slice(0, slash)),
        path: rest.slice(slash + 1).split('/').map(segment => decodeURIComponent(segment)).join('/'),
      }
    } catch {
      return undefined
    }
  }
  let path = src
  try { path = decodeURIComponent(path) } catch { /* keep the literal source */ }
  if (path.startsWith('file://')) path = path.slice('file://'.length)
  if (/^[a-z][a-z0-9+.-]*:/i.test(path)) return undefined
  return { sessionId, path }
}

function localPathOf(src: string): string | undefined {
  const parsed = imagePathOf(src, '')
  if (parsed !== undefined) return parsed.path
  if (/^[a-z][a-z0-9+.-]*:/i.test(src)) return undefined
  return src
}

function isOnlineStatus(status: RemoteStatusLike | undefined): boolean {
  // Local mode has no Remote carrier; `connected: false` there describes the
  // dormant Remote channel, not an unavailable local Host.
  return status === undefined || status.mode !== 'remote' || status.connected !== false
}

function errorMessage(value: unknown): string {
  if (!isRecord(value)) return String(value ?? '')
  const error = value.error
  if (isRecord(error) && typeof error.message === 'string') return error.message
  if (typeof value.message === 'string') return value.message
  return ''
}

function normalizeCatalog(value: unknown): LiteModelCatalog | undefined {
  if (!isRecord(value) || !Array.isArray(value.groups)) return undefined
  const groups = value.groups
    .filter((group): group is Record<string, unknown> => isRecord(group)
      && typeof group.id === 'string' && Array.isArray(group.models))
    .map(group => ({
      id: group.id as string,
      name: typeof group.name === 'string' ? group.name : group.id as string,
      models: (group.models as unknown[])
        .filter((model): model is Record<string, unknown> => isRecord(model) && typeof model.id === 'string')
        .map(model => ({
          id: model.id as string,
          name: typeof model.name === 'string' ? model.name : model.id as string,
          ...(typeof model.description === 'string' ? { description: model.description } : {}),
          ...(typeof model.badge === 'string' ? { badge: model.badge } : {}),
          ...(isRecord(model.reasoning) && Array.isArray(model.reasoning.efforts)
            ? {
              reasoning: {
                efforts: model.reasoning.efforts
                  .filter((effort): effort is Record<string, unknown> => isRecord(effort) && typeof effort.id === 'string')
                  .map(effort => ({
                    id: effort.id as string,
                    name: typeof effort.name === 'string' ? effort.name : effort.id as string,
                    ...(typeof effort.description === 'string' ? { description: effort.description } : {}),
                  })),
                ...(typeof model.reasoning.defaultEffort === 'string' ? { defaultEffort: model.reasoning.defaultEffort } : {}),
              },
            }
            : {}),
        })),
    }))
  const defaultSelection = isRecord(value.default) && typeof value.default.provider === 'string' && typeof value.default.model === 'string'
    ? {
      provider: value.default.provider,
      model: value.default.model,
      ...(typeof value.default.reasoningEffort === 'string' ? { reasoningEffort: value.default.reasoningEffort } : {}),
    }
    : { provider: groups[0]?.id ?? '', model: (groups[0]?.models[0]?.id as string | undefined) ?? '' }
  const failures = Array.isArray(value.failures)
    ? value.failures.filter((failure): failure is Record<string, unknown> => isRecord(failure) && typeof failure.id === 'string')
      .map(failure => ({
        id: failure.id as string,
        name: typeof failure.name === 'string' ? failure.name : failure.id as string,
        message: typeof failure.message === 'string' ? failure.message : '',
      }))
    : []
  return {
    default: defaultSelection,
    routableProviders: Array.isArray(value.routableProviders)
      ? value.routableProviders.filter((item): item is string => typeof item === 'string')
      : groups.map(group => group.id),
    groups: groups as LiteModelCatalog['groups'],
    failures,
  }
}

export function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return '0 B'
  const units = ['B', 'KiB', 'MiB', 'GiB']
  const index = Math.min(units.length - 1, Math.floor(Math.log(bytes) / Math.log(1024)))
  const value = bytes / 1024 ** index
  return `${value >= 10 || index === 0 ? Math.round(value) : value.toFixed(1)} ${units[index]}`
}

export function formatTime(value: number | string | undefined, lang: 'zh' | 'en'): string {
  if (value === undefined) return lang === 'zh' ? '未知' : 'unknown'
  const date = typeof value === 'number' ? new Date(value) : new Date(value)
  if (Number.isNaN(date.getTime())) return lang === 'zh' ? '未知' : 'unknown'
  try {
    return new Intl.DateTimeFormat(lang === 'zh' ? 'zh-CN' : 'en', {
      hour: '2-digit',
      minute: '2-digit',
      month: '2-digit',
      day: '2-digit',
    }).format(date)
  } catch {
    return date.toLocaleString()
  }
}

export function formatRelative(value: number, lang: 'zh' | 'en'): string {
  const diff = Date.now() - value
  if (!Number.isFinite(diff) || value <= 0) return '—'
  const seconds = Math.round(diff / 1000)
  if (seconds < 45) return lang === 'zh' ? '刚刚' : 'just now'
  const minutes = Math.round(seconds / 60)
  if (minutes < 60) return lang === 'zh' ? `${minutes} 分钟前` : `${minutes}m ago`
  const hours = Math.round(minutes / 60)
  if (hours < 24) return lang === 'zh' ? `${hours} 小时前` : `${hours}h ago`
  const days = Math.round(hours / 24)
  return lang === 'zh' ? `${days} 天前` : `${days}d ago`
}
