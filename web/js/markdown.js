/*
 * markdown.js — small Markdown → HTML renderer for the rulebook view.
 * Supports headings, paragraphs, lists (nested), tables, code blocks,
 * blockquotes, hr, bold/italic/inline code, and highlights cfg-tagged values.
 */
(function (root) {
  'use strict';

  function esc(s) {
    return s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
  }

  function inline(s) {
    // protect cfg tags first
    const tags = [];
    s = s.replace(/<!--cfg:([a-z0-9_]+)-->([\s\S]*?)<!--\/cfg-->/g, (m, k, v) => {
      tags.push([k, v]);
      return `\u0000${tags.length - 1}\u0000`;
    });
    s = s.replace(/<!--[\s\S]*?-->/g, '');
    s = esc(s);
    s = s.replace(/`([^`]+)`/g, '<code>$1</code>');
    s = s.replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>');
    s = s.replace(/(^|[^*])\*([^*\s][^*]*)\*/g, '$1<em>$2</em>');
    s = s.replace(/\[([^\]]+)\]\((https?:[^)]+)\)/g, '<a href="$2" target="_blank" rel="noopener">$1</a>');
    s = s.replace(/\u0000(\d+)\u0000/g, (m, i) => {
      const [k, v] = tags[Number(i)];
      return `<span class="cfgval" data-key="${k}" title="${k} — edit in Edit values">${esc(v)}</span>`;
    });
    return s;
  }

  function slug(s) {
    return s.toLowerCase().replace(/<[^>]+>/g, '').replace(/[^a-z0-9§.\s-]/g, '').trim().replace(/\s+/g, '-');
  }

  function render(md) {
    md = md.replace(/^<!--[\s\S]*?-->\s*$/gm, '');
    const lines = md.split('\n');
    const out = [];
    const toc = [];
    let i = 0;
    while (i < lines.length) {
      const l = lines[i];
      if (/^```/.test(l)) {
        const buf = [];
        i++;
        while (i < lines.length && !/^```/.test(lines[i])) buf.push(lines[i++]);
        i++;
        out.push(`<pre><code>${esc(buf.join('\n'))}</code></pre>`);
        continue;
      }
      let m;
      if ((m = l.match(/^(#{1,6})\s+(.*)$/))) {
        const lvl = m[1].length, text = inline(m[2]);
        const id = 'h-' + slug(m[2]);
        if (lvl <= 3) toc.push({ lvl, text: m[2].replace(/<!--[\s\S]*?-->/g, ''), id });
        out.push(`<h${lvl} id="${id}">${text}</h${lvl}>`);
        i++;
        continue;
      }
      if (/^---+\s*$/.test(l)) { out.push('<hr>'); i++; continue; }
      if (/^\|/.test(l)) {
        const rows = [];
        while (i < lines.length && /^\|/.test(lines[i])) rows.push(lines[i++]);
        const cells = (r) => r.replace(/^\||\|\s*$/g, '').split('|').map((c) => c.trim());
        const head = cells(rows[0]);
        const body = rows.slice(/^\|[\s:|-]+\|?\s*$/.test(rows[1] || '') ? 2 : 1);
        out.push('<div class="tablewrap"><table><thead><tr>' + head.map((c) => `<th>${inline(c)}</th>`).join('') + '</tr></thead><tbody>' +
          body.map((r) => '<tr>' + cells(r).map((c) => `<td>${inline(c)}</td>`).join('') + '</tr>').join('') + '</tbody></table></div>');
        continue;
      }
      if (/^>\s?/.test(l)) {
        const buf = [];
        while (i < lines.length && /^>\s?/.test(lines[i])) buf.push(lines[i++].replace(/^>\s?/, ''));
        out.push(`<blockquote>${inline(buf.join(' '))}</blockquote>`);
        continue;
      }
      if (/^\s*([-*]|\d+\.)\s+/.test(l)) {
        const items = [];
        while (i < lines.length && /^\s*([-*]|\d+\.)\s+/.test(lines[i])) {
          const mm = lines[i].match(/^(\s*)([-*]|\d+\.)\s+(.*)$/);
          items.push({ indent: mm[1].length, ordered: /\d/.test(mm[2]), text: mm[3] });
          i++;
        }
        out.push(renderList(items));
        continue;
      }
      if (!l.trim()) { i++; continue; }
      const buf = [];
      while (i < lines.length && lines[i].trim() && !/^(#{1,6}\s|\||```|>|---|\s*([-*]|\d+\.)\s)/.test(lines[i])) buf.push(lines[i++]);
      if (buf.length) out.push(`<p>${inline(buf.join(' '))}</p>`);
      else i++;
    }
    return { html: out.join('\n'), toc };
  }

  function renderList(items) {
    let html = '';
    const stack = [];
    for (const it of items) {
      while (stack.length && it.indent < stack[stack.length - 1].indent) html += `</li></${stack.pop().tag}>`;
      if (!stack.length || it.indent > stack[stack.length - 1].indent) {
        const tag = it.ordered ? 'ol' : 'ul';
        stack.push({ indent: it.indent, tag });
        html += `<${tag}><li>${inline(it.text)}`;
      } else html += `</li><li>${inline(it.text)}`;
    }
    while (stack.length) html += `</li></${stack.pop().tag}>`;
    return html;
  }

  root.WMarkdown = { render, inline, esc };
})(typeof window !== 'undefined' ? window : globalThis);
