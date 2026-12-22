/**
 * Remote Lite page and its global toast seat.
 *
 * The page never blocks a click on a network round trip: selection, tabs,
 * search and the model checkmark update from local state first, while the
 * runtime sends the authoritative request and rolls back on failure.
 */

import {
  formatBytes,
  formatRelative,
  formatTime,
  type LiteChatFile,
  type LiteChatImage,
  type LiteChatMessage,
  type LiteChatState,
  type LitePendingModel,
  type LiteUiState,
  type LiteToast,
  type RemoteDeviceLike,
  type RemoteLiteRuntime,
} from './runtime.js'
import type { LiteDetail, LiteModelCatalog, LiteSession, LiteWorkspace } from './cache.js'
import { parseInline, parseMarkdown, type InlineToken } from './markdown.js'

type ReactLike = {
  createElement(type: unknown, props?: Record<string, unknown> | null, ...children: unknown[]): unknown
  Fragment: unknown
  useState<T>(initial: T | (() => T)): [T, (value: T | ((previous: T) => T)) => void]
  useEffect(effect: () => void | (() => void), deps?: readonly unknown[]): void
  useMemo<T>(factory: () => T, deps: readonly unknown[]): T
  useRef<T>(initial: T): { current: T }
  useReducer<T>(reducer: (previous: T) => T, initial: T): [T, () => void]
  useSyncExternalStore?<T>(subscribe: (listener: () => void) => () => void, getSnapshot: () => T, getServerSnapshot?: () => T): T
}

interface Selection {
  readonly provider: string
  readonly model: string
  readonly reasoningEffort?: string
}

const MODEL_PLACEHOLDER = '—'

export function createLiteApp(React: ReactLike, runtime: RemoteLiteRuntime): {
  Panel: () => unknown
  Icon: (props: { size?: number }) => unknown
  ToastHost: () => unknown
} {
  const h = React.createElement

  function useRuntimeState(): LiteUiState {
    if (typeof React.useSyncExternalStore === 'function') {
      return React.useSyncExternalStore(runtime.subscribe, runtime.getSnapshot, runtime.getSnapshot)
    }
    const [, force] = React.useReducer((value: number) => value + 1, 0)
    React.useEffect(() => runtime.subscribe(force), [runtime])
    return runtime.getSnapshot()
  }

  function useToasts(): readonly LiteToast[] {
    if (typeof React.useSyncExternalStore === 'function') {
      const version = useRuntimeState().revision
      void version
      return runtime.getToasts()
    }
    useRuntimeState()
    return runtime.getToasts()
  }

  function ToastHost(): unknown {
    const toasts = useToasts()
    if (toasts.length === 0) return null
    return h('div', { className: 'dshRemoteLiteToasts', role: 'status', 'aria-live': 'polite' },
      ...toasts.map(toast => h('div', {
        key: String(toast.id),
        className: `dshRemoteLiteToast is-${toast.kind}`,
      }, toast.text)))
  }

  function Icon(props: { size?: number }): unknown {
    const size = props.size ?? 16
    return h('svg', {
      className: 'dshRemoteLiteGlyph',
      width: size,
      height: size,
      viewBox: '0 0 24 24',
      fill: 'none',
      stroke: 'currentColor',
      strokeWidth: 1.7,
      strokeLinecap: 'round',
      strokeLinejoin: 'round',
      'aria-hidden': true,
    },
      h('rect', { x: 3, y: 4, width: 18, height: 14, rx: 2.5 }),
      h('path', { d: 'M7 8h7M7 12h4M3 21h18M9 18v3M15 18v3' }))
  }



  function RemoteImage(props: {
    sessionId: string
    image: LiteChatImage
    t: (key: string) => string
  }): unknown {
    const direct = props.image.src !== undefined && /^(?:https?:|data:|blob:)/i.test(props.image.src)
    const attachmentId = props.image.attachment !== null && typeof props.image.attachment === 'object'
      && typeof (props.image.attachment as { attachmentId?: unknown }).attachmentId === 'string'
      ? (props.image.attachment as { attachmentId: string }).attachmentId
      : ''
    const [visible, setVisible] = React.useState(false)
    const [url, setUrl] = React.useState<string | undefined>(undefined)
    const [failed, setFailed] = React.useState(false)
    const boxRef = React.useRef<HTMLElement | null>(null)

    React.useEffect(() => {
      setVisible(false)
      const element = boxRef.current
      if (element === null) return
      if (typeof IntersectionObserver === 'undefined') {
        setVisible(true)
        return
      }
      const observer = new IntersectionObserver(entries => {
        if (!entries.some(entry => entry.isIntersecting)) return
        setVisible(true)
        observer.disconnect()
      }, { rootMargin: '240px 0px' })
      observer.observe(element)
      return () => observer.disconnect()
    }, [props.sessionId, props.image.src, attachmentId])

    React.useEffect(() => {
      if (!visible) return
      if (direct) {
        setUrl(props.image.src)
        setFailed(false)
        return
      }
      let cancelled = false
      const controller = new AbortController()
      setUrl(undefined)
      setFailed(false)
      runtime.prioritizeImage(props.sessionId, props.image)
      void runtime.resolveImage(props.sessionId, props.image, controller.signal).then(
        resolved => { if (!cancelled) setUrl(resolved) },
        () => { if (!cancelled) setFailed(true) },
      )
      return () => { cancelled = true; controller.abort() }
    }, [visible, props.sessionId, props.image.src, attachmentId])

    const content = failed
      ? h('span', { className: 'dshRemoteLiteChatImageFallback isFailed' }, props.image.alt ?? props.t('imageUnavailable'))
      : url === undefined
        ? h('span', { className: 'dshRemoteLiteChatImageFallback isPending' }, visible ? props.t('imageLoading') : (props.image.alt ?? 'image'))
        : h('img', {
          className: 'dshRemoteLiteChatImage',
          src: url,
          alt: props.image.alt ?? '',
          loading: 'lazy',
          decoding: 'async',
        })
    return h('span', {
      className: 'dshRemoteLiteChatImageBox',
      ref: (element: HTMLElement | null) => { boxRef.current = element },
    }, content)
  }


  function inlineTokens(tokens: readonly InlineToken[], context: {
    sessionId: string
    t: (key: string) => string
  }): unknown[] {
    return tokens.map((token, index) => {
      const key = `${index}:${token.kind}`
      switch (token.kind) {
        case 'text': return token.text
        case 'code': return h('code', { key, className: 'dshRemoteLiteMarkdownCode' }, token.text)
        case 'strong': return h('strong', { key }, ...inlineTokens(token.children, context))
        case 'em': return h('em', { key }, ...inlineTokens(token.children, context))
        case 'image':
          return h(RemoteImage, {
            key,
            sessionId: context.sessionId,
            image: { src: token.src, alt: token.alt },
            t: context.t,
          })
        case 'link': {
          const external = /^(?:https?:|mailto:|#)/i.test(token.href)
          if (external) {
            return h('a', {
              key,
              href: token.href,
              className: 'dshRemoteLiteMarkdownLink',
              target: token.href.startsWith('#') ? undefined : '_blank',
              rel: 'noopener noreferrer',
            }, ...inlineTokens(token.children, context))
          }
          const label = token.children.map(child => child.kind === 'text' ? child.text : '').join('') || token.href
          return h('button', {
            key,
            type: 'button',
            className: 'dshRemoteLiteMarkdownFileLink',
            title: context.t('download'),
            onClick: () => { void runtime.downloadFile(context.sessionId, { name: label, path: token.href }) },
          }, ...inlineTokens(token.children, context), h('span', { className: 'dshRemoteLiteDownloadGlyph', 'aria-hidden': true }, ' ↓'))
        }
        default: return null
      }
    })
  }

  function renderMarkdown(text: string, context: {
    sessionId: string
    t: (key: string) => string
  }): unknown[] {
    return parseMarkdown(text).map((block, index) => {
      const key = `${index}:${block.kind}`
      switch (block.kind) {
        case 'heading': {
          const tag = `h${Math.min(6, Math.max(1, block.level))}`
          return h(tag, { key, className: `dshRemoteLiteMarkdownHeading is${block.level}` }, ...inlineTokens(parseInline(block.text), context))
        }
        case 'code':
          return h('pre', { key, className: 'dshRemoteLiteMarkdownPre' },
            h('code', { className: block.lang === '' ? undefined : `language-${block.lang}` }, block.code))
        case 'list':
          return h(block.ordered ? 'ol' : 'ul', { key, className: 'dshRemoteLiteMarkdownList' },
            ...block.items.map((item, itemIndex) => h('li', { key: itemIndex }, ...inlineTokens(parseInline(item), context))))
        case 'quote':
          return h('blockquote', { key, className: 'dshRemoteLiteMarkdownQuote' }, ...inlineTokens(parseInline(block.text), context))
        case 'hr':
          return h('hr', { key, className: 'dshRemoteLiteMarkdownHr' })
        case 'paragraph':
        default:
          return h('p', { key, className: 'dshRemoteLiteMarkdownP' }, ...inlineTokens(parseInline(block.text), context))
      }
    })
  }

  function fileButtons(files: readonly LiteChatFile[], sessionId: string, t: (key: string) => string): unknown {
    if (files.length === 0) return null
    return h('div', { className: 'dshRemoteLiteChatFiles' },
      ...files.map(file => h('button', {
        key: file.path,
        type: 'button',
        className: 'dshRemoteLiteChatFile',
        title: file.path,
        onClick: () => { void runtime.downloadFile(sessionId, file) },
      }, h('span', { className: 'dshRemoteLiteDownloadGlyph', 'aria-hidden': true }, '↓'), h('span', null, t('download'), ' ', file.name))))
  }

  function ChatView(props: {
    session: LiteSession
    chat: LiteChatState
    catalog: LiteModelCatalog | undefined
    currentModel: Selection | undefined
    lang: 'zh' | 'en'
    t: (key: string, vars?: Record<string, string | number>) => string
    onBack: () => void
    onFull: () => void
  }): unknown {
    const { chat, lang, t, session } = props
    const [draft, setDraft] = React.useState('')
    const scrollRef = React.useRef<HTMLElement | null>(null)
    const fileInputRef = React.useRef<HTMLInputElement | null>(null)
    const stick = React.useRef(true)
    const lastMessage = chat.messages[chat.messages.length - 1]
    const uploading = chat.attachments.some(view => view.status === 'uploading')
    const attachmentError = chat.attachments.some(view => view.status === 'error')

    React.useEffect(() => {
      stick.current = true
      const element = scrollRef.current
      if (element !== null) element.scrollTop = element.scrollHeight
    }, [chat.sessionId])

    React.useEffect(() => {
      const element = scrollRef.current
      if (element === null || !stick.current) return
      const frame = requestAnimationFrame(() => { element.scrollTop = element.scrollHeight })
      return () => cancelAnimationFrame(frame)
    }, [chat.sessionId, chat.messages.length, chat.pending.length, lastMessage?.text, chat.running, chat.loading])

    const scroll = (event: Event): void => {
      const element = event.target as HTMLElement
      stick.current = element.scrollHeight - element.scrollTop - element.clientHeight < 48
    }

    const send = async (): Promise<void> => {
      const text = draft.trim()
      if ((text === '' && chat.attachments.length === 0) || chat.sending || chat.loading || uploading || attachmentError) return
      setDraft('')
      try {
        await runtime.sendChat(text)
      } catch {
        setDraft(previous => previous === '' ? text : previous)
      }
    }

    const addFiles = (files: readonly File[]): void => {
      if (files.length === 0) return
      runtime.attachFiles(files)
    }

    const attachmentStrip = (): unknown => {
      if (chat.attachments.length === 0) return null
      return h('div', { className: 'dshRemoteLiteChatAttachments' },
        ...chat.attachments.map(view => {
          const percent = view.total !== undefined && view.total > 0 && view.loaded !== undefined
            ? Math.min(100, Math.round(view.loaded / view.total * 100))
            : undefined
          return h('div', {
            key: view.id,
            className: `dshRemoteLiteChatAttachment is${capitalize(view.status)}`,
            title: view.error ?? view.name,
          },
            h('span', { className: 'dshRemoteLiteChatAttachmentIcon', 'aria-hidden': true }, view.kind === 'image' ? '▧' : '▤'),
            h('span', { className: 'dshRemoteLiteChatAttachmentName' }, view.name),
            view.status === 'uploading'
              ? h('span', { className: 'dshRemoteLiteChatAttachmentState' }, percent === undefined ? t('loading') : `${percent}%`)
              : view.status === 'error'
                ? h('span', { className: 'dshRemoteLiteChatAttachmentState isError' }, view.error ?? t('attachFailed'))
                : h('span', { className: 'dshRemoteLiteChatAttachmentState isReady' }, '✓'),
            h('button', {
              type: 'button',
              className: 'dshRemoteLiteChatAttachmentRemove',
              title: t('attachRemove'),
              'aria-label': t('attachRemove'),
              onClick: () => runtime.removeAttachment(view.id),
            }, '×'))
        }))
    }

    const modelSelect = (): unknown => {
      const catalog = props.catalog
      if (catalog === undefined || catalog.groups.length === 0) return null
      const value = props.currentModel === undefined ? '' : `${props.currentModel.provider}::${props.currentModel.model}`
      return h('select', {
        className: 'dshRemoteLiteChatModel',
        value,
        title: t('selectModel'),
        'aria-label': t('selectModel'),
        disabled: chat.sending || chat.loading,
        onChange: (event: Event) => {
          const [provider, model] = (event.target as HTMLSelectElement).value.split('::')
          const found = catalog.groups.find(group => group.id === provider)?.models.find(item => item.id === model)
          const effort = found?.reasoning?.defaultEffort ?? props.currentModel?.reasoningEffort
          if (provider === undefined || model === undefined || provider === '' || model === '') return
          void runtime.selectModel({
            sessionId: session.id,
            provider,
            model,
            ...(effort === undefined ? {} : { reasoningEffort: effort }),
          })
        },
      }, ...catalog.groups.map(group => h('optgroup', { key: group.id, label: group.name },
        ...group.models.map(model => h('option', { key: `${group.id}::${model.id}`, value: `${group.id}::${model.id}`, disabled: false }, model.name)))))
    }

    const messageView = (message: LiteChatMessage, pending = false): unknown => {
      if (message.role === 'user') {
        return h('article', { key: message.key, className: `dshRemoteLiteChatMessage isUser${pending ? ' isPending' : ''}` },
          h('div', { className: 'dshRemoteLiteChatBubble' },
            h('div', { className: 'dshRemoteLiteChatBubbleText' }, message.text),
            (message.images ?? []).filter(image => image.inline !== true).length === 0 ? null : h('div', { className: 'dshRemoteLiteChatImages' },
              ...(message.images ?? []).filter(image => image.inline !== true).map((image, index) => h(RemoteImage, {
                key: `${message.key}:${index}`,
                sessionId: session.id,
                image,
                t,
              }))),
            fileButtons(message.files ?? [], session.id, t),
            h('div', { className: 'dshRemoteLiteChatBubbleMeta' },
              message.steering === true ? h('span', { className: 'dshRemoteLiteBadge' }, lang === 'zh' ? '引导' : 'Steer') : null,
              h('span', null, pending ? t('chatPending') : message.time === undefined ? '' : formatTime(message.time, lang)))))
      }
      if (message.role === 'assistant') {
        const running = message.status === 'running'
        return h('article', { key: message.key, className: `dshRemoteLiteChatMessage isAssistant${running ? ' isStreaming' : ''}` },
          h('div', { className: 'dshRemoteLiteChatBubble' },
            message.reasoning === undefined || message.reasoning === ''
              ? null
              : h('details', { className: 'dshRemoteLiteChatReasoning' },
                h('summary', null, t('chatReasoning')),
                h('div', { className: 'dshRemoteLiteChatBubbleText' }, message.reasoning)),
            message.text === '' ? null : h('div', { className: 'dshRemoteLiteChatBubbleText' }, ...renderMarkdown(message.text, { sessionId: session.id, t })),
            (message.images ?? []).filter(image => image.inline !== true).length === 0 ? null : h('div', { className: 'dshRemoteLiteChatImages' },
              ...(message.images ?? []).filter(image => image.inline !== true).map((image, index) => h(RemoteImage, {
                key: `${message.key}:${index}`,
                sessionId: session.id,
                image,
                t,
              }))),
            fileButtons(message.files ?? [], session.id, t),
            message.interrupted === true ? h('div', { className: 'dshRemoteLiteChatBubbleMeta isError' }, lang === 'zh' ? '已停止' : 'Stopped') : null,
            h('div', { className: 'dshRemoteLiteChatBubbleMeta' },
              message.status === 'running' ? t('chatThinking') : message.time === undefined ? '' : formatTime(message.time, lang))))
      }
      if (message.role === 'tool') {
        const [title, ...rest] = message.text.split('\n')
        return h('div', { key: message.key, className: 'dshRemoteLiteChatToolWrap' },
          h('details', { className: `dshRemoteLiteChatTool${message.status === 'error' ? ' isError' : ''}` },
            h('summary', null, title),
            h('pre', null, rest.join('\n'))),
          fileButtons(message.files ?? [], session.id, t))
      }
      if (message.role === 'error') {
        return h('div', { key: message.key, className: 'dshRemoteLiteChatError', role: 'alert' }, message.text)
      }
      return h('div', { key: message.key, className: 'dshRemoteLiteChatSystem' }, message.text)
    }

    const messages = [
      ...chat.messages.map(message => messageView(message)),
      ...chat.pending.map(pending => messageView({
        key: `pending:${pending.id}`,
        role: 'user',
        text: pending.text,
        time: pending.time,
      }, true)),
    ]
    const lastAssistantRunning = lastMessage?.role === 'assistant' && lastMessage.status === 'running'

    return h('section', { className: 'dshRemoteLiteChat' },
      h('header', { className: 'dshRemoteLiteChatHeader' },
        h('button', {
          type: 'button',
          className: 'dshRemoteLiteSmallButton',
          onClick: props.onBack,
        }, '← ', t('chatBack')),
        h('div', { className: 'dshRemoteLiteChatTitle' },
          h('strong', null, session.displayTitle),
          chat.running ? h('span', { className: 'dshRemoteLiteBadge isAccent' }, t('running')) : null),
        modelSelect(),
        chat.running
          ? h('button', {
            type: 'button',
            className: 'dshRemoteLiteSmallButton isDanger',
            disabled: chat.stopping,
            onClick: () => { void runtime.stopChat() },
          }, chat.stopping ? t('loading') : t('chatStop'))
          : null,
        h('button', {
          type: 'button',
          className: 'dshRemoteLiteSmallButton',
          title: t('openFull'),
          onClick: props.onFull,
        }, t('chatFull'))),
      h('div', { className: 'dshRemoteLiteChatScroll', ref: (element: HTMLElement | null) => { scrollRef.current = element }, onScroll: scroll },
        chat.hasMore
          ? h('button', {
            type: 'button',
            className: 'dshRemoteLiteChatOlder',
            onClick: () => { void runtime.loadOlderChat() },
          }, t('chatOlder'))
          : null,
        chat.loading
          ? h('div', { className: 'dshRemoteLiteChatEmpty' }, t('chatLoading'))
          : messages.length === 0
            ? h('div', { className: 'dshRemoteLiteChatEmpty' }, t('chatEmpty'))
            : h('div', { className: 'dshRemoteLiteChatMessages' }, ...messages),
        chat.error === undefined ? null : h('div', { className: 'dshRemoteLiteChatError' }, chat.error),
        chat.running && !lastAssistantRunning
          ? h('div', { className: 'dshRemoteLiteChatTyping' }, h('i', { 'aria-hidden': true }), t('chatThinking'))
          : null),
      h('div', { className: 'dshRemoteLiteChatComposer' },
        h('input', {
          type: 'file',
          multiple: true,
          ref: (element: HTMLInputElement | null) => { fileInputRef.current = element },
          className: 'dshRemoteLiteChatFileInput',
          tabIndex: -1,
          'aria-hidden': true,
          onChange: (event: Event) => {
            const input = event.target as HTMLInputElement
            addFiles(Array.from(input.files ?? []))
            input.value = ''
          },
        }),
        h('div', { className: 'dshRemoteLiteChatComposerBody' },
          attachmentStrip(),
          h('textarea', {
            rows: 2,
            value: draft,
            placeholder: t('chatPlaceholder'),
            'aria-label': t('chatPlaceholder'),
            disabled: chat.loading,
            onInput: (event: Event) => setDraft((event.target as HTMLTextAreaElement).value),
            onChange: (event: Event) => setDraft((event.target as HTMLTextAreaElement).value),
            onPaste: (event: ClipboardEvent) => {
              const files = Array.from(event.clipboardData?.files ?? [])
              if (files.length === 0) return
              event.preventDefault()
              addFiles(files)
            },
            onKeyDown: (event: KeyboardEvent) => {
              if (event.key !== 'Enter' || event.shiftKey || event.isComposing) return
              event.preventDefault()
              void send()
            },
          }),
          h('div', { className: 'dshRemoteLiteChatComposerActions' },
            h('div', { className: 'dshRemoteLiteChatComposerMeta' },
              h('button', {
                type: 'button',
                className: 'dshRemoteLiteChatAttachButton',
                title: t('attachAdd'),
                disabled: chat.loading || chat.sending,
                onClick: () => fileInputRef.current?.click(),
              }, h('span', { 'aria-hidden': true }, '＋'), t('attachAdd')),
              h('span', { className: 'dshRemoteLiteChatHint' }, t('chatOnlyText'))),
            h('button', {
              type: 'button',
              className: 'dshRemoteLiteButton isPrimary',
              disabled: (draft.trim() === '' && chat.attachments.length === 0) || chat.sending || chat.loading || uploading || attachmentError,
              onClick: () => { void send() },
            }, chat.sending ? t('chatPending') : uploading ? t('loading') : t('chatSend'))))))
  }

  function HostPicker(props: {
    state: LiteUiState
    t: (key: string, vars?: Record<string, string | number>) => string
    onClose: () => void
  }): unknown {
    const { state, t } = props
    React.useEffect(() => {
      const onKey = (event: KeyboardEvent): void => { if (event.key === 'Escape') { event.preventDefault(); props.onClose() } }
      document.addEventListener('keydown', onKey)
      return () => document.removeEventListener('keydown', onKey)
    }, [props.onClose])
    const currentLocal = state.status?.mode !== 'remote'
    const currentRemoteId = state.status?.mode === 'remote' ? state.status.target?.deviceId : undefined
    const hostRow = (host: RemoteDeviceLike): unknown => {
      const current = currentRemoteId === host.deviceId
      const connecting = state.connectingHost === host.deviceId
      return h('div', { key: host.deviceId, className: `dshRemoteLiteHostRow${current ? ' isCurrent' : ''}` },
        h('span', { className: `dshRemoteLiteHostPulse${host.online === true ? ' isOnline' : ''}`, 'aria-hidden': true }),
        h('div', { className: 'dshRemoteLiteHostInfo' },
          h('strong', null, host.name),
          h('span', null, [host.platform, host.online === true ? t('hostOnline') : t('hostOffline')].filter(Boolean).join(' · '))),
        current
          ? h('span', { className: 'dshRemoteLiteBadge isAccent' }, t('hostsCurrent'))
          : h('button', {
            type: 'button',
            className: 'dshRemoteLiteSmallButton isPrimary',
            disabled: state.connectingHost !== undefined,
            onClick: () => { void runtime.connectHost(host.deviceId) },
          }, connecting ? t('hostsConnecting') : t('hostsConnect')))
    }
    return h('div', { className: 'dshRemoteLiteHostBackdrop', role: 'presentation', onMouseDown: (event: MouseEvent) => {
      if (event.target === event.currentTarget) props.onClose()
    } },
      h('section', { className: 'dshRemoteLiteHostPicker', role: 'dialog', 'aria-modal': true, 'aria-label': t('hostsTitle') },
        h('header', null,
          h('div', null,
            h('strong', null, t('hostsTitle')),
            h('p', null, t('hostsHint'))),
          h('button', { type: 'button', className: 'dshRemoteLiteIconButton', 'aria-label': t('hostsClose'), onClick: props.onClose }, '×')),
        h('div', { className: 'dshRemoteLiteHostList' },
          h('div', { className: `dshRemoteLiteHostRow${currentLocal ? ' isCurrent' : ''}` },
            h('span', { className: `dshRemoteLiteHostPulse${state.online ? ' isOnline' : ''}`, 'aria-hidden': true }),
            h('div', { className: 'dshRemoteLiteHostInfo' },
              h('strong', null, t('hostsLocal')),
              h('span', null, state.online ? t('hostOnline') : t('hostOffline'))),
            currentLocal
              ? h('span', { className: 'dshRemoteLiteBadge isAccent' }, t('hostsCurrent'))
              : h('button', {
                type: 'button',
                className: 'dshRemoteLiteSmallButton isPrimary',
                disabled: state.connectingHost !== undefined,
                onClick: () => { void runtime.connectHost(undefined) },
              }, state.connectingHost === 'local' ? t('hostsConnecting') : t('hostsConnect'))),
          state.hostsLoading
            ? h('p', { className: 'dshRemoteLiteMuted' }, t('loading'))
            : state.hosts.length === 0
              ? h('p', { className: 'dshRemoteLiteMuted' }, t('hostsEmpty'))
              : state.hosts.map(hostRow),
          state.hostsError === undefined ? null : h('div', { className: 'dshRemoteLiteHostError', role: 'alert' }, state.hostsError)),
        h('footer', null,
          h('button', { type: 'button', className: 'dshRemoteLiteButton', disabled: state.hostsLoading, onClick: () => { void runtime.loadHosts(true) } }, t('hostsRefresh')),
          h('button', { type: 'button', className: 'dshRemoteLiteButton isPrimary', onClick: () => runtime.openRemoteLogin() }, t('hostsLogin')),
          h('button', { type: 'button', className: 'dshRemoteLiteButton', onClick: props.onClose }, t('hostsClose')))))
  }

  function Panel(): unknown {
    const state = useRuntimeState()
    const lang = runtime.lang
    const t = (key: Parameters<RemoteLiteRuntime['text']>[0], vars?: Record<string, string | number>): string =>
      fill(runtime.text(key), vars)
    const index = runtime.cachedIndex()
    const workspaces = runtime.liveWorkspaces()
    const sessions = runtime.liveSessions()
    const stats = runtime.cache.stats(state.hostKey)
    const files = runtime.files.stats()
    const scheduler = runtime.schedulerView()
    const status = state.status
    const remote = status?.mode === 'remote'
    const online = !remote || status?.connected !== false
    const query = state.query.trim().toLowerCase()
    const modelQuery = state.modelQuery.trim().toLowerCase()

    const archivedIds = React.useMemo(() => new Set(index.archivedSessionIds ?? []), [index.archivedSessionIds])
    const activeSessions = React.useMemo(() => sessions.filter(session => !archivedIds.has(session.id)), [sessions, archivedIds])
    const workspaceTitle = React.useMemo(() => {
      const map = new Map<string, string>()
      for (const workspace of workspaces) map.set(workspace.workspaceId, workspace.title || workspace.path)
      return map
    }, [workspaces])

    const filteredWorkspaces = React.useMemo(() => {
      if (query === '') return workspaces
      return workspaces.filter(workspace =>
        workspace.title.toLowerCase().includes(query)
        || workspace.path.toLowerCase().includes(query))
    }, [workspaces, query])

    const scopedSessions = React.useMemo(() => {
      const selected = state.selectedWorkspaceId
      const workspaceSessionIds = selected === undefined
        ? undefined
        : new Set(workspaces.find(workspace => workspace.workspaceId === selected)?.sessionIds ?? [])
      return activeSessions
        .filter(session => workspaceSessionIds === undefined || workspaceSessionIds.has(session.id))
        .filter(session => {
          if (query === '') return true
          const workspace = workspaceTitle.get(workspaceIdOf(session.id, workspaces) ?? '') ?? ''
          const model = modelLabel(session, index.models)
          return session.displayTitle.toLowerCase().includes(query)
            || (session.cwd ?? '').toLowerCase().includes(query)
            || session.id.toLowerCase().includes(query)
            || workspace.toLowerCase().includes(query)
            || model.toLowerCase().includes(query)
        })
        .sort((left, right) => right.updatedAt - left.updatedAt)
    }, [activeSessions, workspaces, state.selectedWorkspaceId, query, workspaceTitle, index.models])

    const selectedSession = state.selectedSessionId === undefined
      ? undefined
      : sessions.find(session => session.id === state.selectedSessionId)
        ?? index.sessions.find(session => session.id === state.selectedSessionId)
    const chatting = state.chatOpen && selectedSession !== undefined
    const chat = chatting && state.chat?.sessionId === selectedSession.id ? state.chat : undefined
    const detail = state.detail ?? (selectedSession === undefined ? undefined : runtime.peekDetail(selectedSession.id))
    const currentModel = selectedSession === undefined ? undefined : effectiveModel(selectedSession, state.pendingModel, detail, index.models)
    const catalog = index.models
    const groups = React.useMemo(() => {
      if (catalog === undefined) return []
      if (modelQuery === '') return catalog.groups
      return catalog.groups
        .map(group => ({
          ...group,
          models: group.models.filter(model =>
            model.name.toLowerCase().includes(modelQuery)
            || model.id.toLowerCase().includes(modelQuery)
            || group.name.toLowerCase().includes(modelQuery)),
        }))
        .filter(group => group.models.length > 0)
    }, [catalog, modelQuery])

    const modelCount = catalog?.groups.reduce((count, group) => count + group.models.length, 0) ?? 0
    const hasData = workspaces.length > 0 || sessions.length > 0
    const loading = !hasData && (scheduler.running !== undefined || !scheduler.idle)

    const openLiteToast = (text: string, kind: LiteToast['kind'] = 'info'): void => runtime.toast(text, kind)

    const copyPath = (path: string): void => {
      try {
        void navigator.clipboard?.writeText(path).then(
          () => openLiteToast(runtime.text('copied'), 'success'),
          () => openLiteToast(runtime.text('fileCacheFailed'), 'error'),
        )
      } catch {
        openLiteToast(runtime.text('fileCacheFailed'), 'error')
      }
    }

    const tabButton = (tab: 'workspaces' | 'sessions' | 'models', label: string, count: number): unknown =>
      h('button', {
        type: 'button',
        key: tab,
        className: `dshRemoteLiteTab${state.tab === tab ? ' isActive' : ''}`,
        'aria-selected': state.tab === tab,
        role: 'tab',
        onClick: () => runtime.setTab(tab),
      }, h('span', null, label), h('span', { className: 'dshRemoteLiteTabCount' }, String(count)))

    const sessionRow = (session: LiteSession): unknown => {
      const active = state.selectedSessionId === session.id
      const workspaceId = workspaceIdOf(session.id, workspaces)
      const workspaceName = workspaceId === undefined ? '' : workspaceTitle.get(workspaceId) ?? ''
      const model = effectiveModel(session, state.pendingModel, runtime.peekDetail(session.id), index.models)
      return h('article', {
        key: session.id,
        className: `dshRemoteLiteRow${active ? ' isSelected' : ''}${session.running ? ' isRunning' : ''}`,
        tabIndex: 0,
        role: 'button',
        'aria-pressed': active,
        onClick: () => runtime.selectSession(session.id),
        onDoubleClick: () => { void runtime.openSession(session.id) },
        onKeyDown: (event: KeyboardEvent) => {
          if (event.key === 'Enter') { event.preventDefault(); void runtime.openSession(session.id) }
          else if (event.key === ' ') { event.preventDefault(); runtime.selectSession(session.id) }
        },
      },
        h('span', { className: `dshRemoteLiteDot${session.running ? ' isRunning' : session.blank ? ' isBlank' : ''}`, 'aria-hidden': true }),
        h('div', { className: 'dshRemoteLiteRowMain' },
          h('div', { className: 'dshRemoteLiteRowTitleLine' },
            h('strong', { className: 'dshRemoteLiteRowTitle', title: session.displayTitle }, session.displayTitle),
            session.running ? h('span', { className: 'dshRemoteLiteBadge isAccent' }, t('running')) : null,
            session.blank ? h('span', { className: 'dshRemoteLiteBadge' }, t('blank')) : null),
          h('div', { className: 'dshRemoteLiteRowMeta' },
            workspaceName === '' ? null : h('span', { className: 'dshRemoteLiteMetaItem' }, h('span', { className: 'dshRemoteLiteMetaLabel' }, t('workspace')), workspaceName),
            h('span', { className: 'dshRemoteLiteMetaItem' }, h('span', { className: 'dshRemoteLiteMetaLabel' }, t('model')), model?.model ?? MODEL_PLACEHOLDER),
            h('span', { className: 'dshRemoteLiteMetaItem' }, formatRelative(session.updatedAt, lang)))),
        h('div', { className: 'dshRemoteLiteRowActions' },
          h('button', {
            type: 'button',
            className: 'dshRemoteLiteSmallButton',
            onClick: (event: MouseEvent) => { event.stopPropagation(); runtime.selectSession(session.id) },
          }, t('details')),
          h('button', {
            type: 'button',
            className: 'dshRemoteLiteSmallButton isPrimary',
            onClick: (event: MouseEvent) => { event.stopPropagation(); void runtime.openSession(session.id) },
          }, t('open'))))
    }

    const workspaceCard = (workspace: LiteWorkspace): unknown => {
      const count = workspace.sessionIds.length
      return h('article', {
        key: workspace.workspaceId,
        className: `dshRemoteLiteCard${state.selectedWorkspaceId === workspace.workspaceId ? ' isSelected' : ''}`,
      },
        h('button', {
          type: 'button',
          className: 'dshRemoteLiteCardMain',
          onClick: () => runtime.selectWorkspace(workspace.workspaceId),
        },
          h('div', { className: 'dshRemoteLiteCardTitle' }, workspace.title || workspace.path),
          h('div', { className: 'dshRemoteLiteCardPath', title: workspace.path }, workspace.path),
          h('div', { className: 'dshRemoteLiteCardMeta' },
            h('span', null, t('sessionCount', { count })),
            h('span', null, formatRelative(Date.parse(workspace.updatedAt), lang)))),
        h('div', { className: 'dshRemoteLiteCardActions' },
          h('button', {
            type: 'button',
            className: 'dshRemoteLiteSmallButton',
            onClick: () => runtime.selectWorkspace(workspace.workspaceId),
          }, t('viewSessions')),
          h('button', {
            type: 'button',
            className: 'dshRemoteLiteSmallButton isPrimary',
            onClick: () => { void runtime.openWorkspace(workspace.workspaceId) },
          }, t('openWorkspace')),
          h('button', {
            type: 'button',
            className: 'dshRemoteLiteIconButton',
            title: t('copyPath'),
            'aria-label': t('copyPath'),
            onClick: () => copyPath(workspace.path),
          }, '⧉')))
    }

    const modelRow = (providerId: string, providerName: string, model: LiteModelCatalog['groups'][number]['models'][number]): unknown => {
      if (selectedSession === undefined) {
        return h('div', { key: `${providerId}:${model.id}`, className: 'dshRemoteLiteModelRow isReadonly' },
          h('span', { className: 'dshRemoteLiteModelName' }, model.name),
          h('span', { className: 'dshRemoteLiteModelId' }, model.id),
          model.badge === undefined ? null : h('span', { className: 'dshRemoteLiteBadge' }, String(model.badge)))
      }
      const selected = currentModel?.provider === providerId && currentModel.model === model.id
      const pending = state.pendingModel?.sessionId === selectedSession.id
        && state.pendingModel.provider === providerId && state.pendingModel.model === model.id
      return h('button', {
        key: `${providerId}:${model.id}`,
        type: 'button',
        className: `dshRemoteLiteModelRow${selected ? ' isSelected' : ''}${pending ? ' isPending' : ''}`,
        disabled: pending,
        onClick: () => {
          if (selected && model.reasoning === undefined) return
          const effort = model.reasoning?.defaultEffort ?? currentModel?.reasoningEffort
          void runtime.selectModel({
            sessionId: selectedSession.id,
            provider: providerId,
            model: model.id,
            ...(effort === undefined ? {} : { reasoningEffort: effort }),
          })
        },
      },
        h('span', { className: 'dshRemoteLiteCheck', 'aria-hidden': true }, selected ? '✓' : ''),
        h('span', { className: 'dshRemoteLiteModelBody' },
          h('span', { className: 'dshRemoteLiteModelName' }, model.name),
          h('span', { className: 'dshRemoteLiteModelMeta' },
            h('span', { className: 'dshRemoteLiteModelId' }, model.id),
            model.description === undefined ? null : h('span', { className: 'dshRemoteLiteModelDescription' }, model.description))),
        model.badge === undefined ? null : h('span', { className: 'dshRemoteLiteBadge' }, String(model.badge)),
        pending ? h('span', { className: 'dshRemoteLiteSpinner', 'aria-label': t('loading') }) : null)
    }

    const modelEffortRow = (): unknown => {
      if (selectedSession === undefined || currentModel === undefined || catalog === undefined) return null
      const group = catalog.groups.find(item => item.id === currentModel.provider)
      const model = group?.models.find(item => item.id === currentModel.model)
      if (model?.reasoning === undefined || model.reasoning.efforts.length === 0) return null
      return h('label', { className: 'dshRemoteLiteEffort' },
        h('span', { className: 'dshRemoteLiteEffortLabel' }, t('reasoning')),
        h('select', {
          value: currentModel.reasoningEffort ?? model.reasoning.defaultEffort ?? '',
          disabled: state.pendingModel?.sessionId === selectedSession.id,
          onChange: (event: Event) => {
            const effort = (event.target as HTMLSelectElement).value
            void runtime.selectModel({
              sessionId: selectedSession.id,
              provider: currentModel.provider,
              model: currentModel.model,
              ...(effort === '' ? {} : { reasoningEffort: effort }),
            })
          },
        },
          model.reasoning.efforts.map(effort => h('option', { key: effort.id, value: effort.id }, effort.name || effort.id))))
    }

    const detailPane = (): unknown => {
      if (selectedSession === undefined) {
        return h('section', { className: 'dshRemoteLiteAsideCard' },
          h('h3', null, t('details')),
          h('p', { className: 'dshRemoteLiteMuted' }, t('detailsHint')),
          h('dl', { className: 'dshRemoteLiteFacts' },
            h('div', null, h('dt', null, t('workspace')), h('dd', null, remote ? (status?.target?.name ?? t('remoteHost')) : t('localHost'))),
            h('div', null, h('dt', null, t('sessionCount', { count: activeSessions.length })), h('dd', null, stats.savedAt === 0 ? t('cacheNever') : t('cacheLastSync', { time: formatTime(stats.savedAt, lang) }))),
            h('div', null, h('dt', null, t('model')), h('dd', null, modelCount === 0 ? t('noModels') : `${modelCount}`))),
          remote ? null : h('p', { className: 'dshRemoteLiteNotice' }, t('localOnlyNotice')))
      }
      const workspaceId = workspaceIdOf(selectedSession.id, workspaces)
      const workspaceName = workspaceId === undefined ? undefined : workspaceTitle.get(workspaceId)
      const model = effectiveModel(selectedSession, state.pendingModel, detail, index.models)
      const modelInfo = model === undefined ? undefined : findModel(catalog, model)
      const detailValues = detail?.projectionValues
      const lastTurn = typeof detailValues?.lastTurn === 'number' ? detailValues.lastTurn : undefined
      const detailCached = detail !== undefined
      return h('section', { className: 'dshRemoteLiteAsideCard' },
        h('div', { className: 'dshRemoteLiteAsideHeading' },
          h('h3', null, t('details')),
          h('span', { className: `dshRemoteLiteCacheChip${detailCached ? ' isCached' : ''}` },
            detailCached ? t('detailsCached') : state.detailLoading ? t('loading') : t('notCached'))),
        h('div', { className: 'dshRemoteLiteDetailTitle' }, selectedSession.displayTitle),
        h('div', { className: 'dshRemoteLiteRowMeta isWrapped' },
          workspaceName === undefined ? null : h('span', { className: 'dshRemoteLiteMetaItem' }, h('span', { className: 'dshRemoteLiteMetaLabel' }, t('workspace')), workspaceName),
          h('span', { className: 'dshRemoteLiteMetaItem' }, formatRelative(selectedSession.updatedAt, lang)),
          selectedSession.running ? h('span', { className: 'dshRemoteLiteBadge isAccent' }, t('running')) : h('span', { className: 'dshRemoteLiteBadge' }, t('idle'))),
        h('dl', { className: 'dshRemoteLiteFacts' },
          h('div', null, h('dt', null, t('path')), h('dd', { className: 'isMono', title: selectedSession.cwd ?? selectedSession.id }, selectedSession.cwd ?? selectedSession.id)),
          h('div', null, h('dt', null, t('model')), h('dd', null, model === undefined ? MODEL_PLACEHOLDER : `${modelInfo?.group.name ?? model.provider} / ${modelInfo?.model.name ?? model.model}`)),
          model?.reasoningEffort === undefined ? null : h('div', null, h('dt', null, t('reasoning')), h('dd', null, modelInfo?.model.reasoning?.efforts.find(effort => effort.id === model.reasoningEffort)?.name ?? model.reasoningEffort)),
          lastTurn === undefined ? null : h('div', null, h('dt', null, t('lastTurn')), h('dd', null, `${lastTurn}`)),
          state.detailLoading ? h('div', null, h('dt', null, t('loading')), h('dd', null, t('detailsLoading'))) : null),
        h('div', { className: 'dshRemoteLiteAsideActions' },
          h('button', {
            type: 'button',
            className: 'dshRemoteLiteButton isPrimary',
            onClick: () => { void runtime.openSession(selectedSession.id) },
          }, t('openFull')),
          h('button', {
            type: 'button',
            className: 'dshRemoteLiteButton',
            onClick: () => { void runtime.cacheSessionFiles(selectedSession.id) },
          }, t('cacheFiles'))),
        h('div', { className: 'dshRemoteLiteFileStats' },
          t('filesCached', { count: files.files, size: formatBytes(files.bytes) }),
          h('p', null, t('filesHint'))))
    }

    const workspacesSection = h('section', { className: 'dshRemoteLiteSection' },
      h('div', { className: 'dshRemoteLiteSectionHeading' },
        h('h2', null, t('tabsWorkspaces')),
        h('span', null, t('workspacesHint'))),
      filteredWorkspaces.length === 0
        ? h('div', { className: 'dshRemoteLiteEmpty' }, query === '' ? t('noWorkspaces') : t('noMatch'))
        : h('div', { className: 'dshRemoteLiteCards' }, ...filteredWorkspaces.map(workspaceCard)))

    const sessionsSection = h('section', { className: 'dshRemoteLiteSection isList' },
      h('div', { className: 'dshRemoteLiteSectionHeading' },
        h('h2', null, state.selectedWorkspaceId === undefined ? t('allSessions') : workspaceTitle.get(state.selectedWorkspaceId) ?? t('tabsSessions')),
        h('select', {
          className: 'dshRemoteLiteMobileWorkspace',
          value: state.selectedWorkspaceId ?? '',
          'aria-label': t('tabsWorkspaces'),
          onChange: (event: Event) => {
            const value = (event.target as HTMLSelectElement).value
            runtime.selectWorkspace(value === '' ? undefined : value)
          },
        },
          h('option', { value: '' }, t('allSessions')),
          ...workspaces.map(workspace => h('option', { key: workspace.workspaceId, value: workspace.workspaceId }, workspace.title || workspace.path))),
        h('div', { className: 'dshRemoteLiteSectionTools' },
          h('span', { className: 'dshRemoteLiteSectionHint' }, t('sessionsHint')),
          h('button', {
            type: 'button',
            className: 'dshRemoteLiteSmallButton isPrimary',
            onClick: () => { void runtime.createSession() },
          }, '+ ', t('newSession')))) ,
      scopedSessions.length === 0
        ? h('div', { className: 'dshRemoteLiteEmpty' }, query === '' ? t('noSessions') : t('noMatch'))
        : h('div', { className: 'dshRemoteLiteRows' },
          ...scopedSessions.slice(0, 300).map(sessionRow),
          scopedSessions.length > 300
            ? h('p', { className: 'dshRemoteLiteMuted' }, `${300} / ${scopedSessions.length}`)
            : null))

    const failuresBlock = catalog !== undefined && catalog.failures.length > 0
      ? h('details', { className: 'dshRemoteLiteFailures' },
        h('summary', null, t('providerFailures')),
        ...catalog.failures.map(failure => h('p', { key: failure.id }, `${failure.name}: ${failure.message}`)))
      : null

    const modelsSection = h('section', { className: 'dshRemoteLiteSection' },
      h('div', { className: 'dshRemoteLiteSectionHeading' },
        h('h2', null, t('tabsModels')),
        h('span', null, t('modelsHint'))),
      h('div', { className: 'dshRemoteLiteModelHeader' },
        h('label', { className: 'dshRemoteLiteSearch isSmall' },
          h('input', {
            type: 'search',
            value: state.modelQuery,
            placeholder: t('searchModels'),
            'aria-label': t('searchModels'),
            onChange: (event: Event) => runtime.setModelQuery((event.target as HTMLInputElement).value),
          })),
        selectedSession === undefined
          ? h('span', { className: 'dshRemoteLiteMuted' }, t('selectSessionForModel'))
          : h('span', { className: 'dshRemoteLiteSelectedModel' },
            t('model'), ': ', currentModel === undefined ? MODEL_PLACEHOLDER : findModel(catalog, currentModel)?.model.name ?? currentModel.model)),
      modelEffortRow(),
      state.modelLoading ? h('div', { className: 'dshRemoteLiteInlineLoading' }, t('loading')) : null,
      groups.length === 0
        ? h('div', { className: 'dshRemoteLiteEmpty' }, catalog === undefined ? t('noModels') : t('noMatch'))
        : h('div', { className: 'dshRemoteLiteModelGroups' },
          ...groups.map(group => h('section', { key: group.id, className: 'dshRemoteLiteModelGroup' },
            h('h3', null, h('span', null, group.name), h('span', { className: 'dshRemoteLiteBadge' }, String(group.models.length))),
            ...group.models.map(model => modelRow(group.id, group.name, model))))),
      failuresBlock)

    const body = h('div', { className: 'dshRemoteLiteBody' },
      h('nav', { className: 'dshRemoteLiteRail', 'aria-label': t('tabsWorkspaces') },
        h('button', {
          type: 'button',
          className: `dshRemoteLiteRailItem${state.selectedWorkspaceId === undefined ? ' isSelected' : ''}`,
          onClick: () => runtime.selectWorkspace(undefined),
        },
          h('span', { className: 'dshRemoteLiteRailGlyph' }, '◈'),
          h('span', { className: 'dshRemoteLiteRailText' }, t('allSessions')),
          h('span', { className: 'dshRemoteLiteRailCount' }, String(activeSessions.length))),
        ...filteredWorkspaces.map(workspace => h('button', {
          key: workspace.workspaceId,
          type: 'button',
          className: `dshRemoteLiteRailItem${state.selectedWorkspaceId === workspace.workspaceId ? ' isSelected' : ''}`,
          title: workspace.path,
          onClick: () => runtime.selectWorkspace(workspace.workspaceId),
        },
          h('span', { className: 'dshRemoteLiteRailGlyph' }, '▤'),
          h('span', { className: 'dshRemoteLiteRailText' }, workspace.title || workspace.path),
          h('span', { className: 'dshRemoteLiteRailCount' }, String(workspace.sessionIds.length)))),
        filteredWorkspaces.length === 0 ? h('p', { className: 'dshRemoteLiteRailEmpty' }, query === '' ? t('noWorkspaces') : t('noMatch')) : null),
      h('main', { className: `dshRemoteLiteMain${chatting ? ' isChat' : ''}` },
        chatting && selectedSession !== undefined
          ? chat === undefined
            ? h('div', { className: 'dshRemoteLiteChatEmpty' }, t('chatLoading'))
            : h(ChatView, {
              key: selectedSession.id,
              session: selectedSession,
              chat,
              catalog,
              currentModel,
              lang,
              t,
              onBack: () => runtime.closeChat(),
              onFull: () => { void runtime.openSession(selectedSession.id) },
            })
          : state.tab === 'workspaces' ? workspacesSection : state.tab === 'sessions' ? sessionsSection : modelsSection),
      chatting ? null : h('aside', { className: `dshRemoteLiteAside${selectedSession === undefined ? ' isIdle' : ''}` }, detailPane()))

    const footer = h('footer', { className: 'dshRemoteLiteFooter' },
      h('div', { className: 'dshRemoteLiteCacheStatus' },
        h('span', { className: `dshRemoteLitePulse${scheduler.running === undefined ? '' : ' isRunning'}`, 'aria-hidden': true }),
        h('span', { className: 'dshRemoteLiteCacheText' },
          scheduler.running !== undefined
            ? t('cacheRunning', { label: scheduler.running })
            : scheduler.paused
              ? t('cachePaused')
              : scheduler.queued > 0
                ? t('cacheQueue', { count: scheduler.queued })
                : t('cacheIdle')),
        h('span', { className: 'dshRemoteLiteCacheSummary' }, t('cacheSummary', {
          sessions: stats.sessions,
          details: stats.details,
          models: stats.models,
        }))),
      h('div', { className: 'dshRemoteLiteFooterActions' },
        h('button', {
          type: 'button',
          className: 'dshRemoteLiteButton',
          onClick: () => runtime.toggleCache(),
        }, scheduler.paused ? t('resumeCache') : t('pauseCache')),
        h('button', {
          type: 'button',
          className: 'dshRemoteLiteButton isPrimary',
          onClick: () => runtime.cacheNow(),
        }, t('cacheNow')),
        h('button', {
          type: 'button',
          className: 'dshRemoteLiteButton isDanger',
          onClick: () => {
            if (typeof window !== 'undefined' && !window.confirm(t('clearCacheConfirm'))) return
            runtime.clearCache()
          },
        }, t('clearCache'))))

    return h('div', { className: `dshRemoteLiteRoot${chatting ? ' isChatting' : ''}` },
      h('header', { className: 'dshRemoteLiteHeader' },
        h('div', { className: 'dshRemoteLiteHeaderTop' },
          h('span', { className: 'dshRemoteLiteTitleIcon' }, h(Icon, { size: 20 })),
          h('div', { className: 'dshRemoteLiteTitleGroup' },
            h('div', { className: 'dshRemoteLiteTitleLine' },
              h('h1', null, t('title')),
              h('button', {
                type: 'button',
                className: `dshRemoteLiteHostChip${remote ? ' isRemote' : ''}${online ? ' isOnline' : ''}`,
                title: t('switchHost'),
                'aria-label': `${t('switchHost')}: ${remote ? (status?.target?.name ?? t('remoteHost')) : t('localHost')}`,
                onClick: () => runtime.openHostPicker(),
              },
                h('i', { 'aria-hidden': true }),
                remote ? (status?.target?.name ?? t('remoteHost')) : t('localHost'),
                h('span', { className: 'dshRemoteLiteHostState' }, online ? t('online') : t('offline')),
                h('span', { className: 'dshRemoteLiteHostChevron', 'aria-hidden': true }, '⌄'))),
            h('p', null, t('subtitle'))),
          h('label', { className: 'dshRemoteLiteSearch' },
            h('svg', { viewBox: '0 0 24 24', width: 15, height: 15, fill: 'none', stroke: 'currentColor', strokeWidth: 1.8, 'aria-hidden': true },
              h('circle', { cx: 10.5, cy: 10.5, r: 6.5 }), h('path', { d: 'M15.5 15.5L21 21' })),
            h('input', {
              type: 'search',
              value: state.query,
              placeholder: t('search'),
              'aria-label': t('search'),
              onChange: (event: Event) => runtime.setQuery((event.target as HTMLInputElement).value),
            })),
          h('button', {
            type: 'button',
            className: 'dshRemoteLiteIconButton isHeader',
            title: t('refresh'),
            'aria-label': t('refresh'),
            onClick: () => { void runtime.refresh() },
          }, h('svg', { viewBox: '0 0 24 24', width: 17, height: 17, fill: 'none', stroke: 'currentColor', strokeWidth: 1.8, strokeLinecap: 'round', 'aria-hidden': true },
            h('path', { d: 'M20 12a8 8 0 1 1-2.34-5.66M20 3v5h-5' }))),
          h('button', {
            type: 'button',
            className: 'dshRemoteLiteIconButton isHeader',
            title: t('closeLabel'),
            'aria-label': t('closeLabel'),
            onClick: () => runtime.close(),
          }, '×')),
        h('div', { className: 'dshRemoteLiteTabs', role: 'tablist' },
          tabButton('workspaces', t('tabsWorkspaces'), workspaces.length),
          tabButton('sessions', t('tabsSessions'), activeSessions.length),
          tabButton('models', t('tabsModels'), modelCount))),
      body,
      footer,
      state.hostPickerOpen
        ? h(HostPicker, { state, t, onClose: () => runtime.closeHostPicker() })
        : null)

  }

  return { Panel, Icon, ToastHost }
}

function capitalize(value: string): string {
  return value === '' ? value : value[0]?.toUpperCase() + value.slice(1)
}

function fill(template: string, vars?: Record<string, string | number>): string {
  if (vars === undefined) return template
  return template.replace(/\{(\w+)\}/g, (_match, key: string) => String(vars[key] ?? ''))
}

function workspaceIdOf(sessionId: string, workspaces: readonly LiteWorkspace[]): string | undefined {
  for (const workspace of workspaces) {
    if (workspace.sessionIds.includes(sessionId)) return workspace.workspaceId
  }
  return undefined
}

function modelLabel(session: LiteSession, catalog: LiteModelCatalog | undefined): string {
  const selection = readSelection(session.projectionValues)
  if (selection === undefined) return ''
  return findModel(catalog, selection)?.model.name ?? selection.model
}

function readSelection(projectionValues: Readonly<Record<string, unknown>> | undefined): Selection | undefined {
  const value = projectionValues?.modelSelection
  if (typeof value !== 'object' || value === null) return undefined
  const record = value as { next?: unknown; lastUsed?: unknown }
  return selectionValue(record.next) ?? selectionValue(record.lastUsed)
}

function selectionValue(value: unknown): Selection | undefined {
  if (typeof value !== 'object' || value === null) return undefined
  const record = value as { provider?: unknown; model?: unknown; reasoningEffort?: unknown }
  if (typeof record.provider !== 'string' || typeof record.model !== 'string') return undefined
  return {
    provider: record.provider,
    model: record.model,
    ...(typeof record.reasoningEffort === 'string' ? { reasoningEffort: record.reasoningEffort } : {}),
  }
}

function effectiveModel(
  session: LiteSession,
  pending: LitePendingModel | undefined,
  detail: LiteDetail | undefined,
  catalog: LiteModelCatalog | undefined,
): Selection | undefined {
  if (pending?.sessionId === session.id) {
    return {
      provider: pending.provider,
      model: pending.model,
      ...(pending.reasoningEffort === undefined ? {} : { reasoningEffort: pending.reasoningEffort }),
    }
  }
  return readSelection(detail?.projectionValues) ?? readSelection(session.projectionValues) ?? catalog?.default
}

function findModel(catalog: LiteModelCatalog | undefined, selection: Selection | undefined): {
  group: LiteModelCatalog['groups'][number]
  model: LiteModelCatalog['groups'][number]['models'][number]
} | undefined {
  if (catalog === undefined || selection === undefined) return undefined
  for (const group of catalog.groups) {
    if (group.id !== selection.provider) continue
    const model = group.models.find(candidate => candidate.id === selection.model)
    if (model !== undefined) return { group, model }
  }
  return undefined
}

export const LITE_CSS = `
.dshRemoteLiteRoot{--rl-bg:var(--dsw-alias-bg-base,#fff);--rl-layer1:var(--dsw-alias-bg-layer-1,#fff);--rl-layer2:var(--dsw-alias-bg-layer-2,#f7f7f8);--rl-layer3:var(--dsw-alias-bg-layer-3,#f0f1f3);--rl-border:var(--dsw-alias-border-l2,rgba(0,0,0,.09));--rl-border-soft:var(--dsw-alias-border-l3,rgba(0,0,0,.055));--rl-text:var(--dsw-alias-label-primary,#1f2329);--rl-secondary:var(--dsw-alias-label-secondary,#646a73);--rl-tertiary:var(--dsw-alias-label-tertiary,#8f959e);--rl-brand:var(--dsw-alias-brand-primary,#4d6bfe);--rl-success:var(--dsw-alias-state-success-primary,#1a9e5c);--rl-warning:var(--dsw-alias-state-warning-primary,#b7791f);--rl-error:var(--dsw-alias-state-error-primary,#d23f3f);--rl-hover:var(--dsw-alias-interactive-bg-hover,rgba(0,0,0,.045));box-sizing:border-box;display:flex;flex-direction:column;width:100%;height:100%;min-height:0;background:var(--rl-bg);color:var(--rl-text);font-size:13px;line-height:1.5;overflow:hidden}
.dshRemoteLiteRoot *{box-sizing:border-box}
.dshRemoteLiteHeader{flex:0 0 auto;padding:16px 20px 0;background:linear-gradient(180deg,color-mix(in srgb,var(--rl-layer2) 80%,transparent),transparent);border-bottom:1px solid var(--rl-border-soft)}
.dshRemoteLiteHeaderTop{display:flex;align-items:center;gap:12px;min-width:0}
.dshRemoteLiteTitleIcon{flex:0 0 auto;display:grid;place-items:center;width:32px;height:32px;border-radius:9px;background:color-mix(in srgb,var(--rl-brand) 12%,transparent);color:var(--rl-brand)}
.dshRemoteLiteTitleGroup{min-width:0;flex:1 1 auto}
.dshRemoteLiteTitleLine{display:flex;align-items:center;gap:10px;flex-wrap:wrap;min-width:0}
.dshRemoteLiteTitleLine h1{margin:0;font-size:16px;font-weight:650;letter-spacing:-.01em;white-space:nowrap}
.dshRemoteLiteTitleGroup p{margin:2px 0 0;color:var(--rl-secondary);font-size:12px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.dshRemoteLiteHostChip{display:inline-flex;align-items:center;gap:6px;max-width:260px;padding:2px 8px;border:1px solid var(--rl-border);border-radius:999px;background:var(--rl-layer1);color:var(--rl-secondary);font-size:11px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.dshRemoteLiteHostChip i{width:6px;height:6px;flex:0 0 auto;border-radius:50%;background:var(--rl-tertiary)}
.dshRemoteLiteHostChip.isOnline i{background:var(--rl-success);box-shadow:0 0 0 3px color-mix(in srgb,var(--rl-success) 14%,transparent)}
.dshRemoteLiteHostChip.isRemote{border-color:color-mix(in srgb,var(--rl-brand) 26%,transparent);color:var(--rl-text)}
.dshRemoteLiteHostState{color:var(--rl-tertiary);font-size:10px}
.dshRemoteLiteSearch{flex:0 1 330px;min-width:150px;display:flex;align-items:center;gap:7px;height:32px;padding:0 10px;border:1px solid var(--rl-border);border-radius:9px;background:var(--rl-layer1);color:var(--rl-tertiary);transition:border-color .12s ease,box-shadow .12s ease}
.dshRemoteLiteSearch:focus-within{border-color:color-mix(in srgb,var(--rl-brand) 55%,var(--rl-border));box-shadow:0 0 0 3px color-mix(in srgb,var(--rl-brand) 12%,transparent)}
.dshRemoteLiteSearch input{flex:1 1 auto;min-width:0;border:0;outline:0;background:transparent;color:var(--rl-text);font:inherit;font-size:12px}
.dshRemoteLiteSearch input::placeholder{color:var(--rl-tertiary)}
.dshRemoteLiteSearch.isSmall{flex:0 1 230px;height:28px;padding:0 8px}
.dshRemoteLiteIconButton{display:inline-grid;place-items:center;flex:0 0 auto;width:28px;height:28px;padding:0;border:1px solid transparent;border-radius:7px;background:transparent;color:var(--rl-secondary);font:inherit;font-size:18px;line-height:1;cursor:pointer;transition:background .12s,color .12s,transform .08s}
.dshRemoteLiteIconButton:hover{background:var(--rl-hover);color:var(--rl-text)}
.dshRemoteLiteIconButton:active{transform:scale(.94)}
.dshRemoteLiteIconButton.isHeader{width:32px;height:32px;border-color:var(--rl-border);background:var(--rl-layer1)}
.dshRemoteLiteTabs{display:flex;gap:4px;margin-top:14px}
.dshRemoteLiteTab{display:inline-flex;align-items:center;gap:7px;height:34px;padding:0 12px;border:0;border-bottom:2px solid transparent;border-radius:8px 8px 0 0;background:transparent;color:var(--rl-secondary);font:inherit;font-size:13px;font-weight:500;cursor:pointer;transition:background .12s,color .12s}
.dshRemoteLiteTab:hover{background:var(--rl-hover);color:var(--rl-text)}
.dshRemoteLiteTab.isActive{color:var(--rl-text);border-bottom-color:var(--rl-brand)}
.dshRemoteLiteTabCount{display:inline-grid;place-items:center;min-width:19px;height:17px;padding:0 5px;border-radius:999px;background:var(--rl-layer3);color:var(--rl-secondary);font-size:10px;font-weight:600}
.dshRemoteLiteBody{flex:1 1 auto;min-height:0;display:grid;grid-template-columns:226px minmax(0,1fr) 322px;background:var(--rl-bg)}
.dshRemoteLiteRail{min-width:0;overflow:auto;padding:10px 8px;border-right:1px solid var(--rl-border-soft)}
.dshRemoteLiteRailItem{display:flex;align-items:center;gap:8px;width:100%;min-height:38px;padding:7px 8px;border:0;border-radius:8px;background:transparent;color:var(--rl-secondary);font:inherit;text-align:left;cursor:pointer;transition:background .12s,color .12s}
.dshRemoteLiteRailItem:hover{background:var(--rl-hover);color:var(--rl-text)}
.dshRemoteLiteRailItem.isSelected{background:color-mix(in srgb,var(--rl-brand) 10%,transparent);color:var(--rl-text)}
.dshRemoteLiteRailGlyph{flex:0 0 auto;width:18px;text-align:center;color:var(--rl-tertiary);font-size:13px}
.dshRemoteLiteRailItem.isSelected .dshRemoteLiteRailGlyph{color:var(--rl-brand)}
.dshRemoteLiteRailText{min-width:0;flex:1 1 auto;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;font-size:12px}
.dshRemoteLiteRailCount{flex:0 0 auto;color:var(--rl-tertiary);font-size:10px;font-variant-numeric:tabular-nums}
.dshRemoteLiteRailEmpty{margin:12px 8px;color:var(--rl-tertiary);font-size:11px;line-height:1.5}
.dshRemoteLiteMain{min-width:0;overflow:auto;padding:16px 18px 22px;scrollbar-gutter:stable}
.dshRemoteLiteSection{display:flex;flex-direction:column;gap:12px;min-height:100%}
.dshRemoteLiteSectionHeading{display:flex;align-items:flex-end;justify-content:space-between;gap:16px;flex-wrap:wrap}
.dshRemoteLiteSectionHeading h2{margin:0;font-size:14px;font-weight:650}
.dshRemoteLiteSectionHeading span{color:var(--rl-tertiary);font-size:11px}.dshRemoteLiteSectionHint{color:var(--rl-tertiary);font-size:11px}.dshRemoteLiteSectionTools{display:flex;align-items:center;gap:8px;margin-left:auto;flex-wrap:wrap;justify-content:flex-end}
.dshRemoteLiteCards{display:grid;grid-template-columns:repeat(auto-fill,minmax(260px,1fr));gap:10px}
.dshRemoteLiteCard{display:flex;flex-direction:column;min-width:0;border:1px solid var(--rl-border);border-radius:12px;background:var(--rl-layer1);overflow:hidden;transition:border-color .12s,box-shadow .12s,transform .12s}
.dshRemoteLiteCard:hover{border-color:color-mix(in srgb,var(--rl-brand) 25%,var(--rl-border));box-shadow:0 4px 14px color-mix(in srgb,#000 6%,transparent)}
.dshRemoteLiteCard.isSelected{border-color:color-mix(in srgb,var(--rl-brand) 45%,var(--rl-border));box-shadow:inset 3px 0 0 var(--rl-brand)}
.dshRemoteLiteCardMain{flex:1 1 auto;display:flex;flex-direction:column;gap:5px;min-width:0;padding:13px 14px 10px;border:0;background:transparent;color:inherit;font:inherit;text-align:left;cursor:pointer}
.dshRemoteLiteCardTitle{font-size:13px;font-weight:600;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.dshRemoteLiteCardPath{color:var(--rl-tertiary);font-size:11px;font-family:ui-monospace,SFMono-Regular,Menlo,Consolas,monospace;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.dshRemoteLiteCardMeta{display:flex;align-items:center;justify-content:space-between;gap:8px;color:var(--rl-secondary);font-size:11px;margin-top:3px}
.dshRemoteLiteCardActions{display:flex;align-items:center;gap:5px;padding:8px 10px;border-top:1px solid var(--rl-border-soft);background:color-mix(in srgb,var(--rl-layer2) 55%,transparent)}
.dshRemoteLiteSmallButton{display:inline-flex;align-items:center;justify-content:center;min-height:26px;padding:0 9px;border:1px solid var(--rl-border);border-radius:7px;background:var(--rl-layer1);color:var(--rl-secondary);font:inherit;font-size:11px;font-weight:500;white-space:nowrap;cursor:pointer;transition:background .12s,color .12s,border-color .12s,transform .08s}
.dshRemoteLiteSmallButton:hover{border-color:color-mix(in srgb,var(--rl-brand) 30%,var(--rl-border));background:var(--rl-hover);color:var(--rl-text)}
.dshRemoteLiteSmallButton:active{transform:scale(.97)}
.dshRemoteLiteSmallButton.isPrimary{border-color:transparent;background:var(--rl-brand);color:#fff}
.dshRemoteLiteSmallButton.isPrimary:hover{filter:brightness(1.06);color:#fff}
.dshRemoteLiteRows{display:flex;flex-direction:column;gap:4px}
.dshRemoteLiteRow{display:grid;grid-template-columns:14px minmax(0,1fr) auto;align-items:center;gap:10px;min-width:0;padding:10px 12px;border:1px solid transparent;border-radius:10px;background:var(--rl-layer1);cursor:pointer;transition:background .12s,border-color .12s,transform .08s}
.dshRemoteLiteRow:hover{border-color:var(--rl-border);background:color-mix(in srgb,var(--rl-layer2) 55%,var(--rl-layer1))}
.dshRemoteLiteRow.isSelected{border-color:color-mix(in srgb,var(--rl-brand) 38%,var(--rl-border));background:color-mix(in srgb,var(--rl-brand) 7%,var(--rl-layer1));box-shadow:inset 3px 0 0 var(--rl-brand)}
.dshRemoteLiteRow:active{transform:scale(.997)}
.dshRemoteLiteRow:focus-visible{outline:2px solid var(--rl-brand);outline-offset:1px}
.dshRemoteLiteDot{width:8px;height:8px;justify-self:center;border-radius:50%;background:var(--rl-tertiary);opacity:.55}
.dshRemoteLiteDot.isRunning{background:var(--rl-brand);opacity:1;box-shadow:0 0 0 3px color-mix(in srgb,var(--rl-brand) 15%,transparent)}
.dshRemoteLiteDot.isBlank{border:1.5px solid var(--rl-tertiary);background:transparent}
.dshRemoteLiteRowMain{min-width:0;display:flex;flex-direction:column;gap:3px}
.dshRemoteLiteRowTitleLine{display:flex;align-items:center;gap:7px;min-width:0}
.dshRemoteLiteRowTitle{min-width:0;font-size:13px;font-weight:550;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.dshRemoteLiteRowMeta{display:flex;align-items:center;gap:4px 12px;min-width:0;color:var(--rl-tertiary);font-size:11px;white-space:nowrap;overflow:hidden}
.dshRemoteLiteRowMeta.isWrapped{flex-wrap:wrap;white-space:normal;margin:6px 0}
.dshRemoteLiteMetaItem{display:inline-flex;align-items:center;gap:4px;min-width:0;overflow:hidden;text-overflow:ellipsis}
.dshRemoteLiteMetaLabel{color:var(--rl-tertiary);opacity:.72}
.dshRemoteLiteRowActions{display:flex;align-items:center;gap:4px;opacity:.65;transition:opacity .12s}
.dshRemoteLiteRow:hover .dshRemoteLiteRowActions,.dshRemoteLiteRow.isSelected .dshRemoteLiteRowActions{opacity:1}
.dshRemoteLiteBadge{display:inline-flex;align-items:center;height:18px;padding:0 6px;border-radius:999px;background:var(--rl-layer3);color:var(--rl-secondary);font-size:10px;font-weight:500;white-space:nowrap}
.dshRemoteLiteBadge.isAccent{background:color-mix(in srgb,var(--rl-brand) 12%,transparent);color:var(--rl-brand)}
.dshRemoteLiteAside{min-width:0;overflow:auto;padding:14px;border-left:1px solid var(--rl-border-soft);background:color-mix(in srgb,var(--rl-layer2) 38%,var(--rl-bg))}.dshRemoteLiteAside.isIdle{display:block}
.dshRemoteLiteAsideCard{display:flex;flex-direction:column;gap:10px;padding:14px;border:1px solid var(--rl-border);border-radius:12px;background:var(--rl-layer1)}
.dshRemoteLiteAsideCard h3{margin:0;font-size:13px;font-weight:650}
.dshRemoteLiteAsideHeading{display:flex;align-items:center;justify-content:space-between;gap:8px}
.dshRemoteLiteCacheChip{padding:2px 7px;border-radius:999px;background:var(--rl-layer3);color:var(--rl-tertiary);font-size:10px;font-weight:500;white-space:nowrap}
.dshRemoteLiteCacheChip.isCached{background:color-mix(in srgb,var(--rl-success) 12%,transparent);color:var(--rl-success)}
.dshRemoteLiteDetailTitle{font-size:15px;font-weight:650;line-height:1.35;overflow-wrap:anywhere}
.dshRemoteLiteFacts{display:flex;flex-direction:column;gap:0;margin:2px 0 0}
.dshRemoteLiteFacts>div{display:grid;grid-template-columns:72px minmax(0,1fr);gap:10px;padding:7px 0;border-top:1px solid var(--rl-border-soft)}
.dshRemoteLiteFacts dt{color:var(--rl-tertiary);font-size:11px}
.dshRemoteLiteFacts dd{margin:0;min-width:0;font-size:12px;overflow-wrap:anywhere;text-align:right}
.dshRemoteLiteFacts dd.isMono{font-family:ui-monospace,SFMono-Regular,Menlo,Consolas,monospace;font-size:11px}
.dshRemoteLiteAsideActions{display:flex;flex-wrap:wrap;gap:6px;margin-top:2px}
.dshRemoteLiteButton{display:inline-flex;align-items:center;justify-content:center;min-height:30px;padding:0 11px;border:1px solid var(--rl-border);border-radius:8px;background:var(--rl-layer1);color:var(--rl-secondary);font:inherit;font-size:12px;font-weight:500;white-space:nowrap;cursor:pointer;transition:background .12s,color .12s,border-color .12s,transform .08s}
.dshRemoteLiteButton:hover{border-color:color-mix(in srgb,var(--rl-brand) 30%,var(--rl-border));background:var(--rl-hover);color:var(--rl-text)}
.dshRemoteLiteButton:active{transform:scale(.97)}
.dshRemoteLiteButton.isPrimary{border-color:transparent;background:var(--rl-brand);color:#fff}
.dshRemoteLiteButton.isPrimary:hover{filter:brightness(1.06);color:#fff}
.dshRemoteLiteButton.isDanger{color:var(--rl-error);border-color:color-mix(in srgb,var(--rl-error) 22%,var(--rl-border))}
.dshRemoteLiteButton.isDanger:hover{background:color-mix(in srgb,var(--rl-error) 8%,transparent);border-color:color-mix(in srgb,var(--rl-error) 38%,var(--rl-border));color:var(--rl-error)}
.dshRemoteLiteFileStats{margin-top:2px;padding-top:9px;border-top:1px solid var(--rl-border-soft);color:var(--rl-secondary);font-size:11px}
.dshRemoteLiteFileStats p{margin:4px 0 0;color:var(--rl-tertiary);font-size:11px;line-height:1.5}
.dshRemoteLiteNotice{margin:0;padding:9px 10px;border-radius:8px;background:color-mix(in srgb,var(--rl-warning) 9%,transparent);color:color-mix(in srgb,var(--rl-warning) 70%,var(--rl-text));font-size:11px;line-height:1.5}
.dshRemoteLiteMuted{margin:0;color:var(--rl-tertiary);font-size:11px;line-height:1.5}
.dshRemoteLiteEmpty{display:flex;align-items:center;justify-content:center;min-height:160px;padding:24px;border:1px dashed var(--rl-border);border-radius:12px;color:var(--rl-tertiary);font-size:12px;text-align:center}
.dshRemoteLiteFooter{flex:0 0 auto;display:flex;align-items:center;justify-content:space-between;gap:12px;flex-wrap:wrap;padding:9px 16px;border-top:1px solid var(--rl-border-soft);background:var(--rl-layer1)}
.dshRemoteLiteCacheStatus{display:flex;align-items:center;gap:8px;min-width:0;flex:1 1 280px;flex-wrap:wrap}
.dshRemoteLitePulse{width:7px;height:7px;flex:0 0 auto;border-radius:50%;background:var(--rl-success);opacity:.8}
.dshRemoteLitePulse.isRunning{background:var(--rl-brand);animation:dshRemoteLitePulse 1.1s ease-in-out infinite}
.dshRemoteLiteCacheText{color:var(--rl-secondary);font-size:11px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.dshRemoteLiteCacheSummary{color:var(--rl-tertiary);font-size:11px;white-space:nowrap}
.dshRemoteLiteFooterActions{display:flex;align-items:center;gap:6px;flex-wrap:wrap}
.dshRemoteLiteModelHeader{display:flex;align-items:center;gap:10px;flex-wrap:wrap;justify-content:space-between}
.dshRemoteLiteSelectedModel{color:var(--rl-secondary);font-size:11px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.dshRemoteLiteInlineLoading{color:var(--rl-brand);font-size:11px}
.dshRemoteLiteModelGroups{display:grid;grid-template-columns:repeat(auto-fill,minmax(280px,1fr));gap:12px}
.dshRemoteLiteModelGroup{min-width:0;border:1px solid var(--rl-border);border-radius:12px;background:var(--rl-layer1);padding:12px}
.dshRemoteLiteModelGroup h3{display:flex;align-items:center;justify-content:space-between;gap:8px;margin:0 0 7px;font-size:12px;font-weight:650}
.dshRemoteLiteModelRow{display:flex;align-items:flex-start;gap:7px;width:100%;min-height:36px;padding:7px 6px;border:0;border-radius:7px;background:transparent;color:var(--rl-secondary);font:inherit;text-align:left;cursor:pointer;transition:background .12s,color .12s}
.dshRemoteLiteModelRow:hover{background:var(--rl-hover);color:var(--rl-text)}
.dshRemoteLiteModelRow.isSelected{background:color-mix(in srgb,var(--rl-brand) 9%,transparent);color:var(--rl-text)}
.dshRemoteLiteModelRow:disabled{cursor:progress;opacity:.8}
.dshRemoteLiteModelRow.isReadonly{cursor:default}
.dshRemoteLiteModelRow.isReadonly:hover{background:transparent;color:var(--rl-secondary)}
.dshRemoteLiteCheck{flex:0 0 auto;width:15px;height:20px;text-align:center;color:var(--rl-brand);font-weight:700;font-size:12px}
.dshRemoteLiteModelBody{min-width:0;flex:1 1 auto;display:flex;flex-direction:column;gap:1px}
.dshRemoteLiteModelName{font-size:12px;font-weight:550;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.dshRemoteLiteModelMeta{display:flex;align-items:center;gap:6px;min-width:0;color:var(--rl-tertiary);font-size:10px}
.dshRemoteLiteModelId{font-family:ui-monospace,SFMono-Regular,Menlo,Consolas,monospace;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.dshRemoteLiteModelDescription{min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;opacity:.8}
.dshRemoteLiteSpinner{flex:0 0 auto;width:12px;height:12px;margin-top:4px;border:1.5px solid color-mix(in srgb,var(--rl-brand) 25%,transparent);border-top-color:var(--rl-brand);border-radius:50%;animation:dshRemoteLiteSpin .7s linear infinite}
.dshRemoteLiteEffort{display:flex;align-items:center;gap:8px;font-size:11px;color:var(--rl-secondary)}
.dshRemoteLiteEffortLabel{color:var(--rl-tertiary)}
.dshRemoteLiteEffort select{min-height:26px;padding:0 22px 0 8px;border:1px solid var(--rl-border);border-radius:7px;background:var(--rl-layer1);color:var(--rl-text);font:inherit;font-size:11px}
.dshRemoteLiteFailures{border-top:1px solid var(--rl-border-soft);padding-top:8px;color:var(--rl-secondary);font-size:11px}
.dshRemoteLiteFailures summary{cursor:pointer;color:var(--rl-warning)}
.dshRemoteLiteFailures p{margin:5px 0 0;overflow-wrap:anywhere}
.dshRemoteLiteToasts{position:fixed;z-index:2147483001;left:50%;bottom:26px;transform:translateX(-50%);display:flex;flex-direction:column-reverse;gap:7px;max-width:min(520px,calc(100vw - 32px));pointer-events:none}
.dshRemoteLiteToast{pointer-events:auto;display:flex;align-items:center;gap:8px;max-width:100%;padding:9px 13px;border:1px solid var(--dsw-alias-border-l2,rgba(0,0,0,.12));border-radius:10px;background:var(--dsw-alias-bg-layer-1,#fff);color:var(--dsw-alias-label-primary,#1f2329);box-shadow:0 8px 28px rgba(0,0,0,.16);font-size:12px;line-height:1.45;overflow-wrap:anywhere;animation:dshRemoteLiteToastIn .16s ease-out}
.dshRemoteLiteToast.is-success{border-color:color-mix(in srgb,var(--dsw-alias-state-success-primary,#1a9e5c) 32%,transparent)}
.dshRemoteLiteToast.is-error{border-color:color-mix(in srgb,var(--dsw-alias-state-error-primary,#d23f3f) 36%,transparent);color:var(--dsw-alias-state-error-primary,#d23f3f)}
@keyframes dshRemoteLiteSpin{to{transform:rotate(360deg)}}
@keyframes dshRemoteLitePulse{0%,100%{opacity:.45;transform:scale(.85)}50%{opacity:1;transform:scale(1)}}
@keyframes dshRemoteLiteToastIn{from{opacity:0;transform:translateY(5px)}to{opacity:1;transform:none}}

.dshRemoteLiteRoot.isChatting .dshRemoteLiteBody{grid-template-columns:226px minmax(0,1fr)}.dshRemoteLiteRoot.isChatting .dshRemoteLiteFooter{display:none}
.dshRemoteLiteMain.isChat{padding:0;overflow:hidden;display:flex;min-height:0}
.dshRemoteLiteHostChip{appearance:none;font:inherit;cursor:pointer;transition:border-color .12s,background .12s,color .12s}
.dshRemoteLiteHostChip:hover{border-color:color-mix(in srgb,var(--rl-brand) 38%,var(--rl-border));color:var(--rl-text)}
.dshRemoteLiteHostChevron{color:var(--rl-tertiary);font-size:10px;margin-left:1px}
.dshRemoteLiteChat{display:flex;flex-direction:column;min-width:0;min-height:0;height:100%;flex:1 1 auto;background:var(--rl-bg)}
.dshRemoteLiteChatHeader{flex:0 0 auto;display:flex;align-items:center;gap:7px;flex-wrap:wrap;padding:10px 14px;border-bottom:1px solid var(--rl-border-soft);background:color-mix(in srgb,var(--rl-layer2) 42%,var(--rl-bg))}
.dshRemoteLiteChatTitle{display:flex;align-items:center;gap:7px;min-width:0;flex:1 1 140px}
.dshRemoteLiteChatTitle strong{min-width:0;font-size:13px;font-weight:650;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.dshRemoteLiteChatModel{height:28px;max-width:220px;min-width:0;padding:0 8px;border:1px solid var(--rl-border);border-radius:7px;background:var(--rl-layer1);color:var(--rl-text);font:inherit;font-size:11px}
.dshRemoteLiteChatScroll{flex:1 1 auto;min-height:0;overflow:auto;overscroll-behavior:contain;padding:16px 18px 10px;scrollbar-gutter:auto}
.dshRemoteLiteChatMessages{display:flex;flex-direction:column;gap:12px;max-width:840px;margin:0 auto;width:100%}
.dshRemoteLiteChatOlder{display:flex;align-items:center;justify-content:center;min-height:28px;margin:0 auto 12px;padding:0 10px;border:1px solid var(--rl-border);border-radius:8px;background:var(--rl-layer1);color:var(--rl-secondary);font:inherit;font-size:11px;cursor:pointer}
.dshRemoteLiteChatOlder:hover{background:var(--rl-hover);color:var(--rl-text)}
.dshRemoteLiteChatMessage{display:flex;min-width:0}
.dshRemoteLiteChatMessage.isUser{justify-content:flex-end}
.dshRemoteLiteChatMessage.isAssistant{justify-content:flex-start}
.dshRemoteLiteChatBubble{max-width:min(86%,720px);min-width:0;display:flex;flex-direction:column;gap:5px;padding:9px 12px;border:1px solid var(--rl-border-soft);border-radius:12px;background:var(--rl-layer1);box-shadow:0 1px 2px rgba(0,0,0,.035)}
.dshRemoteLiteChatMessage.isUser .dshRemoteLiteChatBubble{background:color-mix(in srgb,var(--rl-brand) 9%,var(--rl-layer1));border-color:color-mix(in srgb,var(--rl-brand) 22%,transparent);border-bottom-right-radius:4px}
.dshRemoteLiteChatMessage.isAssistant .dshRemoteLiteChatBubble{border-bottom-left-radius:4px}
.dshRemoteLiteChatMessage.isPending .dshRemoteLiteChatBubble{opacity:.7}
.dshRemoteLiteChatBubbleText{white-space:pre-wrap;overflow-wrap:anywhere;font-size:13px;line-height:1.6}
.dshRemoteLiteChatBubbleMeta{display:flex;align-items:center;gap:6px;color:var(--rl-tertiary);font-size:10px;justify-content:flex-end}
.dshRemoteLiteChatBubbleMeta.isError{color:var(--rl-error)}
.dshRemoteLiteChatReasoning{border-radius:7px;background:color-mix(in srgb,var(--rl-layer3) 55%,transparent);padding:5px 7px}
.dshRemoteLiteChatReasoning summary{cursor:pointer;color:var(--rl-tertiary);font-size:11px;user-select:none}
.dshRemoteLiteChatReasoning[open] summary{margin-bottom:4px}
.dshRemoteLiteChatReasoning .dshRemoteLiteChatBubbleText{color:var(--rl-secondary);font-size:12px}
.dshRemoteLiteChatTool{border:1px solid var(--rl-border-soft);border-radius:8px;background:color-mix(in srgb,var(--rl-layer2) 55%,transparent);padding:5px 8px;color:var(--rl-secondary);font-size:11px}
.dshRemoteLiteChatTool summary{cursor:pointer;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.dshRemoteLiteChatTool pre{margin:6px 0 0;max-height:180px;overflow:auto;white-space:pre-wrap;overflow-wrap:anywhere;color:var(--rl-tertiary);font:11px/1.5 ui-monospace,SFMono-Regular,Menlo,Consolas,monospace}
.dshRemoteLiteChatTool.isError{border-color:color-mix(in srgb,var(--rl-error) 32%,transparent);color:var(--rl-error)}
.dshRemoteLiteChatError{margin:8px auto;padding:8px 10px;max-width:100%;border:1px solid color-mix(in srgb,var(--rl-error) 30%,transparent);border-radius:8px;background:color-mix(in srgb,var(--rl-error) 7%,transparent);color:var(--rl-error);font-size:11px;overflow-wrap:anywhere}
.dshRemoteLiteChatSystem{margin:0 auto;color:var(--rl-tertiary);font-size:10px;text-align:center}
.dshRemoteLiteChatEmpty{display:flex;align-items:center;justify-content:center;min-height:160px;height:100%;color:var(--rl-tertiary);font-size:12px;text-align:center;padding:20px}
.dshRemoteLiteChatTyping{display:flex;align-items:center;gap:7px;margin:4px auto 0;color:var(--rl-tertiary);font-size:11px}
.dshRemoteLiteChatTyping i{width:6px;height:6px;border-radius:50%;background:var(--rl-brand);animation:dshRemoteLitePulse 1s ease-in-out infinite}
.dshRemoteLiteChatComposer{flex:0 0 auto;display:flex;align-items:flex-end;gap:8px;padding:10px 14px;border-top:1px solid var(--rl-border-soft);background:var(--rl-layer1)}
.dshRemoteLiteChatComposer textarea{flex:1 1 auto;min-width:0;min-height:44px;max-height:140px;resize:vertical;padding:8px 10px;border:1px solid var(--rl-border);border-radius:9px;background:var(--rl-bg);color:var(--rl-text);font:inherit;font-size:13px;line-height:1.5}
.dshRemoteLiteChatComposer textarea:focus{outline:none;border-color:color-mix(in srgb,var(--rl-brand) 55%,var(--rl-border));box-shadow:0 0 0 3px color-mix(in srgb,var(--rl-brand) 12%,transparent)}
.dshRemoteLiteChatComposerActions{display:flex;flex-direction:row;align-items:center;justify-content:space-between;gap:8px;width:100%}
.dshRemoteLiteChatHint{color:var(--rl-tertiary);font-size:10px;white-space:nowrap}
.dshRemoteLiteHostBackdrop{position:fixed;inset:0;z-index:40;display:grid;place-items:center;padding:20px;background:var(--dsw-alias-bg-mask-3,rgba(0,0,0,.28))}
.dshRemoteLiteHostPicker{box-sizing:border-box;width:min(560px,100%);max-height:min(640px,calc(100vh - 40px));display:flex;flex-direction:column;overflow:hidden;border:1px solid var(--rl-border);border-radius:14px;background:var(--rl-layer1);box-shadow:0 20px 60px rgba(0,0,0,.22)}
.dshRemoteLiteHostPicker>header{flex:0 0 auto;display:flex;align-items:flex-start;justify-content:space-between;gap:12px;padding:14px 16px;border-bottom:1px solid var(--rl-border-soft)}
.dshRemoteLiteHostPicker>header strong{display:block;font-size:14px;font-weight:650}
.dshRemoteLiteHostPicker>header p{margin:3px 0 0;color:var(--rl-secondary);font-size:11px;line-height:1.5}
.dshRemoteLiteHostList{flex:1 1 auto;min-height:0;overflow:auto;padding:8px 10px}
.dshRemoteLiteHostRow{display:flex;align-items:center;gap:9px;min-width:0;padding:9px 8px;border:1px solid transparent;border-radius:9px}
.dshRemoteLiteHostRow:hover{background:var(--rl-hover)}
.dshRemoteLiteHostRow.isCurrent{border-color:color-mix(in srgb,var(--rl-brand) 22%,transparent);background:color-mix(in srgb,var(--rl-brand) 5%,transparent)}
.dshRemoteLiteHostPulse{width:7px;height:7px;flex:0 0 auto;border-radius:50%;background:var(--rl-tertiary)}
.dshRemoteLiteHostPulse.isOnline{background:var(--rl-success);box-shadow:0 0 0 3px color-mix(in srgb,var(--rl-success) 14%,transparent)}
.dshRemoteLiteHostInfo{min-width:0;flex:1 1 auto;display:flex;flex-direction:column;gap:1px}
.dshRemoteLiteHostInfo strong{min-width:0;font-size:12px;font-weight:600;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.dshRemoteLiteHostInfo span{min-width:0;color:var(--rl-tertiary);font-size:10px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.dshRemoteLiteHostError{margin:8px 4px;padding:8px 10px;border:1px solid color-mix(in srgb,var(--rl-error) 28%,transparent);border-radius:8px;background:color-mix(in srgb,var(--rl-error) 7%,transparent);color:var(--rl-error);font-size:11px;line-height:1.5;overflow-wrap:anywhere}
.dshRemoteLiteHostPicker>footer{flex:0 0 auto;display:flex;align-items:center;justify-content:flex-end;gap:6px;flex-wrap:wrap;padding:10px 14px;border-top:1px solid var(--rl-border-soft);background:color-mix(in srgb,var(--rl-layer2) 40%,var(--rl-layer1))}


.dshRemoteLiteChatFileInput{display:none}
.dshRemoteLiteChatComposerBody{flex:1 1 auto;min-width:0;display:flex;flex-direction:column;gap:7px}
.dshRemoteLiteChatAttachments{display:flex;flex-wrap:wrap;gap:5px}
.dshRemoteLiteChatAttachment{display:inline-flex;align-items:center;gap:5px;max-width:100%;padding:3px 5px 3px 7px;border:1px solid var(--rl-border);border-radius:7px;background:var(--rl-layer2);color:var(--rl-secondary);font-size:11px}
.dshRemoteLiteChatAttachment.isError{border-color:color-mix(in srgb,var(--rl-error) 35%,transparent);color:var(--rl-error)}
.dshRemoteLiteChatAttachmentIcon{color:var(--rl-tertiary)}
.dshRemoteLiteChatAttachmentName{min-width:0;max-width:220px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.dshRemoteLiteChatAttachmentState{color:var(--rl-tertiary);font-size:10px;white-space:nowrap}
.dshRemoteLiteChatAttachmentState.isError{color:var(--rl-error)}
.dshRemoteLiteChatAttachmentState.isReady{color:var(--rl-success)}
.dshRemoteLiteChatAttachmentRemove{display:inline-grid;place-items:center;width:18px;height:18px;border:0;border-radius:50%;background:transparent;color:inherit;font:inherit;font-size:13px;line-height:1;cursor:pointer;opacity:.65}
.dshRemoteLiteChatAttachmentRemove:hover{opacity:1;background:var(--rl-hover)}
.dshRemoteLiteChatComposerMeta{display:flex;align-items:center;gap:8px;min-width:0;flex-wrap:wrap}
.dshRemoteLiteChatAttachButton{display:inline-flex;align-items:center;gap:4px;min-height:27px;padding:0 9px;border:1px solid var(--rl-border);border-radius:7px;background:var(--rl-layer1);color:var(--rl-secondary);font:inherit;font-size:11px;cursor:pointer}
.dshRemoteLiteChatAttachButton:hover{background:var(--rl-hover);color:var(--rl-text)}
.dshRemoteLiteChatAttachButton:disabled{opacity:.5;cursor:default}
.dshRemoteLiteChatFiles{display:flex;flex-wrap:wrap;gap:5px}
.dshRemoteLiteChatFile{display:inline-flex;align-items:center;gap:4px;max-width:100%;min-height:25px;padding:0 8px;border:1px solid var(--rl-border);border-radius:6px;background:var(--rl-layer1);color:var(--rl-secondary);font:inherit;font-size:11px;cursor:pointer;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.dshRemoteLiteChatFile:hover{border-color:color-mix(in srgb,var(--rl-brand) 32%,var(--rl-border));color:var(--rl-text)}
.dshRemoteLiteDownloadGlyph{color:var(--rl-brand);font-weight:700}
.dshRemoteLiteChatImageBox{display:inline-block;max-width:100%;min-width:80px;min-height:44px;vertical-align:top}.dshRemoteLiteChatImages{display:grid;grid-template-columns:repeat(auto-fill,minmax(120px,1fr));gap:6px;margin:3px 0}
.dshRemoteLiteChatImage{display:block;max-width:100%;max-height:320px;width:auto;height:auto;border-radius:8px;border:1px solid var(--rl-border-soft);object-fit:contain;background:var(--rl-layer2)}
.dshRemoteLiteChatImageFallback{display:flex;align-items:center;justify-content:center;min-height:80px;padding:10px;border:1px dashed var(--rl-border);border-radius:8px;background:var(--rl-layer2);color:var(--rl-tertiary);font-size:11px;text-align:center}
.dshRemoteLiteChatImageFallback.isPending{animation:dshRemoteLitePulse 1.2s ease-in-out infinite}
.dshRemoteLiteChatToolWrap{display:flex;flex-direction:column;gap:4px;min-width:0}
.dshRemoteLiteChatComposer>.dshRemoteLiteChatComposerBody>textarea{width:100%}
.dshRemoteLiteMarkdownP{margin:0 0 8px;white-space:pre-wrap}
.dshRemoteLiteMarkdownP:last-child{margin-bottom:0}
.dshRemoteLiteMarkdownHeading{margin:10px 0 6px;font-weight:650;line-height:1.35}
.dshRemoteLiteMarkdownHeading.is1{font-size:18px}
.dshRemoteLiteMarkdownHeading.is2{font-size:16px}
.dshRemoteLiteMarkdownHeading.is3{font-size:14px}
.dshRemoteLiteMarkdownHeading.is4,.dshRemoteLiteMarkdownHeading.is5,.dshRemoteLiteMarkdownHeading.is6{font-size:13px}
.dshRemoteLiteMarkdownHeading:first-child{margin-top:0}
.dshRemoteLiteMarkdownPre{margin:7px 0;padding:9px 10px;max-height:360px;overflow:auto;border:1px solid var(--rl-border-soft);border-radius:8px;background:color-mix(in srgb,var(--rl-layer3) 50%,var(--rl-bg));font:11px/1.55 ui-monospace,SFMono-Regular,Menlo,Consolas,monospace;white-space:pre;tab-size:2}
.dshRemoteLiteMarkdownCode{padding:1px 4px;border-radius:4px;background:color-mix(in srgb,var(--rl-layer3) 75%,transparent);font-family:ui-monospace,SFMono-Regular,Menlo,Consolas,monospace;font-size:11px}
.dshRemoteLiteMarkdownList{margin:5px 0 8px;padding-left:20px}
.dshRemoteLiteMarkdownList li{margin:2px 0;white-space:pre-wrap}
.dshRemoteLiteMarkdownQuote{margin:7px 0;padding:4px 10px;border-left:3px solid color-mix(in srgb,var(--rl-brand) 45%,transparent);color:var(--rl-secondary);white-space:pre-wrap}
.dshRemoteLiteMarkdownHr{margin:10px 0;border:0;border-top:1px solid var(--rl-border-soft)}
.dshRemoteLiteMarkdownLink{color:var(--rl-brand);text-decoration:underline;text-underline-offset:2px;overflow-wrap:anywhere}
.dshRemoteLiteMarkdownFileLink{display:inline-flex;align-items:center;gap:2px;padding:0;border:0;background:transparent;color:var(--rl-brand);font:inherit;font-size:inherit;text-decoration:underline;text-underline-offset:2px;cursor:pointer;overflow-wrap:anywhere}

@media(max-width:1120px){.dshRemoteLiteBody{grid-template-columns:198px minmax(0,1fr);grid-template-rows:minmax(0,1fr) auto}.dshRemoteLiteAside{display:block;grid-column:1/-1;max-height:36vh;border-left:0;border-top:1px solid var(--rl-border-soft)}.dshRemoteLiteAsideCard{border-radius:10px}.dshRemoteLiteSearch{flex-basis:240px}}
@media(max-width:780px){.dshRemoteLiteHeader{padding:12px 14px 0}.dshRemoteLiteTitleGroup p{display:none}.dshRemoteLiteSearch{order:3;flex-basis:100%;min-width:0}.dshRemoteLiteHeaderTop{flex-wrap:wrap}.dshRemoteLiteBody,.dshRemoteLiteRoot.isChatting .dshRemoteLiteBody{grid-template-columns:minmax(0,1fr);grid-template-rows:minmax(0,1fr) auto}.dshRemoteLiteRail{display:none}.dshRemoteLiteMain{padding:12px}.dshRemoteLiteAside{grid-column:1;max-height:44vh}.dshRemoteLiteAside.isIdle{display:none}.dshRemoteLiteRow{grid-template-columns:12px minmax(0,1fr)}.dshRemoteLiteRowActions{display:none}.dshRemoteLiteFooter{padding:8px 12px}.dshRemoteLiteCacheSummary{display:none}.dshRemoteLiteMobileWorkspace{display:inline-flex!important}.dshRemoteLiteSectionHint{display:none}.dshRemoteLiteChatHeader{padding:8px 10px}.dshRemoteLiteChatScroll{padding:12px 10px 8px}.dshRemoteLiteChatComposer{padding:8px 10px;flex-wrap:wrap}.dshRemoteLiteChatComposerActions{width:100%;flex-direction:row;align-items:center;justify-content:space-between}.dshRemoteLiteChatComposerMeta{gap:5px}.dshRemoteLiteChatHint{display:none}.dshRemoteLiteChatHint{font-size:10px}.dshRemoteLiteChatBubble{max-width:92%}.dshRemoteLiteHostBackdrop{padding:10px}.dshRemoteLiteHostPicker{max-height:calc(100vh - 20px)}}
.dshRemoteLiteMobileWorkspace{display:none;height:28px;max-width:180px;padding:0 8px;border:1px solid var(--rl-border);border-radius:7px;background:var(--rl-layer1);color:var(--rl-text);font:inherit;font-size:11px}
@media(prefers-reduced-motion:reduce){.dshRemoteLiteRoot *{animation:none!important;transition:none!important}}
`

export function installLiteStyles(clientModuleId: string): () => void {
  const style = document.createElement('style')
  style.dataset.plugin = clientModuleId
  style.dataset.pluginCss = 'dsh-remote-lite'
  style.textContent = LITE_CSS
  document.head.append(style)
  return () => style.remove()
}
