/**
 * Basic transcript projection for Remote Lite.
 *
 * The official Web Chat owns rich Markdown, tool cards, approvals and file
 * actions. This module deliberately reduces the Chat target snapshot to the
 * few rows a remote user needs for a basic conversation: human input, assistant
 * text/reasoning, tool status and terminal errors. It never copies session
 * state; every row is derived from the live Chat snapshot on each publish.
 */

export type LiteChatRole = 'user' | 'assistant' | 'tool' | 'error' | 'system'

export interface LiteChatMessage {
  readonly key: string
  readonly role: LiteChatRole
  readonly text: string
  readonly reasoning?: string
  readonly time?: number
  readonly status?: string
  readonly interrupted?: boolean
  readonly steering?: boolean
}

interface ChatSnapshotLike {
  readonly order?: readonly unknown[]
  readonly nodes?: { get?(key: string): unknown }
}

interface ChatNodeLike {
  readonly key?: unknown
  readonly kind?: unknown
  readonly data?: unknown
  readonly visibility?: unknown
  readonly anchorSeq?: unknown
}

function record(value: unknown): Record<string, unknown> | undefined {
  return typeof value === 'object' && value !== null ? value as Record<string, unknown> : undefined
}

function textOf(value: unknown): string {
  return typeof value === 'string' ? value : ''
}

/** Flatten the text blocks of a user/tool content array, keeping attachment placeholders. */
export function contentText(content: unknown): string {
  if (!Array.isArray(content)) return ''
  const parts: string[] = []
  for (const block of content) {
    const item = record(block)
    if (item === undefined) continue
    const type = textOf(item.type)
    if (type === 'text') {
      const text = textOf(item.text)
      if (text !== '') parts.push(text)
      continue
    }
    if (type === 'image') {
      parts.push('[图片]')
      continue
    }
    if (type === 'file') {
      const attachment = record(item.attachment)
      const name = textOf(attachment?.name) || textOf(item.name)
      parts.push(name === '' ? '[文件]' : `[文件: ${name}]`)
      continue
    }
    if (type !== '') parts.push(`[${type}]`)
  }
  return parts.join('\n').trim()
}

function toolMessage(node: ChatNodeLike, data: Record<string, unknown>): LiteChatMessage | undefined {
  const root = record(data.root)
  if (root === undefined) return undefined
  const name = textOf(root.name) || textOf(root.toolName) || '工具'
  const result = contentText(root.content)
  const args = textOf(root.argsRaw)
  const running = textOf(root.kind) !== 'tool-result'
  const title = running ? `工具 · ${name}（运行中）` : `工具 · ${name}`
  const body = result !== '' ? result : args !== '' ? args : running ? '正在执行…' : '已完成'
  return {
    key: textOf(node.key) || `tool:${name}`,
    role: 'tool',
    text: `${title}\n${body}`,
    ...(typeof root.time === 'number' ? { time: root.time } : {}),
    ...(typeof root.isError === 'boolean' && root.isError ? { status: 'error' } : {}),
  }
}

export function extractChatMessages(snapshot: unknown): LiteChatMessage[] {
  const chat = record(snapshot) as ChatSnapshotLike | undefined
  if (chat === undefined || !Array.isArray(chat.order) || chat.nodes?.get === undefined) return []
  const messages: LiteChatMessage[] = []
  for (const rawKey of chat.order) {
    if (typeof rawKey !== 'string') continue
    const rawNode = chat.nodes.get(rawKey)
    if (rawNode === undefined) continue
    const node = record(rawNode) as ChatNodeLike | undefined
    if (node === undefined || node.visibility === 'hidden') continue
    const kind = textOf(node.kind)
    const data = record(node.data)
    if (data === undefined) continue
    const key = textOf(node.key) || rawKey
    const time = typeof data.time === 'number' ? data.time : undefined
    switch (kind) {
      case 'user':
      case 'steering': {
        const text = contentText(data.content)
        if (text === '') continue
        messages.push({
          key,
          role: 'user',
          text,
          ...(time === undefined ? {} : { time }),
          ...(kind === 'steering' ? { steering: true } : {}),
        })
        break
      }
      case 'assistant-step': {
        const blocks = Array.isArray(data.blocks) ? data.blocks : []
        const textParts: string[] = []
        const reasoningParts: string[] = []
        for (const block of blocks) {
          const item = record(block)
          if (item?.kind === 'text') textParts.push(textOf(item.text))
          else if (item?.kind === 'reasoning') reasoningParts.push(textOf(item.text))
        }
        const text = textParts.join('\n').trim()
        const reasoning = reasoningParts.join('\n').trim()
        if (text === '' && reasoning === '') continue
        messages.push({
          key,
          role: 'assistant',
          text,
          ...(reasoning === '' ? {} : { reasoning }),
          ...(time === undefined ? {} : { time }),
          ...(textOf(data.status) === '' ? {} : { status: textOf(data.status) }),
          ...(data.interrupted === true ? { interrupted: true } : {}),
        })
        break
      }
      case 'tool-call': {
        const message = toolMessage(node, data)
        if (message !== undefined) messages.push(message)
        break
      }
      case 'turn-error': {
        const text = textOf(data.message) || '本轮执行失败'
        messages.push({ key, role: 'error', text, ...(time === undefined ? {} : { time }) })
        break
      }
      case 'compaction': {
        messages.push({ key, role: 'system', text: '上下文已压缩', ...(time === undefined ? {} : { time }) })
        break
      }
      default:
        break
    }
  }
  return messages
}

export function resultErrorMessage(result: unknown): string | undefined {
  const value = record(result)
  if (value === undefined || value.ok !== false) return undefined
  const error = record(value.error)
  return textOf(error?.message) || textOf(value.message) || '请求失败'
}
