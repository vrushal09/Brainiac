/**
 * Small, dependency-free Markdown ↔ HTML conversion for providers that store rich text as HTML (Plane).
 * It covers what issue descriptions and comments use: headings, paragraphs, emphasis, strikethrough,
 * inline code, code blocks, links, images, lists (nested, ordered, task items), quotes and rules.
 * Anything else degrades to its text. Output HTML escapes all text and only emits http(s)/mailto links.
 * The sync merge compares each side in its own representation, so a lossy round trip never ping-pongs.
 */

const ENTITIES: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ', '#39': "'" };

export function escapeHtml(s: string): string {
  return s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}

export function decodeEntities(s: string): string {
  return s.replace(/&(#x[0-9a-fA-F]{1,6}|#[0-9]{1,7}|[a-zA-Z]{2,8}|#39);/g, (m, e: string) => {
    if (e in ENTITIES) return ENTITIES[e]!;
    const code = e.startsWith('#x') ? parseInt(e.slice(2), 16) : e.startsWith('#') ? parseInt(e.slice(1), 10) : NaN;
    return Number.isFinite(code) && code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : m;
  });
}

function safeUrl(url: string): string | null {
  const u = url.trim();
  return /^(https?:\/\/|mailto:)/i.test(u) ? u : null;
}

// ---------------------------------------------------------------- Markdown → HTML

function inlineMd(text: string): string {
  // Code spans first: their content is literal.
  const parts = text.split(/(`[^`\n]+`)/g);
  return parts.map((part) => {
    if (/^`[^`\n]+`$/.test(part)) return `<code>${escapeHtml(part.slice(1, -1))}</code>`;
    let s = escapeHtml(part);
    s = s.replace(/!\[([^\]]*)\]\(([^)\s]+)\)/g, (m, alt: string, url: string) => {
      const u = safeUrl(decodeEntities(url));
      return u ? `<img src="${escapeHtml(u)}" alt="${alt}">` : m;
    });
    s = s.replace(/\[([^\]]+)\]\(([^)\s]+)\)/g, (m, label: string, url: string) => {
      const u = safeUrl(decodeEntities(url));
      return u ? `<a href="${escapeHtml(u)}">${label}</a>` : m;
    });
    s = s.replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>').replace(/__([^_]+)__/g, '<strong>$1</strong>');
    s = s.replace(/(^|[^*])\*([^*\s][^*]*)\*/g, '$1<em>$2</em>').replace(/(^|[^\w_])_([^_\s][^_]*)_(?!\w)/g, '$1<em>$2</em>');
    s = s.replace(/~~([^~]+)~~/g, '<s>$1</s>');
    return s;
  }).join('');
}

interface ListItem { indent: number; ordered: boolean; text: string }

function renderList(items: ListItem[]): string {
  let html = '';
  const stack: { indent: number; tag: 'ul' | 'ol' }[] = [];
  for (const it of items) {
    while (stack.length && it.indent < stack[stack.length - 1]!.indent) html += `</li></${stack.pop()!.tag}>`;
    const top = stack[stack.length - 1];
    if (!top || it.indent > top.indent) {
      const tag = it.ordered ? 'ol' : 'ul';
      stack.push({ indent: it.indent, tag });
      html += `<${tag}>`;
    } else {
      html += '</li>';
    }
    const task = /^\[([ xX])\]\s+(.*)$/.exec(it.text);
    html += task ? `<li>[${task[1] === ' ' ? ' ' : 'x'}] ${inlineMd(task[2]!)}` : `<li>${inlineMd(it.text)}`;
  }
  while (stack.length) html += `</li></${stack.pop()!.tag}>`;
  return html;
}

export function markdownToHtml(md: string): string {
  const lines = md.replace(/\r\n?/g, '\n').split('\n');
  const out: string[] = [];
  let para: string[] = [];
  const flush = () => {
    if (para.length) out.push(`<p>${para.map(inlineMd).join('<br>')}</p>`);
    para = [];
  };
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]!;
    const fence = /^\s*(```|~~~)(.*)$/.exec(line);
    if (fence) {
      flush();
      const body: string[] = [];
      for (i++; i < lines.length && !lines[i]!.trimStart().startsWith(fence[1]!); i++) body.push(lines[i]!);
      const lang = fence[2]!.trim().replace(/[^\w-]/g, '');
      out.push(`<pre><code${lang ? ` class="language-${lang}"` : ''}>${escapeHtml(body.join('\n'))}</code></pre>`);
      continue;
    }
    if (!line.trim()) { flush(); continue; }
    const heading = /^(#{1,6})\s+(.*?)\s*#*\s*$/.exec(line);
    if (heading) { flush(); out.push(`<h${heading[1]!.length}>${inlineMd(heading[2]!)}</h${heading[1]!.length}>`); continue; }
    if (/^\s{0,3}([-*_])(\s*\1){2,}\s*$/.test(line)) { flush(); out.push('<hr>'); continue; }
    if (/^\s*>/.test(line)) {
      flush();
      const quoted: string[] = [];
      for (; i < lines.length && /^\s*>/.test(lines[i]!); i++) quoted.push(lines[i]!.replace(/^\s*>\s?/, ''));
      i--;
      out.push(`<blockquote>${markdownToHtml(quoted.join('\n'))}</blockquote>`);
      continue;
    }
    const listRe = /^(\s*)([-*+]|\d{1,9}[.)])\s+(.*)$/;
    if (listRe.test(line)) {
      flush();
      const items: ListItem[] = [];
      for (; i < lines.length; i++) {
        const m = listRe.exec(lines[i]!);
        if (m) items.push({ indent: m[1]!.replace(/\t/g, '    ').length, ordered: /\d/.test(m[2]!), text: m[3]! });
        else if (lines[i]!.trim() && /^\s{2,}/.test(lines[i]!) && items.length) items[items.length - 1]!.text += ' ' + lines[i]!.trim();
        else break;
      }
      i--;
      out.push(renderList(items));
      continue;
    }
    para.push(line.trim());
  }
  flush();
  return out.join('');
}

// ---------------------------------------------------------------- HTML → Markdown

const BLOCK = new Set(['p', 'div', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'ul', 'ol', 'li', 'blockquote', 'pre', 'hr', 'table', 'tr', 'section', 'article', 'header', 'footer']);

function attr(attrs: string, name: string): string | null {
  const m = new RegExp(`(?:^|\\s)${name}\\s*=\\s*(?:"([^"]*)"|'([^']*)'|([^\\s>]+))`, 'i').exec(attrs);
  return m ? decodeEntities(m[1] ?? m[2] ?? m[3] ?? '') : null;
}

export function htmlToMarkdown(html: string): string {
  const src = html.length > 400_000 ? html.slice(0, 400_000) : html;
  let out = '';
  const lists: { ordered: boolean; n: number }[] = [];
  const links: (string | null)[] = [];
  let quote = 0;
  let pre = false;
  let skip = 0; // inside <script>/<style>
  const ensureBreak = (n: 1 | 2) => {
    if (!out) return;
    const trailing = /\n*$/.exec(out)![0].length;
    if (trailing < n) out += '\n'.repeat(n - trailing);
  };
  const linePrefix = () => (quote ? '> '.repeat(quote) : '');
  const text = (t: string) => {
    if (skip) return;
    let s = decodeEntities(t);
    if (!pre) s = s.replace(/\s+/g, ' ');
    if (!s) return;
    if (!pre && (out === '' || out.endsWith('\n'))) s = s.replace(/^ /, '');
    if (!s) return;
    if ((out === '' || out.endsWith('\n')) && quote) s = linePrefix() + s;
    out += pre ? s.replace(/\n/g, '\n' + linePrefix()) : s;
  };
  const re = /<!--[\s\S]*?-->|<(\/?)([a-zA-Z][\w-]*)([^>]*?)(\/?)>|([^<]+)|</g;
  for (let m: RegExpExecArray | null; (m = re.exec(src));) {
    if (m[0].startsWith('<!--')) continue;
    if (m[5] !== undefined || m[0] === '<') { text(m[5] ?? '<'); continue; }
    const closing = m[1] === '/';
    const tag = m[2]!.toLowerCase();
    const attrs = m[3] ?? '';
    if (tag === 'script' || tag === 'style') { skip += closing ? -1 : 1; skip = Math.max(0, skip); continue; }
    if (skip) continue;
    switch (tag) {
      case 'br': out += '\n' + linePrefix(); break;
      case 'hr': ensureBreak(2); out += '---'; ensureBreak(2); break;
      case 'p': case 'div': case 'section': case 'article': case 'header': case 'footer': case 'table': case 'tr':
        if (lists.length && !closing) break;
        ensureBreak(lists.length ? 1 : 2);
        break;
      case 'h1': case 'h2': case 'h3': case 'h4': case 'h5': case 'h6':
        ensureBreak(2);
        if (!closing) out += linePrefix() + '#'.repeat(Number(tag[1])) + ' ';
        break;
      case 'strong': case 'b': out += '**'; break;
      case 'em': case 'i': out += '*'; break;
      case 's': case 'del': case 'strike': out += '~~'; break;
      case 'code': if (!pre) out += '`'; break;
      case 'pre':
        if (closing) { ensureBreak(1); out += linePrefix() + '```'; ensureBreak(2); } else { ensureBreak(2); out += linePrefix() + '```\n' + linePrefix(); }
        pre = !closing;
        break;
      case 'blockquote':
        ensureBreak(2);
        quote = Math.max(0, quote + (closing ? -1 : 1));
        break;
      case 'ul': case 'ol':
        if (closing) { lists.pop(); if (!lists.length) ensureBreak(2); } else { ensureBreak(lists.length ? 1 : 2); lists.push({ ordered: tag === 'ol', n: 0 }); }
        break;
      case 'li': {
        if (closing) break;
        ensureBreak(1);
        const l = lists[lists.length - 1] ?? { ordered: false, n: 0 };
        l.n++;
        const checked = attr(attrs, 'data-checked');
        out += linePrefix() + '  '.repeat(Math.max(0, lists.length - 1)) + (l.ordered ? `${l.n}. ` : '- ') + (checked === 'true' ? '[x] ' : checked === 'false' ? '[ ] ' : '');
        break;
      }
      case 'a':
        if (closing) {
          const href = links.pop();
          if (href) out += `](${href})`;
        } else {
          const href = safeUrl(attr(attrs, 'href') ?? '');
          links.push(href);
          if (href) out += '[';
        }
        break;
      case 'img': case 'image-component': {
        if (closing) break;
        const s = safeUrl(attr(attrs, 'src') ?? '');
        if (s) out += `![${(attr(attrs, 'alt') ?? '').replace(/[[\]]/g, '')}](${s})`;
        break;
      }
      case 'mention-component': {
        if (closing) break;
        const label = attr(attrs, 'label') ?? attr(attrs, 'entity_name') ?? attr(attrs, 'entity_identifier');
        if (label) out += `@${label}`;
        break;
      }
      case 'td': case 'th': if (!closing) out += ' '; break;
      default:
        if (BLOCK.has(tag)) ensureBreak(1);
    }
  }
  return out.replace(/[ \t]+\n/g, '\n').replace(/\n{3,}/g, '\n\n').replace(/\*\*\*\*/g, '').trim();
}
