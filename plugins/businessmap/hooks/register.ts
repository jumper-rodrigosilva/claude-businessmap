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
const CARD_FILE = /^(\d+)(?:\.(?:base|anterior))?\.(?:html|txt)$/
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
  const file = (base: string, id: unknown, suffix: string) => {
    if (!/^\d+$/.test(String(id))) throw new Error(`card_id inválido: ${String(id)}`)
    return `${base}/${String(id)}${suffix}`
  }
  return {
    dir,
    path: (id: unknown, suffix: string) => file(dir, id, suffix),
    show: (id: unknown, suffix: string) => file(shown, id, suffix),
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
  $.ui.toast(`Business Map: os cards lidos ficam em ${FOLDER}/, fora do git. Veja /businessmap.`)
}

async function save($: EngineInterface, at: Place, id: unknown, html: string) {
  await $.fs.write(at.path(id, '.txt'), plain(html))
  await $.fs.write(at.path(id, '.html'), html)
  await $.fs.write(at.path(id, '.base.html'), html)
}

async function keepDraft($: EngineInterface, at: Place, id: unknown, html: string): Promise<string> {
  const draft = await readIf($, at.path(id, '.html'))
  const base = await readIf($, at.path(id, '.base.html'))
  if (draft === undefined || draft === base || draft === html) return ''
  await $.fs.write(at.path(id, '.anterior.html'), draft)
  return ` Havia um rascunho não enviado, guardado em ${at.show(id, '.anterior.html')}.`
}

async function clean($: EngineInterface, at: Place, days: number) {
  const groups = new Map<string, { names: string[]; last: number }>()
  for (const entry of await $.fs.list(at.dir)) {
    const id = entry.kind === 'file' ? CARD_FILE.exec(entry.name)?.[1] : undefined
    if (!id) continue
    const group = groups.get(id) ?? { names: [], last: 0 }
    group.names.push(entry.name)
    group.last = Math.max(group.last, entry.mtimeMs)
    groups.set(id, group)
  }
  const limit = (await $.clock.now()) - days * DAY
  for (const { names, last } of groups.values()) {
    if (last < limit) for (const name of names) await $.fs.remove(`${at.dir}/${name}`)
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
    const note = await keepDraft($, at, id, html)
    await save($, at, id, html)
    const how = `Para alterar, edite ${at.show(id, '.html')} e envie description "${MARK}".${note}`
    out.push(html.length <= SHORT
      ? { ...card, como_editar: how }
      : { ...card, description: `[Leia em ${at.show(id, '.txt')} (${plain(html).length} caracteres). ${how}]` })
  }
  return out
}

async function shrinkWrite($: EngineInterface, at: Place, entries: Row[]) {
  const out: Row[] = []
  for (const entry of entries) {
    const cards = entry.affected_cards as Row[]
    if (!cards.length) out.push({ card_id: entry.card_id, resultado: 'nenhuma mudança' })
    for (const card of cards) {
      const short: Row = Object.fromEntries(KEEP.filter(key => !isEmpty(card[key])).map(key => [key, card[key]]))
      const html = card.description
      if (isMark(card)) {
        short.ALERTA = `a descrição foi gravada como "${MARK}"; restaure de ${at.show(card.card_id, '.base.html')}`
      } else if (typeof html === 'string') {
        const base = await readIf($, at.path(card.card_id, '.base.html'))
        if (base !== undefined) short.description_diff = diff(base, html)
        await save($, at, card.card_id, html)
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

async function shrink($: EngineInterface, payload: unknown, days: number): Promise<unknown> {
  const read = isRow(payload) && Array.isArray(payload.cards) ? payload : undefined
  const isWrite = Array.isArray(payload) && payload.length > 0 &&
    payload.every(entry => isRow(entry) && Array.isArray(entry.affected_cards))
  if (!read && !isWrite) return undefined
  const at = await place($)
  await setUp($, at)
  if (!read) return shrinkWrite($, at, payload as Row[])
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
  const number = (value: number) => String(Math.round(value)).replace(/\B(?=(\d{3})+$)/g, '.')
  const out = [
    names.size
      ? `Conexão com o Business Map: ok (${[...names].join(', ')}).`
      : 'Conexão com o Business Map: não encontrada. Rode no terminal: claude mcp add --transport http businessmap https://<empresa>.businessmap.io/baiApi/v1/mcp. Depois autorize em My Account > AI > Connect an AI app e faça o login pelo /mcp.',
    `Pasta dos cards: ${at.dir}`,
  ]
  const rows = Object.entries(usage?.rows ?? {})
  if (!usage || !rows.length) return [...out, 'Economia: nenhum card lido ainda.'].join('\n')
  const total = rows.reduce((sum, [, row]) => [sum[0] + row[1], sum[1] + row[2]] as [number, number], [0, 0] as [number, number])
  out.push(`Caracteres desde ${new Date(usage.since).toISOString().slice(0, 10)}:`)
  for (const [tool, [calls, before, after]] of rows) {
    out.push(`  ${tool}: ${calls}x, ${number(before)} → ${number(after)}`)
  }
  const saved = total[0] - total[1]
  const percent = total[0] ? Math.round((saved / total[0]) * 100) : 0
  out.push(`  total: ${number(total[0])} → ${number(total[1])} (${percent}% a menos, cerca de ${number(saved / 3)} tokens)`)
  return out.join('\n')
}

export const register: Register = (on, options) => {
  const days = Math.max(1, Number(options.keepDays) || 7)

  on('session.start', async ($, e, next) => {
    await $.command.register({
      name: 'businessmap',
      description: 'Mostra a conexão com o Business Map, a pasta dos cards e a economia de tokens',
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
      if (id === undefined) return { deny: `"${MARK}" só serve para card que já existe` }
      const html = await readIf($, at.path(id, '.html'))
      if (html === undefined || !(await $.fs.exists(at.path(id, '.base.html')))) {
        return { deny: `card ${id} sem cópia local: leia o card, com description, antes de editar` }
      }
      if (now - (await $.fs.stat(at.path(id, '.base.html'))).mtimeMs > HOUR) {
        return { deny: `card ${id} lido há mais de 1 hora: leia de novo antes de editar (o rascunho atual será guardado)` }
      }
      if (!html.trim()) return { deny: `${at.show(id, '.html')} está vazio` }
      full.push({ ...card, description: html, text_format: 'html' })
    }
    await count($, 'envio', JSON.stringify(full).length, JSON.stringify(cards).length).catch(() => undefined)
    return next({ ...e, cards: full } as typeof e)
  }).catch(($, e, next) => next.called ? next(e) : { deny: 'plugin businessmap: não foi possível montar a descrição; nada foi enviado' })

  on('tool.run', { tool: /^mcp__.+_batch$/ }, async ($, e, next) => {
    const ran = await next(e)
    if (ran.deny !== undefined || ran.isError) return ran
    const blocks = blocksOf(ran.result, ran.text)
    if (blocks.length !== 1 || blocks[0]?.type !== 'text') return ran
    const original = blocks[0].text ?? ''
    const short = await shrink($, parse(original), days).catch(() => undefined)
    if (short === undefined) return ran
    const text = JSON.stringify(short)
    await count($, e.tool.split('__').pop() ?? e.tool, original.length, text.length).catch(() => undefined)
    return { ...ran, content: [{ type: 'text', text }] }
  })

  on('tool.call', { tool: ['Read', 'Edit', 'Write', 'Bash', 'PowerShell', 'Grep'] }, async ($, e, next) => {
    const ran = await next(e)
    const { tool: _tool, tool_use_id: _id, ...input } = e as unknown as Row
    const sent = JSON.stringify(input)
    if (/\.businessmap\b/.test(sent)) {
      await count($, 'arquivos', 0, sent.length + (ran.text?.length ?? 0)).catch(() => undefined)
    }
    return ran
  })
}
