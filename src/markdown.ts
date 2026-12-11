// Markdown to HTML for the slide panels. talk_track.md holds the text, scripts/sync-talk-track.mjs copies
// it into App.tsx, and InfoButton renders it here once src/content.ts fills the placeholders.
//
// Supported: paragraphs, "- " bullet lists, pipe tables, fenced code blocks, [links](url), **bold**,
// *italic*, `code`. Code lines ending in "# NEW" or "# CHANGED" get the accent color. Lines starting
// with ">" are presenter notes and don't render.
const UL = '<ul style="margin: 8px 0; padding-left: 18px; list-style-type: none;">'
const LI = 'margin-bottom: 10px; padding-left: 12px; border-left: 2px solid #dadce0;'
const LI_LAST = 'margin-bottom: 0; padding-left: 12px; border-left: 2px solid #dadce0;'
const PRE = '<pre style="background: #202124; border: 1px solid #3c4043; border-radius: 6px; padding: 12px; margin: 10px 0; overflow-x: auto; font-family: var(--font-mono); font-size: 11px; line-height: 1.45; color: #e8eaed;">'

const escapeHtml = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')

type Block =
  | { kind: 'para'; text: string }
  | { kind: 'list'; items: string[] }
  | { kind: 'table'; headers: string[]; rows: string[][] }
  | { kind: 'code'; code: string[] }

// Inline markdown to HTML. Code spans are cut out first so their contents stay literal.
function inline(text: string): string {
  const codes: string[] = []
  let s = text.replace(/`([^`]+)`/g, (_, c: string) => { codes.push(c); return `\u0000${codes.length - 1}\u0000` })
  // A URL may hold balanced parentheses, e.g. cell.com/.../S0092-8674(25)00973-0.
  s = s.replace(/\[([^\]]+)\]\(((?:[^()\s]|\([^()\s]*\))+)\)/g, (_, t: string, u: string) => `<a href="${u}" target="_blank">${t}</a>`)
  s = s.replace(/\*\*([^*]+)\*\*/g, '<b>$1</b>')
  s = s.replace(/(^|[^*\w])\*([^*\s][^*]*?)\*(?!\*)/g, '$1<i>$2</i>')
  s = s.replace(/\u0000(\d+)\u0000/g, (_, i: string) => `<code>${escapeHtml(codes[Number(i)])}</code>`)
  return s
}

function splitTableRow(line: string): string[] {
  return line.trim().replace(/^\|/, '').replace(/\|$/, '').split('|').map(c => c.trim())
}

function isTableSeparator(line: string): boolean {
  const cells = splitTableRow(line)
  return cells.length > 0 && cells.every(c => /^:?-{3,}:?$/.test(c))
}

// Split one panel into blocks: paragraph, list, table, code. Presenter notes are dropped.
function blocks(lines: string[]): Block[] {
  const out: Block[] = []
  let i = 0
  while (i < lines.length) {
    const line = lines[i]
    if (!line.trim()) { i++; continue }
    if (line.startsWith('>')) { while (i < lines.length && lines[i].startsWith('>')) i++; continue }
    if (line.startsWith('```')) {
      const code: string[] = []
      i++
      while (i < lines.length && !lines[i].startsWith('```')) code.push(lines[i++])
      i++
      out.push({ kind: 'code', code })
      continue
    }
    if (line.trim().startsWith('|') && i + 1 < lines.length && lines[i + 1].trim().startsWith('|') && isTableSeparator(lines[i + 1])) {
      const headers = splitTableRow(line)
      i += 2
      const rows: string[][] = []
      while (i < lines.length && lines[i].trim().startsWith('|')) {
        rows.push(splitTableRow(lines[i++]))
      }
      out.push({ kind: 'table', headers, rows })
      continue
    }
    if (line.startsWith('- ')) {
      const items: string[] = []
      while (i < lines.length && lines[i].startsWith('- ')) {
        let item = lines[i].slice(2)
        i++
        while (i < lines.length && /^ {2,}\S/.test(lines[i])) item += ' ' + lines[i++].trim()
        items.push(item)
      }
      out.push({ kind: 'list', items })
      continue
    }
    const para: string[] = []
    while (
      i < lines.length &&
      lines[i].trim() &&
      !lines[i].startsWith('- ') &&
      !lines[i].startsWith('```') &&
      !lines[i].startsWith('>') &&
      !(lines[i].trim().startsWith('|') && i + 1 < lines.length && isTableSeparator(lines[i + 1]))
    ) {
      para.push(lines[i++].trim())
    }
    out.push({ kind: 'para', text: para.join(' ') })
  }
  return out
}

function renderBlock(b: Block): string {
  if (b.kind === 'para') return inline(b.text)
  if (b.kind === 'list') {
    return UL + b.items.map((it, k) => `<li style="${k === b.items.length - 1 ? LI_LAST : LI}">${inline(it)}</li>`).join('') + '</ul>'
  }
  if (b.kind === 'table') {
    const thead = `<thead><tr>${b.headers.map(h => `<th>${inline(h)}</th>`).join('')}</tr></thead>`
    const tbody = `<tbody>${b.rows.map(r => `<tr>${r.map(c => `<td>${inline(c)}</td>`).join('')}</tr>`).join('')}</tbody>`
    return `<table class="info-table">${thead}${tbody}</table>`
  }
  const code = b.code.map(l => {
    const e = escapeHtml(l)
    return /#\s*(NEW|CHANGED)\b/.test(l) ? `<span style="color: var(--accent-term);">${e}</span>` : e
  }).join('\n')
  return `${PRE}<code>${code}</code></pre>`
}

// The panel body is white-space: pre-wrap, so the joins set the spacing: a blank line between
// paragraphs and before a list, a single newline after a list, table or code block, none before a code block.
export function renderMarkdown(md: string): string {
  const bs = blocks(md.split('\n'))
  let html = ''
  bs.forEach((b, k) => {
    if (k > 0) {
      const prev = bs[k - 1]
      if (b.kind === 'code' || b.kind === 'table') html += ''
      else if (prev.kind === 'list' || prev.kind === 'code' || prev.kind === 'table') html += '\n'
      else html += '\n\n'
    }
    html += renderBlock(b)
  })
  return html
}
