import { expect, mock, test } from 'claude-code/testing'
import type { On } from 'claude-code'
import { diff, plain } from '../hooks/text'

const DAY = 86_400_000
const NOW = 100 * DAY
const HTML = `<h3>Criteria</h3><ul><li><p>First caf&eacute; &amp; ok</p></li><li>Second</li></ul><p>${'text '.repeat(120)}</p>`

type File = { text: string; at: number }

function world(on: On, root = '/proj') {
  const files = new Map<string, File>()
  const sent: Record<string, unknown>[] = []
  const answers: unknown[] = []
  mock.clock(on, { now: NOW })
  mock.store(on)
  on('session.root', () => ({ value: root }))
  on('session.cwd', () => ({ value: root }))
  on('ui.toast', () => ({ value: undefined }))
  on('fs.exists', (_, e) => ({ value: files.has(e.path) }))
  on('fs.read', (_, e) => ({ value: files.get(e.path)?.text ?? '' }))
  on('fs.write', (_, e) => {
    files.set(e.path, { text: e.text, at: NOW })
    return { value: undefined }
  })
  on('fs.remove', (_, e) => {
    files.delete(e.path)
    return { value: undefined }
  })
  on('fs.stat', (_, e) => ({
    value: { kind: 'file', size: 1, mtimeMs: files.get(e.path)?.at ?? 0, isLink: false, version: 1 },
  }))
  on('fs.list', (_, e) => {
    const entries = new Map<string, any>()
    for (const [path, file] of files) {
      if (!path.startsWith(`${e.path}/`)) continue
      const [name = '', ...rest] = path.slice((e.path ?? '').length + 1).split('/')
      entries.set(name, rest.length
        ? { name, kind: 'directory', size: 0, mtimeMs: 0, isLink: false }
        : { name, kind: 'file', size: 1, mtimeMs: file.at, isLink: false })
    }
    return { value: [...entries.values()] }
  })
  on('tool.run', (_, e) => {
    sent.push(e as unknown as Record<string, unknown>)
    const text = JSON.stringify(answers.shift() ?? 'ok')
    return { result: text, text }
  })
  return { files, sent, answers }
}

const read = 'mcp__businessmap__get_card_details_batch'
const update = 'mcp__claude_ai_Businessmap__update_card_details_batch'
const run = async ($: any, tool: string, input: object) => JSON.parse((await $.tool.run({ tool, tool_use_id: 't', ...input })).content[0].text)

test('reading keeps the description in files, outside git', async ($, on) => {
  const { files, answers } = world(on)
  answers.push({ cards: [{ card_id: 7, title: 'T', description: HTML }] })
  const { cards } = await run($, read, { card_ids: [7] })
  expect(cards[0].title).toBe('T')
  expect(cards[0].description).toMatch(/\.businessmap\/7\/card\.txt/)
  expect(cards[0].description.length < 260).toBe(true)
  expect(files.get('/proj/.businessmap/7/card.html')?.text).toBe(HTML)
  expect(files.get('/proj/.businessmap/7/card.txt')?.text).toMatch(/- First café & ok\n- Second/)
  expect(files.get('/proj/.businessmap/.gitignore')?.text).toBe('*\n')
})

test('a short description stays in the conversation', async ($, on) => {
  const { answers } = world(on)
  answers.push({ cards: [{ card_id: 7, description: '<p>short</p>' }] })
  const { cards } = await run($, read, { card_ids: [7] })
  expect(cards[0].description).toBe('<p>short</p>')
  expect(cards[0].how_to_edit).toMatch(/@file/)
})

test('windows paths', async ($, on) => {
  const { files, answers } = world(on, 'C:\\Users\\ana\\proj')
  answers.push({ cards: [{ card_id: 7, description: HTML }] })
  await run($, read, { card_ids: [7] })
  expect([...files.keys()].join(' ')).toMatch(/7\/card\.html/)
})

test('@file sends the edited file, whatever the connection is called', async ($, on) => {
  const { files, sent } = world(on)
  files.set('/proj/.businessmap/7/card.html', { text: '<p>new</p>', at: NOW })
  files.set('/proj/.businessmap/7/base.html', { text: '<p>old</p>', at: NOW - 1000 })
  const ran = await $.tool.call({ tool: update, cards: [{ card_id: 7, description: '@file' }, { card_id: 8, title: 'x' }] })
  expect(ran.deny).toBe(undefined)
  expect(sent[0]?.cards).toEqual([{ card_id: 7, description: '<p>new</p>', text_format: 'html' }, { card_id: 8, title: 'x' }])
})

test('@file is refused without a copy, with an old copy and on a new card', async ($, on) => {
  const { files, sent } = world(on)
  expect((await $.tool.call({ tool: update, cards: [{ card_id: 7, description: '@file' }] })).deny).toMatch(/read the card/)
  files.set('/proj/.businessmap/7/card.html', { text: '<p>new</p>', at: NOW })
  files.set('/proj/.businessmap/7/base.html', { text: '<p>old</p>', at: NOW - 2 * 3_600_000 })
  expect((await $.tool.call({ tool: update, cards: [{ card_id: 7, description: '@file' }] })).deny).toMatch(/1 hour/)
  const create = 'mcp__businessmap__create_card_batch'
  expect((await $.tool.call({ tool: create, cards: [{ title: 'n', description: '@file' }] })).deny).toMatch(/already exists/)
  expect(sent.length).toBe(0)
})

test('an update answers the main fields and what changed', async ($, on) => {
  const { files, answers } = world(on)
  files.set('/proj/.businessmap/7/card.html', { text: '<p>a</p><p>c</p>', at: NOW })
  files.set('/proj/.businessmap/7/base.html', { text: '<p>a</p><p>b</p>', at: NOW })
  answers.push([
    { card_id: 7, affected_cards: [{ card_id: 7, title: 'T', color: 'x', size: null, description: '<p>a</p><p>c</p>' }] },
    { card_id: 8, affected_cards: [] },
    { card_id: 9, affected_cards: [{ card_id: 9, description: '@file' }] },
  ])
  const out = await run($, update, { cards: [] })
  expect(out[0]).toEqual({ card_id: 7, title: 'T', description_diff: '-<p>b</p>\n+<p>c</p>' })
  expect(out[1].result).toBe('no change')
  expect(out[2].WARNING).toMatch(/restore/)
  expect(files.get('/proj/.businessmap/7/base.html')?.text).toBe('<p>a</p><p>c</p>')
})

test('reading again keeps an unsent draft', async ($, on) => {
  const { files, answers } = world(on)
  files.set('/proj/.businessmap/7/card.html', { text: 'draft', at: NOW })
  files.set('/proj/.businessmap/7/base.html', { text: 'before', at: NOW })
  answers.push({ cards: [{ card_id: 7, description: HTML }] })
  const { cards } = await run($, read, { card_ids: [7] })
  expect(cards[0].description).toMatch(/7\/previous\.html/)
  expect(files.get('/proj/.businessmap/7/previous.html')?.text).toBe('draft')
})

test('moving a card keeps an unsent draft in place', async ($, on) => {
  const { files, answers } = world(on)
  files.set('/proj/.businessmap/7/card.html', { text: '<p>draft</p>', at: NOW })
  files.set('/proj/.businessmap/7/base.html', { text: '<p>a</p>', at: NOW - 1000 })
  answers.push([{ card_id: 7, affected_cards: [{ card_id: 7, column_id: 5, description: '<p>a</p>' }] }])
  const [card] = await run($, 'mcp__businessmap__move_card_batch', { cards: [{ card_id: 7, column_id_to_move_to: 5 }] })
  expect(card.draft).toMatch(/unsent draft in .*7\/card\.html/)
  expect(files.get('/proj/.businessmap/7/card.html')?.text).toBe('<p>draft</p>')
  expect(files.has('/proj/.businessmap/7/previous.html')).toBe(false)
})

test('a draft is set aside when the description changed in Businessmap', async ($, on) => {
  const { files, answers } = world(on)
  files.set('/proj/.businessmap/7/card.html', { text: '<p>draft</p>', at: NOW })
  files.set('/proj/.businessmap/7/base.html', { text: '<p>a</p>', at: NOW })
  answers.push([{ card_id: 7, affected_cards: [{ card_id: 7, description: '<p>b</p>' }] }])
  const [card] = await run($, 'mcp__businessmap__move_card_batch', { cards: [{ card_id: 7, column_id_to_move_to: 5 }] })
  expect(card.draft).toMatch(/7\/previous\.html/)
  expect(files.get('/proj/.businessmap/7/previous.html')?.text).toBe('<p>draft</p>')
  expect(files.get('/proj/.businessmap/7/card.html')?.text).toBe('<p>b</p>')
})

test('a sent draft is replaced by what Businessmap saved', async ($, on) => {
  const { files, answers } = world(on)
  files.set('/proj/.businessmap/7/card.html', { text: '<p>new</p>', at: NOW })
  files.set('/proj/.businessmap/7/base.html', { text: '<p>old</p>', at: NOW })
  answers.push([{ card_id: 7, affected_cards: [{ card_id: 7, description: '<p id="1">new</p>' }] }])
  const [card] = await run($, update, { cards: [{ card_id: 7, description: '<p>new</p>' }] })
  expect(card.draft).toBe(undefined)
  expect(files.has('/proj/.businessmap/7/previous.html')).toBe(false)
  expect(files.get('/proj/.businessmap/7/card.html')?.text).toBe('<p id="1">new</p>')
})

test('cleans only cards idle for more than 7 days', async ($, on) => {
  const { files, answers } = world(on)
  const put = (name: string, days: number) => files.set(`/proj/.businessmap/${name}`, { text: 'x', at: NOW - days * DAY })
  put('1/card.html', 8), put('1/base.html', 9), put('2/card.html', 6), put('2/base.html', 20)
  put('3/card.html', 9), put('3/mine.md', 90), put('4.html', 8), put('5.base.html', 6), put('notes.md', 90)
  answers.push({ cards: [{ card_id: 7, description: HTML }] })
  await run($, read, { card_ids: [7] })
  const left = [...files.keys()].map(path => path.replace('/proj/.businessmap/', '')).filter(name => !/^(7\/|\.git)/.test(name))
  expect(left.sort()).toEqual(['2/base.html', '2/card.html', '3/mine.md', '5.base.html', 'notes.md'])
})

test('another server with a _batch tool is left alone', async ($, on) => {
  const { files, answers } = world(on)
  answers.push({ items: [1] })
  const ran = await $.tool.run({ tool: 'mcp__other__get_items_batch', tool_use_id: 't' } as any)
  expect(ran.content).toBe(undefined)
  expect(files.size).toBe(0)
})

test('/businessmap shows the connection and the savings', async ($, on) => {
  const { answers } = world(on)
  on('tool.list', () => ({ value: [{ name: read, description: '', mcp: true }] as any }))
  answers.push({ cards: [{ card_id: 7, description: HTML }] })
  await run($, read, { card_ids: [7] })
  const { text } = await $.command.run({ command: 'businessmap', args: '' } as any)
  expect(text).toMatch(/ok \(businessmap\)/)
  expect(text).toMatch(/get_card_details_batch: 1x/)
})

test('only commands on a card folder count as files', async ($, on) => {
  world(on)
  on('tool.list', () => ({ value: [] }))
  on('tool.call', () => ({ result: 'ok', text: 'ok' }) as any)
  const bash = (command: string) => $.tool.call({ tool: 'Bash', tool_use_id: 't', command } as any)
  await bash('cat .businessmap/7/card.txt')
  await bash('type C:\\proj\\.businessmap\\7\\card.txt')
  await bash('ls .businessmap')
  const { text } = await $.command.run({ command: 'businessmap', args: '' } as any)
  expect(text).toMatch(/files: 2x/)
})

test('text helpers', () => {
  expect(plain('<table><tr><td><p>a</p></td><td>b</td></tr></table>')).toBe('a | b\n')
  expect(plain('<a target="_blank" href="http://x">name</a> &#39;q&#x27;')).toBe("name (http://x) 'q'\n")
  expect(diff('<p>a</p>', '<p>a</p>')).toBe('no change')
  expect(diff('<p>1</p><p>2</p><p>3</p>', '<p>1</p><p>3</p><p>4</p>')).toBe('-<p>2</p>\n+<p>4</p>')
})
