import type { EngineInterface, Register } from 'claude-code'
import { diff, plain } from './text'

type Row = Record<string, unknown>
type Usage = { since: number; rows: Record<string, [number, number, number]> }
type Block = { type: string; text?: string; data?: string; mimeType?: string }

const FOLDER = '.businessmap'
const MARK = '@file'
const HOUR = 3_600_000
const DAY = 24 * HOUR
const SHORT = 500
const HTML = 'card.html'
const TEXT = 'card.txt'
const BASE = 'base.html'
const PREVIOUS = 'previous.html'
const CARD_FILES = [HTML, TEXT, BASE, PREVIOUS]
const CARD_FOLDER = /^\d+$/
const CARD_PATH = /\.businessmap[\\/]+\d+\b/
const OLD_CARD_FILE = /^\d+(?:\.(?:base|previous))?\.(?:html|txt)$/
const KEEP = [
  'card_id', 'title', 'column_id', 'lane_id', 'owner_user_id', 'co_owner_ids',
  'size', 'deadline', 'is_blocked', 'revision', 'last_modified',
]

const isRow = (value: unknown): value is Row => typeof value === 'object' && value !== null && !Array.isArray(value)
const isMark = (card: unknown) => isRow(card) && String(card.description ?? '').trim() === MARK
const isEmpty = (value: unknown) => value == null || value === '' || (Array.isArray(value) && !value.length)

async function place($: EngineInterface) {
  const root = await $.session.root()
  const dir = `${root.replace(/[\\/]$/, '')}/${FOLDER}`
  const shown = (await $.session.cwd()) === root ? FOLDER : dir
  const file = (base: string, id: unknown, name: string) => {
    if (!CARD_FOLDER.test(String(id))) throw new Error(`invalid card_id: ${String(id)}`)
    return `${base}/${String(id)}/${name}`
  }
  return {
    dir,
    path: (id: unknown, name: string) => file(dir, id, name),
    show: (id: unknown, name: string) => file(shown, id, name),
  }
}

type Place = Awaited<ReturnType<typeof place>>

async function readIf($: EngineInterface, path: string): Promise<string | undefined> {
  return (await $.fs.exists(path)) ? $.fs.read(path) : undefined
}

async function setUp($: EngineInterface, at: Place) {
  const ignore = `${at.dir}/.gitignore`
  if (await $.fs.exists(ignore)) return
  await $.fs.write(ignore, '*\n')
  $.ui.toast(`Businessmap: the cards you read are saved in ${FOLDER}/, outside git. See /businessmap.`)
}

async function save($: EngineInterface, at: Place, id: unknown, html: string, sent?: unknown): Promise<string> {
  const draft = await readIf($, at.path(id, HTML))
  const base = await readIf($, at.path(id, BASE))
  const isPending = draft !== undefined && ![base, html, sent].includes(draft)
  await $.fs.write(at.path(id, TEXT), plain(html))
  await $.fs.write(at.path(id, BASE), html)
  if (isPending && base === html) return `There is an unsent draft in ${at.show(id, HTML)}.`
  if (isPending) await $.fs.write(at.path(id, PREVIOUS), draft)
  if (draft !== html) await $.fs.write(at.path(id, HTML), html)
  return isPending ? `There was an unsent draft, kept in ${at.show(id, PREVIOUS)}.` : ''
}

async function clean($: EngineInterface, at: Place, days: number) {
  const limit = (await $.clock.now()) - days * DAY
  for (const entry of await $.fs.list(at.dir)) {
    const path = `${at.dir}/${entry.name}`
    if (entry.kind === 'file' && OLD_CARD_FILE.test(entry.name) && entry.mtimeMs < limit) await $.fs.remove(path)
    if (entry.kind !== 'directory' || !CARD_FOLDER.test(entry.name)) continue
    const files = await $.fs.list(path)
    if (files.some(file => file.mtimeMs >= limit)) continue
    for (const { name } of files) if (CARD_FILES.includes(name)) await $.fs.remove(`${path}/${name}`)
    if (files.every(({ name }) => CARD_FILES.includes(name))) await $.fs.remove(path)
  }
}

async function count($: EngineInterface, tool: string, before: number, after: number) {
  for (let attempt = 0; attempt < 4; attempt++) {
    const held = await $.store.get('usage', { isVersioned: true })
    const usage = (held.value as Usage | undefined) ?? { since: await $.clock.now(), rows: {} }
    const [calls, was, is] = usage.rows[tool] ?? [0, 0, 0]
    const rows = { ...usage.rows, [tool]: [calls + 1, was + before, is + after] }
    if ((await $.store.set('usage', { ...usage, rows }, { ifVersion: held.version })).isSet) return
  }
}

async function shrinkRead($: EngineInterface, at: Place, cards: unknown[]) {
  const out: unknown[] = []
  for (const card of cards) {
    const html = isRow(card) ? card.description : undefined
    if (!isRow(card) || typeof html !== 'string' || !html) {
      out.push(card)
      continue
    }
    const id = card.card_id
    const note = await save($, at, id, html)
    const how = `To change it, edit ${at.show(id, HTML)} and send description "${MARK}". ${note}`.trim()
    out.push(html.length <= SHORT
      ? { ...card, how_to_edit: how }
      : { ...card, description: `[Read it in ${at.show(id, TEXT)} (${plain(html).length} characters). ${how}]` })
  }
  return out
}

async function shrinkWrite($: EngineInterface, at: Place, entries: Row[], sent: Map<string, unknown>) {
  const out: Row[] = []
  for (const entry of entries) {
    const cards = entry.affected_cards as Row[]
    if (!cards.length) out.push({ card_id: entry.card_id, result: 'no change' })
    for (const card of cards) {
      const short: Row = Object.fromEntries(KEEP.filter(key => !isEmpty(card[key])).map(key => [key, card[key]]))
      const html = card.description
      if (isMark(card)) {
        short.WARNING = `the description was saved as "${MARK}"; restore it from ${at.show(card.card_id, BASE)}`
      } else if (typeof html === 'string') {
        const base = await readIf($, at.path(card.card_id, BASE))
        if (base !== undefined) short.description_diff = diff(base, html)
        const note = await save($, at, card.card_id, html, sent.get(String(card.card_id)))
        if (note) short.draft = note
      }
      out.push(short)
    }
  }
  return out
}

function blocksOf(result: unknown, text: string | undefined): Block[] {
  const list = isRow(result) ? result.content : result
  if (Array.isArray(list) && list.length && list.every(block => isRow(block) && typeof block.type === 'string')) {
    return list as Block[]
  }
  return [{ type: 'text', text: typeof result === 'string' ? result : text ?? '' }]
}

function parse(text: string | undefined): unknown {
  try {
    return JSON.parse(text ?? '')
  } catch {
    return undefined
  }
}

async function shrink($: EngineInterface, payload: unknown, input: Row, days: number): Promise<unknown> {
  const read = isRow(payload) && Array.isArray(payload.cards) ? payload : undefined
  const isWrite = Array.isArray(payload) && payload.length > 0 &&
    payload.every(entry => isRow(entry) && Array.isArray(entry.affected_cards))
  if (!read && !isWrite) return undefined
  const at = await place($)
  await setUp($, at)
  if (!read) {
    const cards = Array.isArray(input.cards) ? input.cards.filter(isRow) : []
    return shrinkWrite($, at, payload as Row[], new Map(cards.map(card => [String(card.card_id), card.description])))
  }
  const cards = await shrinkRead($, at, read.cards as unknown[])
  await clean($, at, days).catch(() => undefined)
  return { ...read, cards }
}

async function report($: EngineInterface): Promise<string> {
  const names = new Set<string>()
  for (const tool of await $.tool.list()) {
    const server = /^mcp__(.+)__get_card_details_batch$/.exec(tool.name)?.[1]
    if (server) names.add(server)
  }
  const at = await place($)
  const usage = (await $.store.get('usage')) as Usage | undefined
  const number = (value: number) => String(Math.round(value)).replace(/\B(?=(\d{3})+$)/g, ',')
  const out = [
    names.size
      ? `Businessmap connection: ok (${[...names].join(', ')}).`
      : 'Businessmap connection: not found. Run in a terminal: claude mcp add --transport http businessmap https://<company>.businessmap.io/baiApi/v1/mcp. Then authorize it in My Account > AI > Connect an AI app and log in through /mcp.',
    `Card folder: ${at.dir}`,
  ]
  const rows = Object.entries(usage?.rows ?? {})
  if (!usage || !rows.length) return [...out, 'Savings: no cards read yet.'].join('\n')
  const total = rows.reduce((sum, [, row]) => [sum[0] + row[1], sum[1] + row[2]] as [number, number], [0, 0] as [number, number])
  out.push(`Characters since ${new Date(usage.since).toISOString().slice(0, 10)}:`)
  for (const [tool, [calls, before, after]] of rows) {
    out.push(`  ${tool}: ${calls}x, ${number(before)} → ${number(after)}`)
  }
  const saved = total[0] - total[1]
  const percent = total[0] ? Math.round((saved / total[0]) * 100) : 0
  out.push(`  total: ${number(total[0])} → ${number(total[1])} (${percent}% less, about ${number(saved / 3)} tokens)`)
  return out.join('\n')
}

export const register: Register = (on, options) => {
  const days = Math.max(1, Number(options.keepDays) || 7)

  on('session.start', async ($, e, next) => {
    await $.command.register({
      name: 'businessmap',
      description: 'Shows the Businessmap connection, the card folder and the token savings',
    })
    return next(e)
  })

  on('command.run', { command: 'businessmap' }, async $ => ({ text: await report($) }))

  on('tool.call', { tool: /^mcp__.+__(?:update_card_details|create_card)_batch$/ }, async ($, e, next) => {
    const input = e as unknown as Row
    const cards = Array.isArray(input.cards) ? (input.cards as unknown[]) : []
    if (!cards.some(isMark)) return next(e)

    const at = await place($)
    const now = await $.clock.now()
    const full: unknown[] = []
    for (const card of cards) {
      if (!isRow(card) || !isMark(card)) {
        full.push(card)
        continue
      }
      const id = card.card_id
      if (id === undefined) return { deny: `"${MARK}" only works for a card that already exists` }
      const html = await readIf($, at.path(id, HTML))
      if (html === undefined || !(await $.fs.exists(at.path(id, BASE)))) {
        return { deny: `card ${id} has no local copy: read the card, with description, before editing` }
      }
      if (now - (await $.fs.stat(at.path(id, BASE))).mtimeMs > HOUR) {
        return { deny: `card ${id} was read more than 1 hour ago: read it again before editing (the current draft will be kept)` }
      }
      if (!html.trim()) return { deny: `${at.show(id, HTML)} is empty` }
      full.push({ ...card, description: html, text_format: 'html' })
    }
    await count($, 'sent', JSON.stringify(full).length, JSON.stringify(cards).length).catch(() => undefined)
    return next({ ...e, cards: full } as typeof e)
  }).catch(($, e, next) => next.called ? next(e) : { deny: 'businessmap plugin: could not build the description; nothing was sent' })

  on('tool.run', { tool: /^mcp__.+_batch$/ }, async ($, e, next) => {
    const ran = await next(e)
    if (ran.deny !== undefined || ran.isError) return ran
    const blocks = blocksOf(ran.result, ran.text)
    if (blocks.length !== 1 || blocks[0]?.type !== 'text') return ran
    const original = blocks[0].text ?? ''
    const short = await shrink($, parse(original), e as unknown as Row, days).catch(() => undefined)
    if (short === undefined) return ran
    const text = JSON.stringify(short)
    await count($, e.tool.split('__').pop() ?? e.tool, original.length, text.length).catch(() => undefined)
    return { ...ran, content: [{ type: 'text', text }] }
  })

  on('tool.call', { tool: ['Read', 'Edit', 'Write', 'Bash', 'PowerShell', 'Grep'] }, async ($, e, next) => {
    const ran = await next(e)
    const { tool: _tool, tool_use_id: _id, ...input } = e as unknown as Row
    const sent = JSON.stringify(input)
    if (CARD_PATH.test(sent)) {
      await count($, 'files', 0, sent.length + (ran.text?.length ?? 0)).catch(() => undefined)
    }
    return ran
  })
}
