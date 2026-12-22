/**
 * Small, dependency-free Markdown parser for Remote Lite.
 *
 * Rendering happens entirely in the browser: the Host only supplies message
 * text. The parser returns an inert tree (no HTML strings) so React owns
 * escaping. It covers the constructs chat answers use most: paragraphs,
 * headings, fenced/indented code, inline code, emphasis, links, images, lists,
 * quotes and horizontal rules.
 */

export type MarkdownBlock =
  | { readonly kind: 'paragraph'; readonly text: string }
  | { readonly kind: 'heading'; readonly level: number; readonly text: string }
  | { readonly kind: 'code'; readonly lang: string; readonly code: string }
  | { readonly kind: 'list'; readonly ordered: boolean; readonly items: readonly string[] }
  | { readonly kind: 'quote'; readonly text: string }
  | { readonly kind: 'hr' }

export type InlineToken =
  | { readonly kind: 'text'; readonly text: string }
  | { readonly kind: 'code'; readonly text: string }
  | { readonly kind: 'strong'; readonly children: readonly InlineToken[] }
  | { readonly kind: 'em'; readonly children: readonly InlineToken[] }
  | { readonly kind: 'link'; readonly href: string; readonly children: readonly InlineToken[] }
  | { readonly kind: 'image'; readonly src: string; readonly alt: string }

const BLOCK_START = /^(?:#{1,6}\s|```|~~~|>\s?|[-*+]\s|\d+[.)]\s|(?:---+|___+|\*\*\*+)\s*$)/

function isBlockStart(line: string): boolean {
  return BLOCK_START.test(line)
}

/** Parse block-level Markdown into a plain, serializable tree. */
export function parseMarkdown(input: string): MarkdownBlock[] {
  const lines = input.replace(/\r\n?/g, '\n').split('\n')
  const blocks: MarkdownBlock[] = []
  let index = 0
  while (index < lines.length) {
    const line = lines[index] ?? ''
    if (line.trim() === '') { index += 1; continue }

    const fence = /^(```+|~~~+)\s*([^\s`]*)\s*$/.exec(line)
    if (fence !== null) {
      const marker = fence[1] ?? '```'
      const lang = fence[2] ?? ''
      const code: string[] = []
      index += 1
      while (index < lines.length && !(lines[index] ?? '').startsWith(marker)) {
        code.push(lines[index] ?? '')
        index += 1
      }
      if (index < lines.length) index += 1
      blocks.push({ kind: 'code', lang, code: code.join('\n') })
      continue
    }

    const heading = /^(#{1,6})\s+(.*)$/.exec(line)
    if (heading !== null) {
      blocks.push({ kind: 'heading', level: heading[1]?.length ?? 1, text: heading[2] ?? '' })
      index += 1
      continue
    }

    if (/^(?:---+|___+|\*\*\*+)\s*$/.test(line)) {
      blocks.push({ kind: 'hr' })
      index += 1
      continue
    }

    if (/^>\s?/.test(line)) {
      const quote: string[] = []
      while (index < lines.length && /^>\s?/.test(lines[index] ?? '')) {
        quote.push((lines[index] ?? '').replace(/^>\s?/, ''))
        index += 1
      }
      blocks.push({ kind: 'quote', text: quote.join('\n') })
      continue
    }

    const listItem = /^\s*([-*+]|\d+[.)])\s+(.*)$/.exec(line)
    if (listItem !== null) {
      const ordered = /\d/.test(listItem[1] ?? '')
      const items: string[] = []
      while (index < lines.length) {
        const item = /^\s*([-*+]|\d+[.)])\s+(.*)$/.exec(lines[index] ?? '')
        if (item === null) break
        items.push(item[2] ?? '')
        index += 1
      }
      blocks.push({ kind: 'list', ordered, items })
      continue
    }

    const paragraph: string[] = []
    while (index < lines.length) {
      const next = lines[index] ?? ''
      if (next.trim() === '' || (paragraph.length > 0 && isBlockStart(next))) break
      paragraph.push(next)
      index += 1
    }
    if (paragraph.length > 0) blocks.push({ kind: 'paragraph', text: paragraph.join('\n') })
  }
  return blocks
}

/** Parse inline Markdown. Unmatched markers stay literal text. */
export function parseInline(input: string): InlineToken[] {
  const tokens: InlineToken[] = []
  let text = ''
  const flush = (): void => {
    if (text !== '') {
      tokens.push({ kind: 'text', text })
      text = ''
    }
  }
  for (let index = 0; index < input.length;) {
    const char = input[index] ?? ''
    if (char === '`') {
      const end = input.indexOf('`', index + 1)
      if (end > index + 1) {
        flush()
        tokens.push({ kind: 'code', text: input.slice(index + 1, end) })
        index = end + 1
        continue
      }
    }
    if (char === '!' && input[index + 1] === '[') {
      const image = parseLinkLike(input, index + 1)
      if (image !== undefined) {
        flush()
        tokens.push({ kind: 'image', src: image.href, alt: image.label })
        index = image.end
        continue
      }
    }
    if (char === '[') {
      const link = parseLinkLike(input, index)
      if (link !== undefined) {
        flush()
        tokens.push({ kind: 'link', href: link.href, children: parseInline(link.label) })
        index = link.end
        continue
      }
    }
    if ((char === '*' || char === '_') && input[index + 1] === char) {
      const marker = `${char}${char}`
      const end = input.indexOf(marker, index + 2)
      if (end > index + 2) {
        flush()
        const inner = input.slice(index + 2, end)
        tokens.push(inner === '' ? { kind: 'text', text: inner } : { kind: 'strong', children: parseInline(inner) })
        index = end + 2
        continue
      }
    }
    if (char === '*' || char === '_') {
      const end = input.indexOf(char, index + 1)
      if (end > index + 1) {
        const inner = input.slice(index + 1, end)
        if (inner.trim() !== '' && !/^\s|\s$/.test(inner)) {
          flush()
          tokens.push({ kind: 'em', children: parseInline(inner) })
          index = end + 1
          continue
        }
      }
    }
    text += char
    index += 1
  }
  flush()
  return tokens
}

function parseLinkLike(input: string, start: number): { label: string; href: string; end: number } | undefined {
  const labelEnd = findClosing(input, start + 1, '[', ']')
  if (labelEnd === -1 || input[labelEnd + 1] !== '(') return undefined
  const hrefEnd = findClosing(input, labelEnd + 2, '(', ')')
  if (hrefEnd === -1) return undefined
  const href = input.slice(labelEnd + 2, hrefEnd).trim().replace(/^<|>$/g, '')
  if (href === '') return undefined
  return { label: input.slice(start + 1, labelEnd), href, end: hrefEnd + 1 }
}

function findClosing(input: string, from: number, open: string, close: string): number {
  let depth = 1
  for (let index = from; index < input.length; index += 1) {
    const char = input[index]
    if (char === open) depth += 1
    else if (char === close) {
      depth -= 1
      if (depth === 0) return index
    }
  }
  return -1
}
