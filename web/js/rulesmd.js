/*
 * rulesmd.js — reads and rewrites the rulebook Markdown.
 *
 * The §2 table is the single source of truth for every value. Values that are
 * repeated in the prose are wrapped in hidden tags:
 *     <!--cfg:KEY-->₹1.40/km<!--/cfg-->
 * GitHub hides the comments, so the MD reads normally. When a value changes,
 * the table cell and every tagged mention are rewritten together.
 */
(function (root) {
  'use strict';

  const TAG_RE = /<!--cfg:([a-z0-9_]+)-->([\s\S]*?)<!--\/cfg-->/g;
  const ROW_RE = /^\|\s*`([a-z0-9_]+)`\s*\|([^|]*)\|(.*)\|\s*$/;
  const NUM_RE = /\d+(?:\.\d+)?/;
  const TEXT_KEYS = new Set(['settlement_cutoff']);
  const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

  function sectionBounds(lines) {
    let start = -1, end = lines.length;
    for (let i = 0; i < lines.length; i++) {
      if (start < 0 && /^##\s+2\.\s/.test(lines[i])) start = i;
      else if (start >= 0 && /^##\s+\d+\.\s/.test(lines[i])) { end = i; break; }
    }
    return { start, end };
  }

  function unitOf(key, raw) {
    if (TEXT_KEYS.has(key)) return 'text';
    if (key.endsWith('_paise_per_km')) return 'paise_km';
    if (key.endsWith('_paise_per_min')) return 'paise_min';
    if (key.endsWith('_paise')) return 'paise';
    if (key.endsWith('_minutes')) return 'min';
    if (key.endsWith('_pct') || /%/.test(raw)) return 'pct';
    if (/\bkm\b/.test(raw)) return 'km';
    if (key.endsWith('_hours')) return 'hours';
    if (key.endsWith('_days')) return 'days';
    if (key.endsWith('_m')) return 'm';
    return 'count';
  }

  function decimalsOf(numStr) {
    const i = numStr.indexOf('.');
    return i < 0 ? 0 : numStr.length - i - 1;
  }

  function fmtNum(n, decimalsHint) {
    if (decimalsHint > 0) return n.toFixed(decimalsHint);
    if (Number.isInteger(n)) return String(n);
    return String(Math.round(n * 100) / 100);
  }

  function fmtRupees(paise, decimalsHint) {
    const r = paise / 100;
    if (decimalsHint > 0) return r.toFixed(decimalsHint);
    return Number.isInteger(r) ? String(r) : r.toFixed(2);
  }

  /** Parse the §2 table. */
  function parseConfig(md) {
    const lines = md.split('\n');
    const { start, end } = sectionBounds(lines);
    const rows = [];
    const values = {};
    if (start < 0) return { rows, values, meta: parseMeta(md), error: '§2 section not found' };
    for (let i = start; i < end; i++) {
      const m = lines[i].match(ROW_RE);
      if (!m) continue;
      const key = m[1];
      const raw = m[2].trim();
      const notes = m[3].trim();
      const unit = unitOf(key, raw);
      let value;
      if (unit === 'text') value = raw;
      else {
        const n = raw.match(NUM_RE);
        value = n ? Number(n[0]) : null;
      }
      rows.push({ key, raw, notes, unit, value, line: i, pending: /⏳/.test(notes) });
      values[key] = value;
    }
    return { rows, values, meta: parseMeta(md) };
  }

  function parseMeta(md) {
    const v = md.match(/\*\*Version:\*\*\s*(.+)/);
    const u = md.match(/\*\*Last updated:\*\*\s*(.+)/);
    const t = md.match(/^#\s+(.+)$/m);
    return {
      title: t ? t[1].trim() : '',
      version: v ? v[1].trim() : '',
      lastUpdated: u ? u[1].trim() : '',
    };
  }

  /** Rewrite a §2 Default cell with a new value, keeping its style. */
  function formatCell(raw, key, value) {
    const unit = unitOf(key, raw);
    if (unit === 'text') return String(value);
    const m = raw.match(NUM_RE);
    if (!m) return String(value);
    let out = raw.replace(NUM_RE, fmtNum(Number(value), 0));
    const rm = out.match(/₹(\d+(?:\.\d+)?)/);
    if (rm && unit.startsWith('paise')) {
      out = out.replace(/₹\d+(?:\.\d+)?/, '₹' + fmtRupees(Number(value), decimalsOf(rm[1])));
    }
    return out;
  }

  /** Rewrite the text inside a cfg tag. */
  function formatInner(inner, key, value) {
    if (TEXT_KEYS.has(key)) return String(value);
    const m = inner.match(NUM_RE);
    if (!m) return inner;
    let shown;
    if (/₹/.test(inner) && key.includes('paise')) {
      shown = fmtRupees(Number(value), decimalsOf(m[0]));
    } else if (key.endsWith('_minutes') && /\d\s*-?\s*(h\b|hour)/.test(inner)) {
      shown = fmtNum(Number(value) / 60, 0);
    } else {
      shown = fmtNum(Number(value), 0);
    }
    return inner.replace(NUM_RE, shown);
  }

  function listTags(md) {
    const out = [];
    const lines = md.split('\n');
    lines.forEach((l, i) => {
      let m;
      TAG_RE.lastIndex = 0;
      while ((m = TAG_RE.exec(l))) out.push({ key: m[1], inner: m[2], line: i + 1 });
    });
    return out;
  }

  /** Tags whose text no longer matches the §2 value (someone edited prose by hand). */
  function checkSync(md, values) {
    return listTags(md)
      .filter((t) => t.key in values && values[t.key] !== null)
      .map((t) => ({ ...t, expected: formatInner(t.inner, t.key, values[t.key]) }))
      .filter((t) => t.expected !== t.inner);
  }

  function unknownTags(md, values) {
    return listTags(md).filter((t) => !(t.key in values));
  }

  function fmtDate(d) {
    return `${d.getDate()} ${MONTHS[d.getMonth()]} ${d.getFullYear()}`;
  }

  /**
   * Apply {key: newValue} to the Markdown.
   * Returns { md, tableEdits, proseEdits }.
   */
  function applyChanges(md, changes, opts) {
    opts = opts || {};
    const keys = Object.keys(changes);
    if (!keys.length) return { md, tableEdits: 0, proseEdits: 0 };
    const lines = md.split('\n');
    const { start, end } = sectionBounds(lines);
    let tableEdits = 0;
    for (let i = start; i >= 0 && i < end; i++) {
      const m = lines[i].match(ROW_RE);
      if (!m || !(m[1] in changes)) continue;
      const cell = formatCell(m[2].trim(), m[1], changes[m[1]]);
      lines[i] = `| \`${m[1]}\` | ${cell} | ${m[3].trim()} |`;
      tableEdits++;
    }
    let proseEdits = 0;
    let out = lines.join('\n').replace(TAG_RE, (all, key, inner) => {
      if (!(key in changes)) return all;
      const next = formatInner(inner, key, changes[key]);
      if (next !== inner) proseEdits++;
      return `<!--cfg:${key}-->${next}<!--/cfg-->`;
    });
    if (opts.date !== false) {
      const d = opts.date instanceof Date ? opts.date : new Date();
      out = out.replace(/(\*\*Last updated:\*\*\s*)(.+)/, (a, p) => p + fmtDate(d));
    }
    return { md: out, tableEdits, proseEdits };
  }

  /** Simple line diff for the "review before save" view (same line count). */
  function lineDiff(a, b) {
    const al = a.split('\n'), bl = b.split('\n');
    const out = [];
    const n = Math.max(al.length, bl.length);
    for (let i = 0; i < n; i++) {
      if (al[i] !== bl[i]) out.push({ line: i + 1, before: al[i] || '', after: bl[i] || '' });
    }
    return out;
  }

  function stripTags(s) {
    return s.replace(TAG_RE, '$2');
  }

  const api = {
    parseConfig, parseMeta, applyChanges, formatCell, formatInner, listTags,
    checkSync, unknownTags, unitOf, lineDiff, stripTags, fmtRupees, TEXT_KEYS,
  };
  root.WRules = api;
  if (typeof module !== 'undefined') module.exports = api;
})(typeof window !== 'undefined' ? window : globalThis);
