const LATIN =
  'nbsp iexcl cent pound curren yen brvbar sect uml copy ordf laquo not shy reg macr deg plusmn sup2 sup3 acute micro para middot cedil sup1 ordm raquo frac14 frac12 frac34 iquest ' +
  'Agrave Aacute Acirc Atilde Auml Aring AElig Ccedil Egrave Eacute Ecirc Euml Igrave Iacute Icirc Iuml ETH Ntilde Ograve Oacute Ocirc Otilde Ouml times Oslash Ugrave Uacute Ucirc Uuml Yacute THORN szlig ' +
  'agrave aacute acirc atilde auml aring aelig ccedil egrave eacute ecirc euml igrave iacute icirc iuml eth ntilde ograve oacute ocirc otilde ouml divide oslash ugrave uacute ucirc uuml yacute thorn yuml'

const ENTITIES = new Map<string, string>([
  ['amp', '&'], ['lt', '<'], ['gt', '>'], ['quot', '"'], ['apos', "'"],
  ['ndash', '–'], ['mdash', '—'], ['lsquo', '‘'], ['rsquo', '’'], ['ldquo', '“'], ['rdquo', '”'],
  ['bull', '•'], ['hellip', '…'], ['euro', '€'], ['rarr', '→'], ['larr', '←'], ['trade', '™'],
  ...LATIN.split(' ').map((name, index): [string, string] => [name, String.fromCharCode(160 + index)]),
])

function unescape(text: string): string {
  return text.replace(/&(?:#(\d+)|#[xX]([\da-fA-F]+)|(\w+));/g, (all, dec, hex, name) => {
    if (name) return ENTITIES.get(name) ?? all
    const code = dec ? parseInt(dec, 10) : parseInt(hex, 16)
    return code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : all
  })
}

/** Converts a card description from HTML to readable text. */
export function plain(html: string): string {
  const text = html
    .replace(/\s*\n\s*/g, ' ')
    .replace(/<a\b[^>]*?href="([^"]*)"[^>]*>(.*?)<\/a>/g, '$2 ($1)')
    .replace(/<h\d[^>]*>/g, '\n\n## ')
    .replace(/<li[^>]*>(?:\s*<p[^>]*>)?/g, '\n- ')
    .replace(/(<t[dh]\b[^>]*>)\s*<p[^>]*>/g, '$1')
    .replace(/<\/p>\s*(?=<\/t[dh]>)/g, '')
    .replace(/<\/t[dh]>\s*(?=<t[dh]\b)/g, ' | ')
    .replace(/<(?:br|p|tr|\/p|\/ul|\/ol|\/h\d|\/table)\b[^>]*>/g, '\n')
    .replace(/<[^>]+>/g, '')
  return unescape(text)
    .replace(/[ \t\u00a0]+/g, ' ')
    .replace(/\s*\n\s*/g, '\n')
    .trim() + '\n'
}

function lines(html: string): string[] {
  return html.replace(/(<\/li>|<\/p>|<\/h\d>|<\/tr>|<ul>|<ol>)(?!\n)/g, '$1\n').split('\n')
}

const MAX_DIFF = 4000
const MAX_CELLS = 4_000_000

/** Lists the lines that left (-) and entered (+) between two descriptions. */
export function diff(before: string, after: string): string {
  let a = lines(before)
  let b = lines(after)
  let start = 0
  while (start < a.length && start < b.length && a[start] === b[start]) start++
  let end = 0
  while (end < a.length - start && end < b.length - start && a[a.length - 1 - end] === b[b.length - 1 - end]) end++
  a = a.slice(start, a.length - end)
  b = b.slice(start, b.length - end)
  if (!a.length && !b.length) return 'no change'

  const width = b.length + 1
  const out: string[] = []
  if ((a.length + 1) * width > MAX_CELLS) {
    out.push(...a.map(line => `-${line}`), ...b.map(line => `+${line}`))
  } else {
    const size = new Uint32Array((a.length + 1) * width)
    const at = (i: number, j: number) => size[i * width + j] ?? 0
    for (let i = a.length - 1; i >= 0; i--) {
      for (let j = b.length - 1; j >= 0; j--) {
        size[i * width + j] = a[i] === b[j] ? at(i + 1, j + 1) + 1 : Math.max(at(i + 1, j), at(i, j + 1))
      }
    }
    let i = 0
    let j = 0
    while (i < a.length || j < b.length) {
      if (i < a.length && j < b.length && a[i] === b[j]) {
        i++
        j++
      } else if (i < a.length && (j >= b.length || at(i + 1, j) >= at(i, j + 1))) {
        out.push(`-${a[i++]}`)
      } else {
        out.push(`+${b[j++]}`)
      }
    }
  }
  const text = out.join('\n')
  return text.length <= MAX_DIFF ? text : `${text.slice(0, MAX_DIFF)}\n[diff truncated]`
}
