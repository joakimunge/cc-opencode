// Reading a reply's Markdown into blocks and styled spans, so the pane can colour them the OpenCode way.
// Pure: no engine calls, so the tests run it directly. Fences and tables are left whole (`raw`) for the
// engine's own Markdown element, which already draws them well.

export type Span = { text: string; bold?: true; italic?: true; code?: true; strike?: true; link?: string }

export type Block = { gap: boolean } & (
  | { kind: 'heading'; level: number; spans: Span[] }
  | { kind: 'para'; spans: Span[] }
  | { kind: 'item'; marker: string; ordered: boolean; depth: number; spans: Span[] }
  | { kind: 'quote'; children: Block[] }
  | { kind: 'rule' }
  | { kind: 'raw'; text: string }
  | ({ kind: 'table' } & Table)
)

export type Align = 'left' | 'center' | 'right'
/** a Markdown table: the header row, the body rows, each cell's spans */
export type Table = { align: Align[]; head: Span[][]; rows: Span[][][]; text: string }

type Style = Omit<Span, 'text'>

const FENCE = /^\s*(```|~~~)/
const HEADING = /^(#{1,6})\s+(.*?)\s*#*\s*$/
const RULE = /^\s*([-*_])(\s*\1){2,}\s*$/
const ITEM = /^(\s*)([-*+]|\d{1,3}[.)])\s+(.*)$/
const QUOTE = /^\s*>\s?(.*)$/
const TABLE_RULE = /^\s*\|?\s*:?-{3,}:?\s*(\|\s*:?-{3,}:?\s*)*\|?\s*$/

/** The blocks of a Markdown text, in order. `gap` is true when a blank line (or a change of kind) came before. */
export function blocks(md: string): Block[] {
  const lines = md.replace(/\r\n?/g, '\n').split('\n')
  const out: Block[] = []
  let gap = false
  let para: string[] = []
  let quote: string[] = []

  const push = (b: Block) => {
    out.push({ ...b, gap: out.length > 0 && b.gap })
    gap = false
  }
  const flush = () => {
    if (para.length) push({ kind: 'para', spans: inline(para.join(' ')), gap })
    // a quote holds Markdown of its own: its paragraphs, lists and blank lines are kept
    if (quote.length) push({ kind: 'quote', children: blocks(quote.join('\n')), gap })
    para = []
    quote = []
  }

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i] ?? ''
    if (!line.trim()) {
      flush()
      gap = true
      continue
    }
    const fence = FENCE.exec(line)
    if (fence) {
      flush()
      const body = [line]
      let j = i + 1
      while (j < lines.length && !(lines[j] ?? '').trim().startsWith(fence[1] ?? '```')) body.push(lines[j++] ?? '')
      if (j < lines.length) body.push(lines[j] ?? '')
      i = j
      push({ kind: 'raw', text: body.join('\n'), gap: true })
      gap = true
      continue
    }
    if (line.includes('|') && TABLE_RULE.test(lines[i + 1] ?? '')) {
      flush()
      const body = [line]
      let j = i + 1
      while (j < lines.length && (lines[j] ?? '').includes('|')) body.push(lines[j++] ?? '')
      i = j - 1
      push({ kind: 'table', ...table(body), gap: true })
      gap = true
      continue
    }
    const heading = HEADING.exec(line)
    if (heading) {
      flush()
      push({ kind: 'heading', level: (heading[1] ?? '#').length, spans: inline(heading[2] ?? ''), gap: true })
      continue
    }
    if (RULE.test(line)) {
      flush()
      push({ kind: 'rule', gap: true })
      continue
    }
    const item = ITEM.exec(line)
    if (item) {
      const wasList = out[out.length - 1]?.kind === 'item' && !para.length && !quote.length
      flush()
      const marker = item[2] ?? '-'
      const ordered = /\d/.test(marker)
      push({
        kind: 'item',
        marker: ordered ? marker.replace(')', '.') : marker,
        ordered,
        depth: Math.min(4, Math.floor((item[1] ?? '').replace(/\t/g, '  ').length / 2)),
        spans: inline(item[3] ?? ''),
        gap: gap || !wasList,
      })
      continue
    }
    const q = QUOTE.exec(line)
    if (q) {
      if (para.length) flush()
      quote.push(q[1] ?? '')
      continue
    }
    // a line indented under a list item continues it
    const last = out[out.length - 1]
    if (last?.kind === 'item' && !gap && !para.length && /^\s+\S/.test(line)) {
      last.spans = merge([...last.spans, { text: ' ' }, ...inline(line.trim())])
      continue
    }
    if (quote.length) flush()
    para.push(line.trim())
  }
  flush()
  return out
}

/** the cells of one table row: split on unescaped pipes, the outer pipes dropped */
function cells(line: string): string[] {
  const out: string[] = []
  let cur = ''
  let code = false
  const s = line.trim().replace(/^\|/, '').replace(/(?<!\\)\|$/, '')
  for (let i = 0; i < s.length; i++) {
    const c = s[i] ?? ''
    if (c === '\\' && s[i + 1] === '|') {
      cur += '|'
      i++
    } else if (c === '`') {
      code = !code
      cur += c
    } else if (c === '|' && !code) {
      out.push(cur.trim())
      cur = ''
    } else cur += c
  }
  out.push(cur.trim())
  return out
}

/** a table's lines (header, rule, body) parsed into cells */
export function table(lines: string[]): Table {
  const head = cells(lines[0] ?? '')
  const align = cells(lines[1] ?? '').map((c): Align =>
    c.startsWith(':') && c.endsWith(':') ? 'center' : c.endsWith(':') ? 'right' : 'left',
  )
  const n = head.length
  // a link's target is written out after its text here, where the cell's width counts it (a reply's span adds it
  // when drawn, which a table's measure would miss)
  const spell = (list: Span[]): Span[] =>
    merge(
      list.flatMap((s): Span[] => {
        if (!s.link || s.link === s.text) return [s]
        const { link, ...style } = s
        return [{ ...s, link: s.text }, { ...style, text: ` (${link})` }]
      }),
    )
  const fit = (row: string[]) => Array.from({ length: n }, (_, k) => spell(inline(row[k] ?? '')))
  return {
    align: Array.from({ length: n }, (_, k) => align[k] ?? 'left'),
    head: fit(head),
    rows: lines.slice(2).map((l) => fit(cells(l))),
    text: lines.join('\n'),
  }
}

/** a span drawn as part of a table's frame, or as a cell's padding */
export type Piece = Span & { frame?: true }
/** one terminal row of a drawn table */
export type Line = Piece[]

const cellWidth = (t: string) => Array.from(t).length
const spanWidth = (list: Span[]) => list.reduce((w, s) => w + cellWidth(s.text), 0)

/** a cell's spans wrapped into rows of at most `width` cells, breaking at spaces, and inside a word too long for a row */
export function wrap(list: Span[], width: number): Span[][] {
  const words: Span[][] = [[]]
  for (const s of list) {
    for (const [k, part] of s.text.split(/ +/).entries()) {
      if (k > 0) words.push([])
      if (part) (words[words.length - 1] as Span[]).push({ ...s, text: part })
    }
  }
  const rows: Span[][] = [[]]
  let used = 0
  for (let word of words.filter((w) => w.length)) {
    let w = spanWidth(word)
    if (used && used + 1 + w > width) {
      rows.push([])
      used = 0
    }
    while (w > width - used) {
      // a word longer than the row: cut it at the row's end
      const row = rows[rows.length - 1] as Span[]
      if (used) row.push({ ...(word[0] as Span), text: ' ' })
      let room = width - used - (used ? 1 : 0)
      const rest: Span[] = []
      for (const s of word) {
        const chars = Array.from(s.text)
        if (room > 0) row.push({ ...s, text: chars.slice(0, room).join('') })
        if (chars.length > room) rest.push({ ...s, text: chars.slice(Math.max(room, 0)).join('') })
        room -= chars.length
      }
      rows.push([])
      used = 0
      word = rest
      w = spanWidth(word)
    }
    if (!w) continue
    const row = rows[rows.length - 1] as Span[]
    if (used) row.push({ ...(word[0] as Span), text: ' ' })
    row.push(...word)
    used += (used ? 1 : 0) + w
  }
  return rows.map(merge)
}

/** column widths that fit `room` cells of content: each column as wide as it wants if all fit, else shrunk toward
 *  its longest word, the space left shared out by what each still wants */
export function widths(t: Table, room: number): number[] {
  const all = [t.head, ...t.rows]
  const n = t.head.length
  const want = Array.from({ length: n }, (_, k) => Math.max(1, ...all.map((r) => spanWidth(r[k] ?? []))))
  if (want.reduce((a, b) => a + b, 0) <= room) return want
  const word = Array.from({ length: n }, (_, k) =>
    Math.min(want[k] ?? 1, Math.max(1, ...all.flatMap((r) => (r[k] ?? []).flatMap((s) => s.text.split(/ +/).map(cellWidth))))),
  )
  // the longest words alone overflow: give each column a share of the room by what it wants
  let base = word
  if (word.reduce((a, b) => a + b, 0) > room) {
    const total = want.reduce((a, b) => a + b, 0)
    base = want.map((w) => Math.max(1, Math.floor((w * room) / total)))
  }
  const left = room - base.reduce((a, b) => a + b, 0)
  const extra = want.map((w, k) => Math.max(0, w - (base[k] ?? 0)))
  const extraTotal = extra.reduce((a, b) => a + b, 0)
  const out = base.map((b, k) => b + (extraTotal ? Math.floor(((extra[k] ?? 0) * left) / extraTotal) : 0))
  // the cells lost to rounding go to the columns that still want them, widest wish first
  let spare = room - out.reduce((a, b) => a + b, 0)
  for (const k of [...out.keys()].sort((a, b) => (extra[b] ?? 0) - (extra[a] ?? 0))) {
    if (spare <= 0) break
    if ((out[k] ?? 0) < (want[k] ?? 0)) {
      out[k] = (out[k] ?? 0) + 1
      spare--
    }
  }
  return out
}

/** a table drawn in box-drawing characters within `width` terminal cells; undefined when even one cell per column
 *  does not fit */
export function tableLines(t: Table, width: number): Line[] | undefined {
  const n = t.head.length
  const room = width - (3 * n + 1)
  if (room < n) return undefined
  const w = widths(t, room)
  const frame = (text: string): Piece => ({ text, frame: true })
  const rule = (l: string, m: string, r: string): Line => [frame(l + w.map((c) => '─'.repeat(c + 2)).join(m) + r)]
  const row = (cellsOf: Span[][], bold: boolean): Line[] => {
    const wrapped = cellsOf.map((c, k) => wrap(bold ? c.map((s) => ({ ...s, bold: true as const })) : c, w[k] ?? 1))
    const height = Math.max(1, ...wrapped.map((c) => c.length))
    return Array.from({ length: height }, (_, y) => {
      const line: Line = [frame('│')]
      wrapped.forEach((c, k) => {
        const spans = c[y] ?? []
        const pad = (w[k] ?? 1) - spanWidth(spans)
        const align = bold ? 'center' : t.align[k]
        const before = align === 'right' ? pad : align === 'center' ? Math.floor(pad / 2) : 0
        line.push({ text: ' '.repeat(before + 1) }, ...spans, { text: ' '.repeat(pad - before + 1) }, frame('│'))
      })
      return line
    })
  }
  const out: Line[] = [rule('┌', '┬', '┐'), ...row(t.head, true), rule('├', '┼', '┤')]
  t.rows.forEach((r, k) => {
    if (k) out.push(rule('├', '┼', '┤'))
    out.push(...row(r, false))
  })
  out.push(rule('└', '┴', '┘'))
  return out
}

const isWord = (c: string | undefined) => !!c && /[\p{L}\p{N}]/u.test(c)

/** The styled spans of one line of Markdown: **bold**, *italic*, `code`, ~~strike~~, [links](url). */
export function inline(text: string, style: Style = {}): Span[] {
  const out: Span[] = []
  let buf = ''
  const emit = (t: string, s: Style) => {
    if (!t) return
    const prev = out[out.length - 1]
    if (prev && sameStyle(prev, s)) prev.text += t
    else out.push({ text: t, ...s })
  }
  const flush = () => {
    emit(buf, style)
    buf = ''
  }

  for (let i = 0; i < text.length; i++) {
    const c = text[i] ?? ''
    if (c === '\\' && i + 1 < text.length && /[\\`*_~[\]()#>!-]/.test(text[i + 1] ?? '')) {
      buf += text[++i]
      continue
    }
    if (c === '`') {
      const run = /^`+/.exec(text.slice(i))?.[0] ?? '`'
      const end = text.indexOf(run, i + run.length)
      if (end > i) {
        flush()
        emit(text.slice(i + run.length, end).replace(/^ (.*) $/, '$1'), { ...style, code: true })
        i = end + run.length - 1
        continue
      }
    }
    if (c === '[') {
      const m = /^\[([^\]]+)\]\(([^)\s]+)\)/.exec(text.slice(i))
      if (m) {
        flush()
        for (const s of inline(m[1] ?? '', { ...style, link: m[2] ?? '' })) out.push(s)
        i += m[0].length - 1
        continue
      }
    }
    const two = text.slice(i, i + 2)
    if (two === '**' || two === '__' || two === '~~') {
      const end = text.indexOf(two, i + 2)
      const inner = text.slice(i + 2, end)
      if (end > i + 2 && !/^\s|\s$/.test(inner) && (two !== '__' || (!isWord(text[i - 1]) && !isWord(text[end + 2])))) {
        flush()
        for (const s of inline(inner, two === '~~' ? { ...style, strike: true } : { ...style, bold: true })) out.push(s)
        i = end + 1
        continue
      }
    }
    if ((c === '*' || c === '_') && text[i + 1] !== c) {
      let end = i + 1
      while ((end = text.indexOf(c, end)) > 0 && (text[end + 1] === c || text[end - 1] === c)) end += 2
      const inner = end > 0 ? text.slice(i + 1, end) : ''
      const opens = !!inner && !/^\s|\s$/.test(inner)
      const bounded = c === '*' || (!isWord(text[i - 1]) && !isWord(text[end + 1]))
      if (opens && bounded) {
        flush()
        for (const s of inline(inner, { ...style, italic: true })) out.push(s)
        i = end
        continue
      }
    }
    buf += c
  }
  flush()
  return out
}

/** neighbouring spans with the same style, joined */
function merge(list: Span[]): Span[] {
  const out: Span[] = []
  for (const s of list) {
    const prev = out[out.length - 1]
    if (prev && sameStyle(prev, s)) prev.text += s.text
    else out.push({ ...s })
  }
  return out
}

function sameStyle(a: Span, b: Style): boolean {
  return a.bold === b.bold && a.italic === b.italic && a.code === b.code && a.strike === b.strike && a.link === b.link
}

/** "Opus 5.5" from "claude-opus-5-5", "opus", "claude-sonnet-5-5[1m]" */
export function modelName(id: string): string {
  const m = /(opus|sonnet|haiku|fable)(?:-(\d+)(?:-(\d+))?)?/i.exec(id)
  if (!m) return id
  const family = (m[1] ?? '').charAt(0).toUpperCase() + (m[1] ?? '').slice(1).toLowerCase()
  const version = m[2] ? (m[3] ? `${m[2]}.${m[3]}` : m[2]) : ''
  return version ? `${family} ${version}` : family
}

/** "27.5s", "1m 12s", "1h 4m" */
export function seconds(ms: number): string {
  const s = ms / 1000
  if (s < 60) return `${s.toFixed(1).replace(/\.0$/, '')}s`
  const m = Math.floor(s / 60)
  if (m < 60) return `${m}m ${Math.round(s % 60)}s`
  return `${Math.floor(m / 60)}h ${m % 60}m`
}
