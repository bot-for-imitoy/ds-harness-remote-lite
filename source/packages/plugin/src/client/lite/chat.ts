/**
 * Basic transcript projection for Remote Lite.
 *
 * The official Web Chat owns rich Markdown, tool cards, approvals and file
 * actions. This module deliberately reduces the Chat target snapshot to the
 * rows a remote user needs for a basic conversation and collects only the
 * file/image references those rows must resolve locally. It never copies
 * session state; every row is derived from the live Chat snapshot on publish.
 */

import { messageFilePath } from '../../message-file-attachment.js'

export type LiteChatRole = 'user' | 'assistant' | 'tool' | 'error' | 'system'

export interface LiteChatFile {
  readonly name: string
  readonly path: string
}

export interface LiteChatImage {
  /** Inline Markdown source or an attachment descriptor. */
  readonly src?: string
  readonly alt?: string
  /** Markdown images render in place; this flag keeps them out of the gallery. */
  readonly inline?: boolean
  /** Present when the image is a message attachment read through the Session face. */
  readonly attachment?: unknown
}

export interface LiteChatMessage {
  readonly key: string
  readonly role: LiteChatRole
  readonly text: string
  readonly reasoning?: string
  readonly time?: number
  readonly status?: string
  readonly interrupted?: boolean
  readonly steering?: boolean
  readonly files?: readonly LiteChatFile[]
  readonly images?: readonly LiteChatImage[]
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
}

function record(value: unknown): Record<string, unknown> | undefined {
  return typeof value === 'object' && value !== null ? value as Record<string, unknown> : undefined
}

function textOf(value: unknown): string {
  return typeof value === 'string' ? value : ''
}

function unique<T>(items: readonly T[], key: (item: T) => string): T[] {
  const seen = new Set<string>()
  const result: T[] = []
  for (const item of items) {
    const id = key(item)
    if (seen.has(id)) continue
    seen.add(id)
    result.push(item)
  }
  return result
}

/** Flatten text blocks while collecting durable file and image attachments. */
export function contentAssets(content: unknown): {
  text: string
  files: LiteChatFile[]
  images: LiteChatImage[]
} {
  const parts: string[] = []
  const files: LiteChatFile[] = []
  const images: LiteChatImage[] = []
  if (!Array.isArray(content)) return { text: '', files, images }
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
      const attachment = item.attachment
      images.push({ attachment, alt: textOf(item.alt) || textOf(item.name) || 'image' })
      parts.push('[图片]')
      continue
    }
    if (type === 'file') {
      const attachment = record(item.attachment)
      const name = textOf(attachment?.name) || textOf(item.name) || 'file'
      const attachmentId = textOf(attachment?.attachmentId)
      if (attachmentId !== '') {
        const path = messageFilePath({ attachmentId, name, bytes: 0 })
        files.push({ name, path })
      }
      parts.push(name === '' ? '[文件]' : `[文件: ${name}]`)
      continue
    }
    if (type !== '') parts.push(`[${type}]`)
  }
  return { text: parts.join('\n').trim(), files: unique(files, file => file.path), images }
}

function imageKey(image: LiteChatImage): string {
  if (image.src !== undefined) return image.src
  const attachment = record(image.attachment)
  return textOf(attachment?.attachmentId) || String(image.attachment)
}

export function contentText(content: unknown): string {
  return contentAssets(content).text
}

function markdownImages(text: string): LiteChatImage[] {
  const images: LiteChatImage[] = []
  const pattern = /!\[([^\]]*)\]\(([^)\s]+)(?:\s+"[^"]*")?\)/g
  let match: RegExpExecArray | null
  while ((match = pattern.exec(text)) !== null) {
    const src = match[2]
    if (src === undefined || src === '') continue
    images.push({ src, alt: match[1] ?? '', inline: true })
  }
  return images
}

/** Recursively collect path-shaped strings from a tool's JSON arguments. */
function toolFiles(root: Record<string, unknown>): LiteChatFile[] {
  const call = record(root.call)
  const argsRaw = textOf(call?.argsRaw) || textOf(root.argsRaw)
  if (argsRaw === '') return []
  let args: unknown
  try { args = JSON.parse(argsRaw) as unknown } catch { return [] }
  const files: LiteChatFile[] = []
  const visit = (value: unknown, key: string, depth: number): void => {
    if (depth > 5 || files.length >= 8) return
    if (typeof value === 'string') {
      if (!/^(?:\/|[A-Za-z]:[\\/]|\.\.?\/)/.test(value) || value.length > 2048) return
      if (!/(?:path|file|target|source|output|input|document|image|artifact)/i.test(key)) return
      files.push({ name: value.slice(Math.max(value.lastIndexOf('/'), value.lastIndexOf('\\')) + 1), path: value })
      return
    }
    if (Array.isArray(value)) {
      for (const entry of value) visit(entry, key, depth + 1)
      return
    }
    const item = record(value)
    if (item === undefined) return
    for (const [childKey, child] of Object.entries(item)) visit(child, childKey, depth + 1)
  }
  visit(args, 'args', 0)
  return unique(files, file => file.path)
}

function toolMessage(node: ChatNodeLike, data: Record<string, unknown>): LiteChatMessage | undefined {
  const root = record(data.root)
  if (root === undefined) return undefined
  const name = textOf(root.name) || textOf(root.toolName) || '工具'
  const result = contentAssets(root.content)
  const args = textOf(root.argsRaw)
  const running = textOf(root.kind) !== 'tool-result'
  const title = running ? `工具 · ${name}（运行中）` : `工具 · ${name}`
  const body = result.text !== '' ? result.text : args !== '' ? args : running ? '正在执行…' : '已完成'
  const files = unique([...result.files, ...toolFiles(root)], file => file.path)
  return {
    key: textOf(node.key) || `tool:${name}`,
    role: 'tool',
    text: `${title}\n${body}`,
    ...(files.length === 0 ? {} : { files }),
    ...(result.images.length === 0 ? {} : { images: result.images }),
    ...(typeof root.time === 'number' ? { time: root.time } : {}),
    ...(root.isError === true ? { status: 'error' } : {}),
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
        const content = contentAssets(data.content)
        if (content.text === '' && content.files.length === 0 && content.images.length === 0) continue
        messages.push({
          key,
          role: 'user',
          text: content.text,
          ...(time === undefined ? {} : { time }),
          ...(content.files.length === 0 ? {} : { files: content.files }),
          ...(content.images.length === 0 ? {} : { images: content.images }),
          ...(kind === 'steering' ? { steering: true } : {}),
        })
        break
      }
      case 'assistant-step': {
        const blocks = Array.isArray(data.blocks) ? data.blocks : []
        const textParts: string[] = []
        const reasoningParts: string[] = []
        const files: LiteChatFile[] = []
        const images: LiteChatImage[] = []
        for (const block of blocks) {
          const item = record(block)
          if (item?.kind === 'text') {
            const text = textOf(item.text)
            if (text !== '') {
              textParts.push(text)
              images.push(...markdownImages(text))
            }
          } else if (item?.kind === 'reasoning') reasoningParts.push(textOf(item.text))
          else if (item?.kind === 'image') images.push({ attachment: item.attachment, alt: 'image' })
        }
        const text = textParts.join('\n').trim()
        const reasoning = reasoningParts.join('\n').trim()
        if (text === '' && reasoning === '' && files.length === 0 && images.length === 0) continue
        messages.push({
          key,
          role: 'assistant',
          text,
          ...(reasoning === '' ? {} : { reasoning }),
          ...(time === undefined ? {} : { time }),
          ...(textOf(data.status) === '' ? {} : { status: textOf(data.status) }),
          ...(data.interrupted === true ? { interrupted: true } : {}),
          ...(files.length === 0 ? {} : { files }),
          ...(images.length === 0 ? {} : { images: unique(images, imageKey) }),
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
  if (value === undefined) return undefined
  if (value.kind === 'error') return textOf(value.text) || '请求失败'
  if (value.ok !== false) return undefined
  const error = record(value.error)
  return textOf(error?.message) || textOf(value.message) || '请求失败'
}
