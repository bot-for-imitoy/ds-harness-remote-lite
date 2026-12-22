import type { Translate } from '../client-locale.js'
import type { StatusFeed } from '../status-stream.js'
import type { RemoteStatus } from './types.js'
import { fileNameOf, type LiteFileCache } from './lite/file-cache.js'

interface DownloadTarget {
  sessionId?: string
  path?: string
}

export interface WorkspaceDownloadMenus {
  register(contribution: {
    id: string
    target: 'file' | 'image'
    order: number
    resolve(target: DownloadTarget): Array<{ id: string; label: string; failureLabel: string; run(): Promise<void> }>
  }): () => void
}

export interface WorkspaceDownloadOptions {
  readonly fileCache: LiteFileCache
  readonly getHostKey: () => string
  readonly getStatus: () => RemoteStatus | undefined
  readonly getRemote: () => { readonly workspaceFiles?: {
    readBytes(sessionId: string, path: string, options: Record<string, unknown>, signal?: AbortSignal): Promise<unknown>
  } } | undefined
  readonly text: (key: string) => string
  readonly toast: (text: string, kind?: 'info' | 'success' | 'error') => void
}

/**
 * Deliverable and attachment context-menu contributions.
 *
 * The menu resolves from the local index, so it opens immediately; a cached
 * copy opens without a round trip, while a miss reports that it is being
 * cached and completes in the background. No entry waits for the Host while
 * the menu is being built.
 */
export function installWorkspaceDownload(
  menus: WorkspaceDownloadMenus,
  status: StatusFeed<RemoteStatus>,
  _control: <T>(endpoint: string, payload: unknown) => Promise<T>,
  t: Translate,
  options?: WorkspaceDownloadOptions,
): () => void {
  const disposers = (['file', 'image'] as const).map(target => menus.register({
    id: `ds-harness-remote.workspace-download.${target}`,
    target,
    order: 190,
    resolve: ({ sessionId, path }) => {
      const current = status.getSnapshot()
      if (!sessionId || !path || current?.backend !== 'harness') return []
      if (options === undefined) {
        if (current.mode !== 'remote' || current.connected !== true) return []
        // Older hosts keep the remote-ticket action as a fallback; current
        // builds always pass the local file cache.
        return [{
          id: 'download-original',
          label: t('downloadRemoteOriginal'),
          failureLabel: t('downloadRemoteOriginalFailed'),
          run: async () => {
            const targetDeviceId = current.connectedTargetDeviceId
            if (!targetDeviceId) throw new Error(t('downloadRemoteOriginalFailed'))
            const { ticket } = await _control<{ ticket: string }>('workspace.download.ticket', { sessionId, path, targetDeviceId })
            if (!/^[0-9a-f-]{36}$/u.test(ticket)) throw new Error(t('downloadRemoteOriginalFailed'))
            const a = document.createElement('a')
            a.href = new URL(`ds-harness-remote/workspace.download/${ticket}`, document.baseURI).href
            a.download = ''
            a.referrerPolicy = 'no-referrer'
            document.body.append(a)
            try {
              a.click()
            } finally {
              a.remove()
            }
          },
        }]
      }
      const { fileCache, getHostKey, getRemote, text, toast } = options
      const hostKey = getHostKey()
      const cached = fileCache.peek(hostKey, sessionId, path)
      const name = fileNameOf(path)
      const ensure = async (): Promise<Awaited<ReturnType<LiteFileCache['ensure']>>> => {
        const files = getRemote()?.workspaceFiles
        if (files === undefined) throw new Error(text('fileCacheFailed'))
        if (cached === undefined) toast(text('fileQueued'), 'info')
        const file = await fileCache.ensure(hostKey, sessionId, path, () => files)
        return file
      }
      const run = (mode: 'open' | 'save') => async (): Promise<void> => {
        try {
          const file = await ensure()
          if (mode === 'open') fileCache.open(file)
          else fileCache.download(file)
          toast(text('fileCached'), 'success')
        } catch (error) {
          const reason = error instanceof Error ? error.message : String(error)
          toast(`${text('fileCacheFailed')} ${reason}`.trim(), 'error')
          throw error
        }
      }
      return [
        {
          id: 'open-local-cache',
          label: cached === undefined ? text('openAndCache') : `${text('openCached')} · ${name}`,
          failureLabel: text('fileCacheFailed'),
          run: run('open'),
        },
        {
          id: 'save-local-cache',
          label: cached === undefined ? text('saveAndCache') : `${text('saveCached')} · ${name}`,
          failureLabel: text('fileCacheFailed'),
          run: run('save'),
        },
      ]
    },
  }))
  return () => { for (const dispose of disposers) dispose() }
}
