// texto de Minecraft: fuente de bitmaps, MOTD con códigos § y formulario de server.properties
// ================================================================ fuente de Minecraft (bitmaps de vanilla) en canvas
// Los glifos y sus anchos salen de los mismos PNG que usa el juego, así que el tamaño y el centrado son exactos.
const mcAsset = p => `/api/mcasset/${p}`;
let FONT = null, fontP = null;
const loadImg = src => new Promise((ok, no) => { const i = new Image(); i.onload = () => ok(i); i.onerror = () => no(new Error('no se pudo cargar ' + src)); i.src = src; });
function mcFontLoad() {
  return fontP ||= (async () => {
    const [def, spc] = await Promise.all([api(mcAsset('font/include/default.json')), api(mcAsset('font/include/space.json'))]);
    const glyphs = new Map(), pages = [], sprites = {};
    (spc.providers || []).forEach(p => p.type === 'space' && Object.entries(p.advances).forEach(([c, a]) => glyphs.set(c, {adv: a, blank: true})));
    for (const p of def.providers.filter(p => p.type === 'bitmap')) {
      const img = await loadImg(mcAsset('textures/font/' + p.file.split('/').pop()));
      const rows = p.chars.map(r => Array.from(r)), cw = img.width / rows[0].length, ch = img.height / rows.length, scale = (p.height || 8) / ch;
      const cx = document.createElement('canvas'); cx.width = img.width; cx.height = img.height;
      const g2 = cx.getContext('2d'); g2.drawImage(img, 0, 0); const px = g2.getImageData(0, 0, img.width, img.height).data;
      const page = {id: pages.length, img}; pages.push(page);
      rows.forEach((row, ry) => row.forEach((c, rx) => {
        if (c === '\u0000' || glyphs.has(c)) return;
        let wd = 0;
        for (let x = cw - 1; x >= 0 && !wd; x--) for (let y = 0; y < ch; y++) if (px[((ry * ch + y) * img.width + rx * cw + x) * 4 + 3] > 0) { wd = x + 1; break; }
        glyphs.set(c, {page: page.id, sx: rx * cw, sy: ry * ch, sw: cw, sh: ch, scale, ascent: p.ascent, adv: Math.floor(0.5 + wd * scale) + 1});
      }));
    }
    for (const [k, u] of [['incompatible', 'textures/gui/sprites/server_list/incompatible.png'], ['ping', 'textures/gui/sprites/server_list/ping_5.png'], ['unknown', 'textures/misc/unknown_server.png']])
      sprites[k] = await loadImg(mcAsset(u)).catch(() => null);
    return FONT = {glyphs, pages, sprites};
  })().catch(e => { fontP = null; throw e; });
}
const gl = ch => FONT.glyphs.get(ch) || FONT.glyphs.get('?');
function mcParse(s, def) {
  const out = [], chars = Array.from(s); let st = {c: def};
  for (let i = 0; i < chars.length; i++) {
    if (chars[i] === '§' && i + 1 < chars.length) {
      const k = chars[++i].toLowerCase();
      if (MC[k]) st = {c: MC[k]}; else if (k === 'r') st = {c: def}; else if ('lonmk'.includes(k)) st = {...st, [k]: true};
      continue;
    }
    out.push({ch: chars[i], ...st});
  }
  return out;
}
const mcWidth = segs => segs.reduce((w, s) => w + gl(s.ch).adv + (s.l ? 1 : 0), 0);
const tints = new Map();
function tinted(page, color) {
  const k = page.id + color; let c = tints.get(k);
  if (!c) {
    c = document.createElement('canvas'); c.width = page.img.width; c.height = page.img.height;
    const x = c.getContext('2d'); x.drawImage(page.img, 0, 0); x.globalCompositeOperation = 'source-in'; x.fillStyle = color; x.fillRect(0, 0, c.width, c.height); tints.set(k, c);
  }
  return c;
}
const shade = h => '#' + [1, 3, 5].map(i => Math.floor(parseInt(h.substr(i, 2), 16) / 4).toString(16).padStart(2, '0')).join('');
function mcDraw(ctx, S, segs, x, y) { // x, y en píxeles reales; S = escala de GUI
  for (const pass of [0, 1]) { // 0 = sombra, 1 = texto
    let cx = x;
    for (const s of segs) {
      const g = gl(s.ch), adv = g.adv + (s.l ? 1 : 0), col = pass ? s.c : shade(s.c), off = pass ? 0 : S;
      if (s.k) { ctx.fillStyle = col; ctx.globalAlpha = .6; ctx.fillRect(cx + off, y + off + S, Math.max(1, g.adv - 1) * S, 6 * S); ctx.globalAlpha = 1; }
      else if (!g.blank) {
        const img = tinted(FONT.pages[g.page], col), dw = g.sw * g.scale * S, dh = g.sh * g.scale * S, gx = cx + off, gy = y + off + (7 - g.ascent) * S;
        const one = ox => {
          if (s.o) { ctx.save(); ctx.translate(ox, gy + 7 * S); ctx.transform(1, 0, -0.2, 1, 0, 0); ctx.drawImage(img, g.sx, g.sy, g.sw, g.sh, 0, -7 * S, dw, dh); ctx.restore(); }
          else ctx.drawImage(img, g.sx, g.sy, g.sw, g.sh, ox, gy, dw, dh);
        };
        one(gx); if (s.l) one(gx + S);
      }
      ctx.fillStyle = col;
      if (s.n) ctx.fillRect(cx + off, y + off + 8 * S, adv * S, S);
      if (s.m) ctx.fillRect(cx + off, y + off + 4 * S, adv * S, S);
      cx += adv * S;
    }
  }
}
function drawEntry(cv, S, o) { // fila de la lista de servidores de Minecraft (305 x 36 px de GUI)
  cv.width = 305 * S; cv.height = 36 * S;
  const c = cv.getContext('2d'); c.imageSmoothingEnabled = false;
  c.fillStyle = '#151515'; c.fillRect(0, 0, cv.width, cv.height);
  const ic = o.icon || FONT.sprites.unknown;
  if (ic) c.drawImage(ic, 0, 0, 32 * S, 32 * S); else { c.fillStyle = '#3a3a3a'; c.fillRect(0, 0, 32 * S, 32 * S); }
  mcDraw(c, S, mcParse(o.name || '', '#FFFFFF'), 35 * S, S);
  c.save(); c.beginPath(); c.rect(35 * S, 10 * S, 271 * S, 26 * S); c.clip();
  o.lines.slice(0, 2).forEach((l, i) => mcDraw(c, S, mcParse(l, '#808080'), 35 * S, (12 + 9 * i) * S)); c.restore();
  const st = mcParse(o.status || '', '#808080'); mcDraw(c, S, st, (305 - 15 - 5 - mcWidth(st)) * S, S);
  const sp = o.offline ? FONT.sprites.incompatible : FONT.sprites.ping;
  if (sp) c.drawImage(sp, (305 - 15) * S, 0, 10 * S, 8 * S);
}
function drawScreen(cv, S, lines) { // texto centrado, como el mensaje de desconexión
  cv.width = 305 * S; cv.height = (lines.length * 9 + 10) * S;
  const c = cv.getContext('2d'); c.imageSmoothingEnabled = false; c.fillStyle = '#151515'; c.fillRect(0, 0, cv.width, cv.height);
  lines.forEach((l, i) => { const sg = mcParse(l, '#FFFFFF'); mcDraw(c, S, sg, ((305 - mcWidth(sg)) / 2) * S, (5 + 9 * i) * S); });
}

// ================================================================ MOTD (códigos §)
const MC = {'0':'#000000','1':'#0000AA','2':'#00AA00','3':'#00AAAA','4':'#AA0000','5':'#AA00AA','6':'#FFAA00','7':'#AAAAAA','8':'#555555','9':'#5555FF',a:'#55FF55',b:'#55FFFF',c:'#FF5555',d:'#FF55FF',e:'#FFFF55',f:'#FFFFFF'};
function mcHtml(s) { // vista aproximada de reserva (si no carga la fuente)
  let st = {c: '#FFFFFF'}, out = '', buf = '';
  const flush = () => { if (buf) { out += `<span style="color:${st.c};${st.l?'font-weight:700;':''}${st.o?'font-style:italic;':''}${st.n||st.m?'text-decoration:'+(st.n?'underline ':'')+(st.m?'line-through':'')+';':''}${st.k?'opacity:.5;':''}">${esc(buf)}</span>`; buf = ''; } };
  for (let i = 0; i < s.length; i++) {
    if (s[i] === '§' && i + 1 < s.length) {
      const c = s[++i].toLowerCase(); flush();
      if (MC[c]) st = {c:MC[c]}; else if (c === 'r') st = {c:'#FFFFFF'}; else if ('lonmk'.includes(c)) st[c] = true;
    } else buf += s[i];
  }
  flush(); return out;
}
// opt: {status: () => texto de la derecha, offline: bool, icon: url, mode: 'screen' (sin alineación ni lista)}
function motdEditor(el, value, opt = {}) {
  const screen = opt.mode === 'screen';
  const pal = Object.entries(MC).map(([k, c]) => `<button data-c="${k}" style="background:${c};color:${['0','1','4','5','8','9'].includes(k)?'#fff':'#000'}" title="§${k}">${k}</button>`).join('')
    + [['l','B'],['o','I'],['n','U'],['m','S'],['k','?'],['r','reset']].map(([k, t]) => `<button class="f" data-c="${k}" title="§${k}">${t}</button>`).join('');
  const al = screen ? '' : `<span class="al"><button data-a="l" title="Izquierda">${ic('al-left')}</button><button data-a="c" title="Centrar">${ic('al-center')}</button><button data-a="r" title="Derecha">${ic('al-right')}</button></span>`;
  el.innerHTML = `<div class="pal">${pal}</div>
    <div class="mrow"><input type="text" class="motd-in" placeholder="línea 1">${al}<span class="mw"></span></div>
    <div class="mrow"><input type="text" class="motd-in" placeholder="línea 2">${al}<span class="mw"></span></div>
    <div class="bar" style="margin-top:6px"><label class="mut">Escala GUI <select class="msc"><option>1</option><option selected>2</option><option>3</option><option>4</option></select></label>
      ${screen ? '' : '<label class="mut">Nombre en la lista (solo vista previa) <input type="text" class="mnm" value="Minecraft Server"></label>'}</div>
    <canvas class="mcv"></canvas><div class="motd-pv" style="display:none"></div><div class="mut mnote" style="font-size:11px;margin-top:4px">Pulsa un color/formato para insertar su código § donde esté el cursor.</div>`;
  const ins = el.querySelectorAll('input.motd-in'), ws = el.querySelectorAll('.mw'), cv = el.querySelector('canvas'), pv = el.querySelector('.motd-pv'),
        sc = el.querySelector('.msc'), nm = el.querySelector('.mnm'), note = el.querySelector('.mnote');
  let last = ins[0], iconImg = null;
  const get = () => ins[1].value ? ins[0].value + '\n' + ins[1].value : ins[0].value;
  async function redraw() {
    try { await mcFontLoad(); }
    catch (e) { cv.style.display = 'none'; pv.style.display = ''; pv.innerHTML = mcHtml(get()); note.textContent = 'No he podido cargar la fuente de Minecraft (' + e.message + '); vista aproximada.'; return; }
    cv.style.display = ''; pv.style.display = 'none';
    const S = +sc.value, lines = [ins[0].value, ins[1].value];
    if (screen) drawScreen(cv, S, lines.filter((l, i) => l || i === 0));
    else {
      drawEntry(cv, S, {name: nm.value, lines, status: opt.status ? opt.status() : '§70§8/§720', offline: opt.offline, icon: iconImg});
      lines.forEach((l, i) => { const w = mcWidth(mcParse(l, '#808080')); ws[i].textContent = w + '/271 px'; ws[i].style.color = w > 271 ? 'var(--bad)' : ''; });
    }
  }
  const set = v => { const l = (v || '').split('\n'); ins[0].value = l[0] || ''; ins[1].value = l[1] || ''; redraw(); };
  ins.forEach(i => { i.onfocus = () => last = i; i.oninput = redraw; });
  sc.onchange = redraw; if (nm) nm.oninput = redraw;
  el.querySelectorAll('.pal button').forEach(b => b.onclick = () => {
    const p = last.selectionStart ?? last.value.length;
    last.value = last.value.slice(0, p) + '§' + b.dataset.c + last.value.slice(p); last.focus(); last.setSelectionRange(p + 2, p + 2); redraw();
  });
  el.querySelectorAll('.mrow').forEach((row, i) => row.querySelectorAll('.al button').forEach(b => b.onclick = async () => {
    await mcFontLoad(); // el centrado usa el ancho real de cada carácter (los espacios miden 4 px)
    let l = ins[i].value.replace(/^ +/, '');
    if (b.dataset.a !== 'l') { const w = mcWidth(mcParse(l, '#808080')), pad = b.dataset.a === 'c' ? (271 - w) / 2 : 271 - w; l = ' '.repeat(Math.max(0, Math.round(pad / 4))) + l; }
    ins[i].value = l; redraw();
  }));
  if (opt.icon) loadImg(opt.icon).then(i => { iconImg = i; redraw(); }).catch(() => {});
  set(value); return {get, set, redraw};
}
const decProps = r => r.replace(/\\u([0-9a-fA-F]{4})/g, (_, h) => String.fromCharCode(parseInt(h, 16))).replace(/\\n/g, '\n');
const encProps = s => [...s].map(c => c === '\n' ? '\\n' : (c.charCodeAt(0) > 126 || c.charCodeAt(0) < 32) ? '\\u' + c.charCodeAt(0).toString(16).toUpperCase().padStart(4, '0') : c).join('');

// ================================================================ formulario .properties (procedural)
const PM = {
  difficulty: {e:['peaceful','easy','normal','hard'], d:'Dificultad'},
  gamemode: {e:['survival','creative','adventure','spectator'], d:'Modo de juego por defecto'},
  'region-file-compression': {e:['deflate','lz4','none']},
  'op-permission-level': {e:['1','2','3','4']}, 'function-permission-level': {e:['1','2','3','4']},
  'max-players': {d:'Máximo de jugadores'}, 'view-distance': {d:'Distancia de renderizado (chunks). Menos = menos RAM/CPU'},
  'simulation-distance': {d:'Distancia de simulación (chunks)'}, 'server-port': {d:'Puerto del servidor (debe coincidir con el túnel)'},
  'online-mode': {d:'Verificar cuentas premium'}, 'white-list': {d:'Activar whitelist'}, 'enforce-whitelist': {d:'Expulsar a los que no están en la whitelist'},
  pvp: {d:'Permitir PvP'}, 'level-name': {d:'Nombre de la carpeta del mundo'}, 'level-seed': {d:'Semilla'},
  'enable-rcon': {d:'Necesario para la consola del panel'}, 'rcon.port': {d:'Puerto RCON (solo local; uno distinto por servidor)'},
  'rcon.password': {d:'Contraseña RCON (la lee el panel de aquí)'}, 'spawn-protection': {d:'Radio de protección del spawn'},
  'allow-flight': {d:'Permitir volar (necesario con algunos mods)'}, 'enable-command-block': {d:'Activar bloques de comandos'},
};
function propsForm(el, text, opt = {}) {
  const lines = text.split('\n'), ents = [], fields = {};
  let hint = [];
  lines.forEach((l, i) => {
    if (/^\s*[#!]/.test(l)) { hint.push(l.replace(/^\s*[#!]\s?/, '')); return; }
    const m = l.match(/^\s*([^=:\s]+)\s*[=:]\s*(.*)$/);
    if (m) ents.push({i, key:m[1], raw:m[2], hint:hint.join('\n')});
    hint = [];
  });
  el.innerHTML = `<input type="text" class="flt" placeholder="filtrar ajustes..." style="margin-bottom:8px;width:260px"><div></div>`;
  const list = el.lastElementChild; list.className = 'pf';
  const stripe = () => [...list.querySelectorAll('.prow')].filter(r => r.style.display !== 'none').forEach((r, i) => r.classList.toggle('alt', i % 2 === 1));
  el.querySelector('.flt').oninput = e => { list.querySelectorAll('.prow').forEach(r => r.style.display = r.dataset.k.includes(e.target.value.toLowerCase()) ? '' : 'none'); stripe(); };
  ents.forEach(e => {
    const row = document.createElement('div'); row.className = 'prow'; row.dataset.k = e.key.toLowerCase();
    const m = PM[e.key] || {}, h = m.d || (opt.hints !== false ? e.hint : '');
    row.innerHTML = `<label>${esc(e.key)}<small>${esc(h)}</small></label><div class="f"></div>`;
    const f = row.querySelector('.f'); let get, set;
    if (e.key === 'motd' && opt.motd) {
      const box = document.createElement('div'); f.append(box);
      const me = motdEditor(box, decProps(e.raw), {status: () => '§70§8/§7' + (fields['max-players'] ? fields['max-players'].get() : '20'), icon: `/api/servers/${encodeURIComponent(cur)}/fs/download?path=server-icon.png`}); get = () => encProps(me.get()); set = v => me.set(decProps(v));
    } else if (e.raw === 'true' || e.raw === 'false') {
      const c = document.createElement('input'); c.type = 'checkbox'; c.checked = e.raw === 'true'; f.append(c);
      get = () => c.checked ? 'true' : 'false'; set = v => c.checked = v === 'true';
    } else if (m.e) {
      const s = document.createElement('select'); (m.e.includes(e.raw) ? m.e : [e.raw, ...m.e]).forEach(o => s.add(new Option(o, o)));
      s.value = e.raw; f.append(s); get = () => s.value; set = v => s.value = v;
    } else {
      const i = document.createElement('input'); i.type = /^-?\d+$/.test(e.raw) ? 'number' : 'text'; i.value = e.raw; f.append(i);
      get = () => i.value; set = v => i.value = v;
    }
    fields[e.key] = {get, set}; list.append(row);
  });
  stripe();
  return {
    get: k => fields[k]?.get(), set: (k, v) => fields[k]?.set(v),
    getText() { const out = lines.slice(); ents.forEach(e => { const v = fields[e.key].get(); if (v !== e.raw) out[e.i] = `${e.key}=${v}`; }); return out.join('\n'); },
  };
}
