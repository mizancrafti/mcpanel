// lectores y formularios de las configs de los mods: JSON con comentarios (JSONC/JSON5) y TOML
// ================================================================ JSON con comentarios (JSONC / JSON5)
// Parser tolerante que recuerda la posición de cada valor y los comentarios que lo acompañan,
// para editar solo los valores cambiados y dejar el resto del archivo (comentarios incluidos) intacto.
function parseJsonc(src) {
  let i = 0, lastEnd = -1, pend = [], trail = null;
  const err = m => { throw new Error(m + ' (posición ' + i + ')'); };
  function ws() {
    while (i < src.length) {
      const c = src[i], start = i; let text;
      if (/\s/.test(c)) { i++; continue; }
      if (src.startsWith('//', i) || c === '#') { let e = src.indexOf('\n', i); if (e < 0) e = src.length; text = src.slice(i + (c === '#' ? 1 : 2), e); i = e; }
      else if (src.startsWith('/*', i)) { const e = src.indexOf('*/', i + 2); if (e < 0) err('comentario sin cerrar'); text = src.slice(i + 2, e).split('\n').map(l => l.replace(/^\s*\*?\s?/, '')).join(' '); i = e + 2; }
      else break;
      text = text.trim(); if (!text) continue;
      if (trail && !src.slice(lastEnd, start).includes('\n')) trail.comment.push(text); else pend.push(text);
    }
  }
  function str() {
    const q = src[i], start = i++;
    while (i < src.length && src[i] !== q) { if (src[i] === '\\') i++; i++; }
    if (i >= src.length) err('cadena sin cerrar');
    i++;
    const inner = src.slice(start + 1, i - 1); let val;
    try { val = JSON.parse('"' + inner.replace(/\\'/g, "'").replace(/(^|[^\\])"/g, '$1\\"') + '"'); } catch { val = inner; }
    return {t:'string', start, end:i, val};
  }
  function key() {
    ws(); if (src[i] === '"' || src[i] === "'") return str().val;
    const m = /^[A-Za-z0-9_$.\-]+/.exec(src.slice(i)); if (!m) err('clave inválida'); i += m[0].length; return m[0];
  }
  function value() {
    ws(); const c = src[i], start = i;
    if (c === '{') {
      const n = {t:'object', start, members:[]}; i++;
      for (;;) {
        ws(); if (src[i] === '}') { i++; break; } if (i >= src.length) err('falta }');
        const m = {comment: pend.slice()}; pend = [];
        m.key = key(); ws(); if (src[i] !== ':') err("se esperaba ':'"); i++;
        m.node = value(); n.members.push(m); trail = m; lastEnd = i;
        ws(); if (src[i] === ',') i++;
      }
      pend = []; trail = null; n.end = i; return n;
    }
    if (c === '[') {
      const n = {t:'array', start}; i++;
      for (;;) { trail = null; ws(); if (src[i] === ']') { i++; break; } if (i >= src.length) err('falta ]'); value(); ws(); if (src[i] === ',') i++; }
      pend = []; trail = null; n.end = i; return n;
    }
    if (c === '"' || c === "'") return str();
    let m = /^[+-]?(0[xX][0-9a-fA-F]+|Infinity|NaN|(\d+\.?\d*|\.\d+)([eE][+-]?\d+)?)/.exec(src.slice(i));
    if (m) { i += m[0].length; return {t:'number', start, end:i, val:Number(m[0])}; }
    m = /^(true|false)\b/.exec(src.slice(i)); if (m) { i += m[0].length; return {t:'bool', start, end:i, val:m[0] === 'true'}; }
    m = /^null\b/.exec(src.slice(i)); if (m) { i += 4; return {t:'null', start, end:i}; }
    err('valor inválido');
  }
  ws(); const head = pend.slice(); pend = [];
  const root = value(); ws(); if (i < src.length) err('texto sobrante');
  return {root, head};
}
function jsoncForm(el, src) {
  const {root, head} = parseJsonc(src);
  if (root.t !== 'object') throw new Error('la raíz no es un objeto');
  const changed = new Set(), sub = c => c.length ? `<small>${esc(c.join('\n'))}</small>` : '';
  function build(box, members, depth) {
    members.forEach(m => {
      const n = m.node;
      if (n.t === 'object') {
        const d = document.createElement('details'); d.className = 'jn'; d.open = depth < 1;
        d.innerHTML = `<summary>${esc(m.key)}${sub(m.comment)}</summary>`; build(d, n.members, depth + 1); box.append(d); return;
      }
      const row = document.createElement('div'); row.className = 'prow';
      row.innerHTML = `<label>${esc(m.key)}${sub(m.comment)}</label><div class="f"></div>`; let c;
      const out = t => { n.out = t; changed.add(n); };
      if (n.t === 'bool') { c = document.createElement('input'); c.type = 'checkbox'; c.checked = n.val; c.onchange = () => out(c.checked ? 'true' : 'false'); }
      else if (n.t === 'number') { c = document.createElement('input'); c.type = 'number'; c.step = 'any'; c.value = n.val; c.onchange = () => { if (c.value !== '') out(String(Number(c.value))); }; }
      else if (n.t === 'string') { c = document.createElement('input'); c.type = 'text'; c.value = n.val; c.onchange = () => out(JSON.stringify(c.value)); }
      else { // arrays, null...: texto original del valor
        c = document.createElement('textarea'); c.className = 'mini'; c.value = src.slice(n.start, n.end);
        c.onchange = () => { try { parseJsonc(c.value); c.classList.remove('bad'); out(c.value); } catch { c.classList.add('bad'); } };
      }
      row.lastElementChild.append(c); box.append(row);
    });
  }
  el.innerHTML = head.length ? `<p class="mut">${esc(head.join(' '))}</p>` : '';
  build(el, root.members, 0);
  return {getText() { let t = src; [...changed].sort((a, b) => b.start - a.start).forEach(n => t = t.slice(0, n.start) + n.out + t.slice(n.end)); return t; }};
}

// ================================================================ TOML (configs de NeoForge/Forge)
// Lector por líneas: tablas [x], claves k = v y comentarios #. Edita solo los valores cambiados, en su sitio.
const TKV = /^[ \t]*("(?:[^"\\]|\\.)*"|'[^']*'|[A-Za-z0-9_.\-]+)[ \t]*=[ \t]*/;
function tomlEnd(src, p) {
  const c = src[p];
  if (src.startsWith('"""', p) || src.startsWith("'''", p)) { const e = src.indexOf(src.substr(p, 3), p + 3); return e < 0 ? src.length : e + 3; }
  if (c === '"' || c === "'") { let i = p + 1; while (i < src.length && src[i] !== c && src[i] !== '\n') { if (c === '"' && src[i] === '\\') i++; i++; } return i + 1; }
  if (c === '[' || c === '{') {
    let depth = 0;
    for (let i = p; i < src.length; i++) {
      const ch = src[i];
      if (ch === '"' || ch === "'") { i = tomlEnd(src, i) - 1; continue; }
      if (ch === '#') { while (i < src.length && src[i] !== '\n') i++; continue; }
      if (ch === '[' || ch === '{') depth++; else if (ch === ']' || ch === '}') { if (!--depth) return i + 1; }
    }
    return src.length;
  }
  let i = p; while (i < src.length && src[i] !== '\n' && src[i] !== '#') i++;
  while (i > p && /\s/.test(src[i - 1])) i--; return i;
}
function parseToml(src) {
  const ents = []; let pend = [], pos = 0;
  while (pos <= src.length) {
    let nl = src.indexOf('\n', pos); if (nl < 0) nl = src.length;
    const line = src.slice(pos, nl), t = line.trim();
    if (!t) pend = [];
    else if (t[0] === '#') pend.push(t.replace(/^#+\s?/, ''));
    else if (t[0] === '[') { ents.push({t:'table', name:t.replace(/^\[+\s*/, '').replace(/\s*\]+.*$/, ''), comment:pend}); pend = []; }
    else {
      const m = TKV.exec(line);
      if (m) {
        const vs = pos + m[0].length, ve = tomlEnd(src, vs);
        let le = src.indexOf('\n', ve); if (le < 0) le = src.length;
        const tm = /^\s*#\s?(.*)$/.exec(src.slice(ve, le)), comment = pend.slice();
        if (tm && tm[1].trim()) comment.push(tm[1].trim());
        ents.push({t:'kv', key:m[1].replace(/^["']|["']$/g, ''), start:vs, end:ve, raw:src.slice(vs, ve), comment}); pend = []; nl = le;
      } else pend = [];
    }
    pos = nl + 1;
  }
  return ents;
}
function tomlForm(el, src) {
  const ents = parseToml(src), changed = new Set(), sub = c => c.length ? `<small>${esc(c.join('\n'))}</small>` : '';
  if (!ents.some(e => e.t === 'kv')) throw new Error('no he encontrado ajustes');
  const openAll = ents.filter(e => e.t === 'table').length <= 8;
  let box = el; el.innerHTML = '';
  ents.forEach(e => {
    if (e.t === 'table') { const d = document.createElement('details'); d.className = 'jn'; d.open = openAll; d.innerHTML = `<summary>${esc(e.name)}${sub(e.comment)}</summary>`; el.append(d); box = d; return; }
    const row = document.createElement('div'); row.className = 'prow';
    row.innerHTML = `<label>${esc(e.key)}${sub(e.comment)}</label><div class="f"></div>`; let c, sm;
    const out = t => { e.out = t; changed.add(e); }, raw = e.raw.trim();
    if (/^(true|false)$/.test(raw)) { c = document.createElement('input'); c.type = 'checkbox'; c.checked = raw === 'true'; c.onchange = () => out(c.checked ? 'true' : 'false'); }
    else if (/^[+-]?\d[\d_]*(\.[\d_]+)?([eE][+-]?\d+)?$/.test(raw)) { c = document.createElement('input'); c.type = 'number'; c.step = 'any'; c.value = Number(raw.replace(/_/g, '')); c.onchange = () => { if (c.value !== '') out(String(Number(c.value))); }; }
    else if ((sm = /^"((?:[^"\\]|\\.)*)"$/.exec(raw)) && !raw.startsWith('"""')) {
      let v; try { v = JSON.parse(raw); } catch { v = sm[1]; }
      c = document.createElement('input'); c.type = 'text'; c.value = v; c.onchange = () => out(JSON.stringify(c.value));
    } else if (/^'[^']*'$/.test(raw) && !raw.startsWith("'''")) {
      c = document.createElement('input'); c.type = 'text'; c.value = raw.slice(1, -1); c.onchange = () => out(c.value.includes("'") ? JSON.stringify(c.value) : `'${c.value}'`);
    } else { c = document.createElement('textarea'); c.className = 'mini'; c.value = e.raw; c.onchange = () => out(c.value); }
    row.lastElementChild.append(c); box.append(row);
  });
  return {getText() { let t = src; [...changed].sort((a, b) => b.start - a.start).forEach(e => t = t.slice(0, e.start) + e.out + t.slice(e.end)); return t; }};
}
