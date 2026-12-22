/**
 * Cache and prefetch policy tests for Remote Lite. These are transport-free:
 * they exercise the priority pump, abort/requeue behavior and the local
 * metadata mirror without a browser or Host.
 */

import assert from 'node:assert/strict'
import { CacheScheduler } from '../source/packages/plugin/src/client/lite/scheduler.ts'
import { LiteCache, hostKeyOf } from '../source/packages/plugin/src/client/lite/cache.ts'
import { extractChatMessages } from '../source/packages/plugin/src/client/lite/chat.ts'
import { parseInline, parseMarkdown } from '../source/packages/plugin/src/client/lite/markdown.ts'

const delay = (ms: number): Promise<void> => new Promise(resolve => setTimeout(resolve, ms))

async function schedulerOrdersHighPriorityFirst(): Promise<void> {
  const scheduler = new CacheScheduler()
  const order: string[] = []
  scheduler.enqueue({ id: 'low', priority: 7, label: 'low', run: async () => { order.push('low') } })
  scheduler.enqueue({ id: 'high', priority: 1, label: 'high', run: async () => { order.push('high') } })
  await delay(80)
  assert.deepEqual(order, ['high', 'low'])
  scheduler.dispose()
}

async function schedulerPreemptsAndRequeues(): Promise<void> {
  const scheduler = new CacheScheduler()
  const order: string[] = []
  let lowAttempts = 0
  scheduler.enqueue({
    id: 'low',
    priority: 6,
    label: 'low',
    run: async signal => {
      lowAttempts += 1
      if (lowAttempts === 1) {
        await new Promise<void>((_resolve, reject) => {
          signal.addEventListener('abort', () => reject(new Error('aborted')), { once: true })
        })
      }
      order.push('low')
    },
  })
  await delay(20)
  scheduler.enqueue({ id: 'high', priority: 0, label: 'high', run: async () => { order.push('high') } })
  await delay(120)
  assert.equal(lowAttempts, 2)
  assert.deepEqual(order, ['high', 'low'])
  scheduler.dispose()
}

async function cacheMirrorsAndRestores(): Promise<void> {
  const storage = new Map<string, string>()
  const fakeStorage = {
    getItem: (key: string) => storage.get(key) ?? null,
    setItem: (key: string, value: string) => { storage.set(key, value) },
    removeItem: (key: string) => { storage.delete(key) },
    clear: () => { storage.clear() },
    key: (_index: number) => null,
    get length() { return storage.size },
  } as unknown as Storage
  const cache = new LiteCache(fakeStorage)
  const hostKey = hostKeyOf({ mode: 'local' }, 'http://test')
  cache.setLive(hostKey, {
    workspaces: [{
      workspaceId: 'w1', path: '/work', title: 'Work', sessionIds: ['s1'],
      createdAt: '2026-01-01T00:00:00.000Z', updatedAt: '2026-01-01T00:00:00.000Z',
    }],
    sessions: [{
      id: 's1', displayTitle: 'Session one', updatedAt: 10, running: false, blank: false,
    }],
    archivedSessionIds: ['s2'],
  })
  cache.mergeDetail(hostKey, {
    sessionId: 's1',
    projectionValues: { modelSelection: { next: { provider: 'p', model: 'm' } } },
    fetchedAt: 20,
  })
  cache.flush(hostKey)
  const restored = new LiteCache(fakeStorage)
  const index = restored.read(hostKey)
  assert.equal(index.workspaces.length, 1)
  assert.equal(index.sessions.length, 1)
  assert.equal(index.archivedSessionIds[0], 's2')
  assert.equal(restored.hasDetail(hostKey, 's1'), true)
  assert.deepEqual(
    (index.sessions[0]?.projectionValues?.modelSelection as { next?: unknown } | undefined)?.next,
    { provider: 'p', model: 'm' },
  )
  assert.equal(restored.stats(hostKey).details, 1)
}

function markdownParsesLocalBlocks(): void {
  const blocks = parseMarkdown('# Title\n\n**bold** and `code` ![alt](img.png)\n\n```js\nconsole.log(1)\n```\n\n- one\n- two')
  assert.deepEqual(blocks.map(block => block.kind), ['heading', 'paragraph', 'code', 'list'])
  const paragraph = blocks[1]
  assert.equal(paragraph.kind, 'paragraph')
  const inline = parseInline(paragraph.kind === 'paragraph' ? paragraph.text : '')
  assert.equal(inline.some(token => token.kind === 'strong'), true)
  assert.equal(inline.some(token => token.kind === 'code'), true)
  assert.equal(inline.some(token => token.kind === 'image'), true)
}

function chatProjectionDropsHiddenAndRichRows(): void {
  const nodes = new Map<string, unknown>([
    ['u1', {
      key: 'u1', kind: 'user', visibility: 'visible',
      data: { time: 10, content: [
        { type: 'text', text: 'hello' },
        { type: 'file', attachment: { attachmentId: `sha256:${'a'.repeat(64)}`, name: 'a.txt' } },
        { type: 'image', attachment: { attachmentId: `sha256:${'b'.repeat(64)}`, mediaType: 'image/png' } },
      ] },
    }],
    ['a1', {
      key: 'a1', kind: 'assistant-step', visibility: 'visible',
      data: { time: 11, status: 'settled', blocks: [{ kind: 'reasoning', text: 'think' }, { kind: 'text', text: 'answer' }] },
    }],
    ['a2', {
      key: 'a2', kind: 'assistant-step', visibility: 'hidden',
      data: { time: 12, status: 'settled', blocks: [{ kind: 'text', text: 'hidden' }] },
    }],
    ['t1', {
      key: 't1', kind: 'tool-call', visibility: 'visible',
      data: { root: { kind: 'tool-result', name: 'write', content: [{ type: 'text', text: 'ok' }], call: { name: 'write', argsRaw: JSON.stringify({ file_path: '/tmp/out.txt' }) } } },
    }],
    ['e1', {
      key: 'e1', kind: 'turn-error', visibility: 'visible',
      data: { time: 13, message: 'failed' },
    }],
  ])
  const messages = extractChatMessages({
    order: ['u1', 'a1', 'a2', 't1', 'e1'],
    nodes: { get: (key: string) => nodes.get(key) },
  })
  assert.deepEqual(messages.map(message => message.role), ['user', 'assistant', 'tool', 'error'])
  assert.match(messages[0]?.text ?? '', /hello/)
  assert.equal(messages[0]?.files?.[0]?.name, 'a.txt')
  assert.equal(messages[0]?.images?.length, 1)
  assert.equal(messages[1]?.text, 'answer')
  assert.equal(messages[1]?.reasoning, 'think')
  assert.match(messages[2]?.text ?? '', /write/)
  assert.deepEqual(messages[2]?.files?.map(file => file.path), ['/tmp/out.txt'])
  assert.equal(messages[3]?.text, 'failed')
}

async function hostKeySeparatesHosts(): Promise<void> {
  assert.equal(hostKeyOf(undefined, 'http://local'), 'local:http://local')
  assert.equal(hostKeyOf({ mode: 'local' }, 'http://local'), 'local:http://local')
  assert.equal(hostKeyOf({ mode: 'remote', target: { deviceId: 'd1' } }, 'http://local'), 'remote:d1')
}

await schedulerOrdersHighPriorityFirst()
await schedulerPreemptsAndRequeues()
await cacheMirrorsAndRestores()
markdownParsesLocalBlocks()
chatProjectionDropsHiddenAndRichRows()
await hostKeySeparatesHosts()
console.log('lite tests passed')
