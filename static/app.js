const $ = s => document.querySelector(s);
// Toda la fila de una lista/tabla es clicable: un clic fuera de los enlaces/botones dispara el primer enlace con acción de esa fila.
document.addEventListener('click', e => {
  if (e.target.closest('a, button, input, select, textarea, summary, label')) return;
  const row = e.target.closest('table tr, .split > .l > div, .split > .l details > div > div');
  const a = row && row.querySelector('a[onclick]');
  if (a) a.click();
});
window.addEventListener('unhandledrejection', e => alert('Error: ' + ((e.reason && e.reason.message) || e.reason)));
const esc = s => String(s).replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const J = {'Content-Type': 'application/json'};
let logTimer = null, cur = null, tab = 'console', es = null, es2 = null, path = '', ed = null, cfgPath = null;
const JSONX = ['json', 'json5', 'jsonc'];
const SLUG = {console:'consola', logs:'logs', crashes:'crashes', files:'archivos', props:'propiedades', mods:'mods', players:'jugadores', backups:'backups', discord:'discord', fake:'cerrado'};
const TAB_OF = Object.fromEntries(Object.entries(SLUG).map(([k, v]) => [v, k]));
const ic = (n, cls = '') => `<svg class="ic ${cls}"><use href="#i-${n}"/></svg>`;
const TABS = {console:'Consola', logs:'Logs', crashes:'Crash reports', files:'Archivos', props:'Propiedades', mods:'Mods / Config', players:'Jugadores', backups:'Backups', discord:'Status Discord', fake:'Servidor cerrado'};

async function api(url, opts) {
  const r = await fetch(url, opts);
  const data = (r.headers.get('content-type') || '').includes('json') ? await r.json() : await r.text();
  if (!r.ok) throw new Error((data && data.error) || data || r.status);
  return data;
}
const gb = b => (b / 1073741824).toFixed(1) + ' GB';
const mb = b => Math.round(b / 1048576) + ' MB';
const dur = s => s >= 86400 ? Math.floor(s/86400)+'d '+Math.floor(s%86400/3600)+'h' : s >= 3600 ? Math.floor(s/3600)+'h '+Math.floor(s%3600/60)+'m' : Math.floor(s/60)+'m';
const size = b => b > 1048576 ? (b/1048576).toFixed(1)+' MB' : b > 1024 ? Math.round(b/1024)+' KB' : b+' B';
const put = (p, content) => api(`/api/servers/${cur}/fs/file`, {method:'PUT', headers:J, body:JSON.stringify({path:p, content})});
const getf = p => api(`/api/servers/${cur}/fs/file?path=${encodeURIComponent(p)}`);

const tpsTxt = x => Number(x).toFixed(1);
const tpsColor = x => x >= 18 ? '#3fb950' : x >= 15 ? '#d29922' : '#f85149';
// ================================================================ cabecera + lista
async function refresh() {
  try {
    const s = await api('/api/system');
    $('#s-cpu').textContent = s.cpu + '%';
    $('#s-ram').textContent = gb(s.ram_used) + ' / ' + gb(s.ram_total) + ' (libre ' + gb(s.ram_avail) + ')';
    $('#s-swap').textContent = gb(s.swap_used) + ' / ' + gb(s.swap_total);
    $('#s-disk').textContent = gb(s.disk_used) + ' / ' + gb(s.disk_total);
    $('#s-temp').textContent = s.temp ? Math.round(s.temp) + '°C' : 'n/d';
    $('#s-load').textContent = s.load.map(x => x.toFixed(2)).join(' ');
    $('#s-up').textContent = dur(s.uptime);
    const list = await api('/api/servers');
    const me = list.find(v => v.name === cur);
    if ($('#tps-live')) $('#tps-live').innerHTML = me && me.tps != null ? `TPS <b style="color:${tpsColor(me.tps)}">${tpsTxt(me.tps)}</b>${me.mspt != null ? ' · ' + me.mspt + ' ms/tick' : ''}` : '';
    $('#servers').innerHTML = list.map(v => `
      <div class="srv ${v.name === cur ? 'sel' : ''}" data-n="${esc(v.name)}" onclick="pick(this.dataset.n)">
        <span class="dot ${v.state}"></span><b>${esc(v.name)}</b>
        <small>${v.state}${v.fake ? ' · cartel «cerrado» activo' : ''}${v.tps != null ? ' · TPS ' + tpsTxt(v.tps) : ''}${v.stats ? ' · ' + mb(v.stats.rss) + ' · CPU ' + v.stats.cpu + '% · ' + dur(v.stats.uptime) : ''}</small>
      </div>`).join('');
  } catch (e) { console.error(e); }
}
setInterval(refresh, 3000);

// ---------- rutas: /<servidor>/<pestaña>/  (y /<servidor>/archivos/<ruta>/)
const urlFor = () => '/' + encodeURIComponent(cur) + '/' + SLUG[tab] + '/' + (tab === 'files' && path ? path.split('/').map(encodeURIComponent).join('/') + '/' : '');
function syncUrl(replace) {
  if (!cur) return;
  const u = urlFor();
  if (location.pathname !== u) history[replace ? 'replaceState' : 'pushState'](null, '', u);
  document.title = cur + ' · MC Panel';
}
async function route() { // lee la URL y muestra el servidor y la pestaña que toquen
  const seg = location.pathname.split('/').filter(Boolean).map(decodeURIComponent);
  if (es) { es.close(); es = null; }
  if (es2) { es2.close(); es2 = null; }
  if (logTimer) { clearInterval(logTimer); logTimer = null; }
  if (!seg.length) { cur = null; document.title = 'MC Panel'; $('#main').innerHTML = '<p class="mut">Elige un servidor.</p>'; return refresh(); }
  const list = await api('/api/servers').catch(() => []);
  if (!list.some(s => s.name === seg[0])) {
    cur = null; document.title = 'MC Panel';
    $('#main').innerHTML = `<p class="err">No existe el servidor «${esc(seg[0])}».</p><p><a href="/">Volver al inicio</a></p>`; return refresh();
  }
  cur = seg[0]; tab = TAB_OF[seg[1]] || 'console'; path = tab === 'files' ? seg.slice(2).join('/') : '';
  syncUrl(true); render(); refresh();
}
window.addEventListener('popstate', route);
function pick(n) { cur = n; tab = 'console'; path = ''; syncUrl(); render(); refresh(); }
function setTab(t) { tab = t; if (t !== 'files') path = ''; syncUrl(); render(); }

function render() {
  if (es) { es.close(); es = null; }
  if (es2) { es2.close(); es2 = null; }
  if (logTimer) { clearInterval(logTimer); logTimer = null; }
  ed = null;
  $('#main').innerHTML = `
    <div class="bar"><b style="font-size:16px">${esc(cur)}</b>
      <button class="ctl b-start" onclick="ctl('start')">${ic('play')}Encender</button><button class="ctl b-restart" onclick="ctl('restart')">${ic('restart')}Reiniciar</button><button class="ctl b-stop" onclick="ctl('stop')">${ic('stop')}Apagar</button><button class="ctl b-kill" onclick="killIt()" title="Mata el proceso a la fuerza (SIGKILL), sin guardar el mundo">${ic('skull')}Matar</button>
      <span class="mut" id="info"></span><span class="mut" id="tps-live"></span></div>
    <div class="bar tabs">${Object.entries(TABS).map(([k, v]) => `<button class="${k===tab?'on':''}" onclick="setTab('${k}')">${v}</button>`).join('')}</div>
    <div id="tab"></div>`;
  api(`/api/servers/${cur}/info`).then(i => $('#info').textContent = `puerto ${i.port || '?'} · ${i.players || 'sin RCON / apagado'}`).catch(e => $('#info').textContent = e.message);
  ({console:tabConsole, logs:tabLogs, crashes:tabCrashes, files:tabFiles, props:tabProps, mods:tabMods, players:tabPlayers, backups:tabBackups, discord:tabDiscord, fake:tabFake})[tab]()
    .catch?.(e => $('#tab').innerHTML = `<p class="err">${esc(e.message)}</p>`);
}
async function killIt() {
  if (!confirm(`¿MATAR a la fuerza el servidor «${cur}»?\n\nEs el último recurso: no guarda el mundo y puede perder los últimos cambios (e incluso corromper chunks). Usa «Apagar» siempre que puedas.`)) return;
  const r = await api(`/api/servers/${cur}/kill`, {method:'POST'});
  alert(r.message); setTimeout(refresh, 800);
}
async function ctl(a) {
  if (a !== 'start' && !confirm(`¿${a} ${cur}?`)) return;
  await api(`/api/servers/${cur}/${a}`, {method:'POST'}); setTimeout(refresh, 800);
}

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

// ================================================================ pestañas
// ruido que deja el propio panel cada vez que abre una conexión RCON (TPS, jugadores, comandos): se oculta con la casilla, sin perder las líneas
const RCON_NOISE = /Thread RCON Client|Rcon connection from|RCON Client .*(started|shutting down)/i;
function tabConsole() {
  $('#tab').innerHTML = `<pre id="log"></pre>
    <div class="bar" style="margin-top:8px"><div class="acw"><div id="ac" class="ac" hidden></div><input type="text" id="cmd" placeholder="comando (sin /), ej: say hola · Tab autocompleta" style="width:100%" autocomplete="off" spellcheck="false" onkeydown="cmdKey(event)" oninput="acUpdate()" onfocus="acUpdate()" onclick="acUpdate()" onblur="setTimeout(acClose, 120)"></div>
    <button onclick="sendCmd()">Enviar</button><label class="mut"><input type="checkbox" id="auto" checked> auto-scroll</label>
    <label class="mut" title="Oculta las líneas «Thread RCON Client ... started / shutting down» que deja cada conexión RCON del panel"><input type="checkbox" id="rcon" ${localStorage.getItem('mcp-show-rcon') === '1' ? '' : 'checked'} onchange="localStorage.setItem('mcp-show-rcon', this.checked ? '0' : '1'); $('#log').classList.toggle('hide-rc', this.checked)"> ocultar RCON</label></div>`;
  acItems = []; acSel = -1; acPlayersAt = 0; acPlayers = [];
  $('#log').addEventListener('mouseup', () => { if (!String(getSelection()).length) focusCmd(); });
  setTimeout(focusCmd, 0);
  histLoad();
  const log = $('#log');
  log.classList.toggle('hide-rc', localStorage.getItem('mcp-show-rcon') !== '1');
  const show = e => {
    JSON.parse(e.data).forEach(l => log.insertAdjacentHTML('beforeend', RCON_NOISE.test(l) ? `<span class="rc">${esc(l)}\n</span>` : esc(l) + '\n'));
    while (log.childNodes.length > 2000) log.removeChild(log.firstChild);
    if ($('#auto').checked) log.scrollTop = log.scrollHeight;
  };
  es = new EventSource(`/api/servers/${cur}/logs/stream`);
  es.onmessage = show;
  // avisos del panel y de la cuenta atrás (tellraw): Minecraft no los pone en latest.log, van a panel.log
  es2 = new EventSource(`/api/servers/${cur}/logs/stream?file=panel.log&history=0`);
  es2.onmessage = show;
  return Promise.resolve();
}
// ---------- historial de comandos (flechas ↑ ↓ como en una terminal; se guarda en el navegador, por servidor)
let hist = [], hpos = 0, hdraft = '';
const histKey = () => 'mcpanel.history.' + cur;
// Comandos de «una sola vez» (mensajes, textos JSON/NBT, crear o configurar un team o una bossbar...): no tiene sentido recordarlos
// ni sugerirlos, así que no entran en el historial (y los que ya estaban guardados se limpian al abrir la consola).
function histSkip(cmd) {
  const t = cmd.replace(/^\//, '').trim(), toks = t.split(/\s+/), f = toks[0].toLowerCase(), a = (toks[1] || '').toLowerCase(), b = (toks[2] || '').toLowerCase();
  if (['say', 'me', 'msg', 'tell', 'w', 'teammsg', 'tm', 'tellraw', 'title', 'kick', 'ban', 'ban-ip'].includes(f)) return true;   // mensajes y motivos
  if (f === 'team' && ['add', 'modify', 'remove', 'empty'].includes(a)) return true;
  if (f === 'bossbar' && ['add', 'set', 'remove'].includes(a)) return true;
  if (f === 'scoreboard' && a === 'objectives' && ['add', 'modify', 'remove', 'setdisplay'].includes(b)) return true;
  if (f === 'execute' && /\brun\s+(say|tellraw|title|me|msg|tell|w)\b/.test(t)) return true;
  return /[{"]/.test(t) || t.length > 100;   // JSON, NBT o texto entre comillas: se escribe una vez
}
function histLoad() {
  try { hist = JSON.parse(localStorage.getItem(histKey()) || '[]').filter(x => typeof x === 'string'); } catch { hist = []; }
  const n = hist.length; hist = hist.filter(x => !histSkip(x));
  if (hist.length !== n) try { localStorage.setItem(histKey(), JSON.stringify(hist)); } catch {}
  hpos = hist.length; hdraft = '';
}
function histAdd(cmd) {
  if (histSkip(cmd)) { hpos = hist.length; hdraft = ''; return; }
  if (hist[hist.length - 1] !== cmd) hist.push(cmd);
  hist = hist.slice(-100);
  try { localStorage.setItem(histKey(), JSON.stringify(hist)); } catch {}
  hpos = hist.length; hdraft = '';
}
// ---------- autocompletado de comandos (árbol de comandos de Minecraft + jugadores conectados + historial)
const T_ = {}; T_['@T'] = T_;                       // texto libre: se queda en el mismo nodo
const P_ = nx => ({'@P': nx || {}});                // jugador / selector (@a, @p, @r, @s, @e)
const L_ = (arr, nx) => Object.fromEntries(arr.map(k => [k, nx || {}]));
const GAMERULES = ['announceAdvancements','blockExplosionDropDecay','commandBlockOutput','disableElytraMovementCheck','disableRaids','doDaylightCycle','doEntityDrops','doFireTick','doImmediateRespawn','doInsomnia','doLimitedCrafting','doMobLoot','doMobSpawning','doPatrolSpawning','doTileDrops','doTraderSpawning','doWardenSpawning','doWeatherCycle','drowningDamage','enderPearlsVanishOnDeath','fallDamage','fireDamage','forgiveDeadPlayers','freezeDamage','globalSoundEvents','keepInventory','lavaSourceConversion','logAdminCommands','maxCommandChainLength','maxEntityCramming','minecartMaxSpeed','mobExplosionDropDecay','mobGriefing','naturalRegeneration','playersSleepingPercentage','randomTickSpeed','reducedDebugInfo','sendCommandFeedback','showDeathMessages','snowAccumulationHeight','spawnRadius','spectatorsGenerateChunks','tntExplodes','tntExplosionDropDecay','universalAnger','waterSourceConversion'];
const GMODES = ['survival', 'creative', 'adventure', 'spectator'];
const TEAM_ = nx => ({'@TEAM': nx || {}});            // nombre de un team existente
const TEAM_COLORS = ['black', 'dark_blue', 'dark_green', 'dark_aqua', 'dark_red', 'dark_purple', 'gold', 'gray', 'dark_gray', 'blue', 'green', 'aqua', 'red', 'light_purple', 'yellow', 'white', 'reset'];
const TEAM_VIS = ['always', 'never', 'hideForOtherTeams', 'hideForOwnTeam'];
const TREE = {
  team: {add: {}, remove: TEAM_(), empty: TEAM_(), list: TEAM_(), join: TEAM_(P_()), leave: P_(),
    modify: TEAM_({displayName: T_, color: L_(TEAM_COLORS), prefix: T_, suffix: T_, friendlyFire: L_(['true', 'false']), seeFriendlyInvisibles: L_(['true', 'false']),
      nametagVisibility: L_(TEAM_VIS), deathMessageVisibility: L_(TEAM_VIS), collisionRule: L_(['always', 'never', 'pushOtherTeams', 'pushOwnTeam'])})},
  say: T_, me: T_, tellraw: P_(), msg: P_(T_), tell: P_(T_), w: P_(T_), teammsg: T_, tm: T_,
  title: P_(L_(['title', 'subtitle', 'actionbar', 'clear', 'reset', 'times'])),
  gamemode: L_(GMODES, P_()), defaultgamemode: L_(GMODES),
  difficulty: L_(['peaceful', 'easy', 'normal', 'hard']),
  time: {set: L_(['day', 'night', 'noon', 'midnight']), add: {}, query: L_(['daytime', 'gametime', 'day'])},
  weather: L_(['clear', 'rain', 'thunder']),
  gamerule: L_(GAMERULES, L_(['true', 'false'])),
  tp: P_(P_()), teleport: P_(P_()), give: P_(), clear: P_(), kill: P_(), kick: P_(T_), ban: P_(T_), pardon: P_(), op: P_(), deop: P_(),
  'ban-ip': {}, 'pardon-ip': {}, banlist: L_(['ips', 'players']),
  whitelist: {add: P_(), remove: P_(), list: {}, on: {}, off: {}, reload: {}},
  effect: {give: P_(), clear: P_()},
  experience: {add: P_(), set: P_(), query: P_()}, xp: {add: P_(), set: P_(), query: P_()},
  enchant: P_(), spawnpoint: P_(), setworldspawn: {}, attribute: P_(), recipe: {give: P_(), take: P_()},
  advancement: {grant: P_(L_(['everything', 'only', 'from', 'through', 'until'])), revoke: P_(L_(['everything', 'only', 'from', 'through', 'until']))},
  'save-all': L_(['flush']), 'save-on': {}, 'save-off': {}, stop: {}, list: L_(['uuids']), seed: {}, reload: {}, help: {}, publish: {},
  worldborder: {add: {}, set: {}, get: {}, center: {}, damage: L_(['amount', 'buffer']), warning: L_(['distance', 'time'])},
  scoreboard: {objectives: L_(['list', 'add', 'remove', 'setdisplay', 'modify']), players: L_(['list', 'set', 'add', 'remove', 'reset', 'enable', 'operation', 'get'])},
  locate: L_(['structure', 'biome', 'poi']), datapack: L_(['enable', 'disable', 'list']),
  tick: L_(['query', 'rate', 'freeze', 'unfreeze', 'step', 'sprint']), bossbar: L_(['add', 'get', 'list', 'remove', 'set']),
  data: L_(['get', 'merge', 'modify', 'remove']), forceload: L_(['add', 'remove', 'query']),
  execute: L_(['as', 'at', 'if', 'unless', 'run', 'store', 'positioned', 'in', 'align', 'anchored', 'facing', 'rotated']),
  fill: {}, setblock: {}, summon: {}, function: {}, particle: {}, playsound: {}, spreadplayers: {}, clone: {}, item: L_(['replace', 'modify']),
  tps: {}, forge: L_(['tps', 'entity', 'generate', 'dimensions', 'mods', 'track']), neoforge: L_(['tps', 'entity', 'generate', 'dimensions', 'mods', 'track', 'dump']),
  perf: L_(['start', 'stop']), jfr: L_(['start', 'stop']), debug: L_(['start', 'stop', 'function']),
};
const SELECTORS = ['@a', '@p', '@r', '@s', '@e'];
let acPlayers = [], acPlayersAt = 0, acSel = -1, acItems = [], acStart = 0, acTeams = [], acTeamsAt = 0;
const acFocused = () => document.activeElement && document.activeElement.id === 'cmd';
async function acFetchPlayers() {
  if (Date.now() - acPlayersAt < 15000) return;
  acPlayersAt = Date.now();
  try { acPlayers = (await api(`/api/servers/${cur}/online`)).players || []; if (acFocused()) acUpdate(); } catch {}
}
// teams: los del scoreboard.dat (se actualiza en el autoguardado) más los que creas o borras desde esta consola, que se anotan aquí al momento
const teamsKey = () => 'mcpanel.teams.' + cur;
function teamsLocal() { try { const t = JSON.parse(localStorage.getItem(teamsKey()) || '{}'); return {added: t.added || [], removed: t.removed || []}; } catch { return {added: [], removed: []}; } }
function teamsTrack(cmd) {
  const m = /^\/?team\s+(add|remove)\s+(\S+)/i.exec(cmd); if (!m) return;
  const t = teamsLocal(), n = m[2], op = m[1].toLowerCase();
  t.added = t.added.filter(x => x !== n); t.removed = t.removed.filter(x => x !== n);
  (op === 'add' ? t.added : t.removed).push(n);
  try { localStorage.setItem(teamsKey(), JSON.stringify(t)); } catch {}
  if (op === 'remove') acTeams = acTeams.filter(x => x !== n);
}
const acTeamsAll = () => { const l = teamsLocal(); return [...new Set([...acTeams, ...l.added])].filter(x => !l.removed.includes(x)).sort((a, b) => a.toLowerCase().localeCompare(b.toLowerCase())); };
async function acFetchTeams() {
  if (Date.now() - acTeamsAt < 20000) return;
  acTeamsAt = Date.now();
  try { acTeams = (await api(`/api/servers/${cur}/teams`)).teams || []; if (acFocused()) acUpdate(); } catch {}
}
function acCompute(text) { // -> {start, items:[{v, more}]} o null
  const lead = text.startsWith('/') ? 1 : 0, t = text.slice(lead);
  const m = /^([\s\S]*?)(\S*)$/.exec(t), head = m[1], word = m[2];
  const toks = head.split(/\s+/).filter(Boolean);
  let node = TREE, root = true;
  for (const tk of toks) {
    if (!node) return null;
    let nx = Object.prototype.hasOwnProperty.call(node, tk) ? node[tk] : undefined;
    if (nx === undefined && !root) nx = node['@P'] !== undefined ? node['@P'] : node['@TEAM'] !== undefined ? node['@TEAM'] : node['@T'];
    if (nx === undefined) return null;
    node = nx; root = false;
  }
  const has = n => n && (Object.keys(n).length > 0);
  const lw = word.toLowerCase(), items = [];
  for (const [k, nx] of Object.entries(node)) if (!k.startsWith('@') && k.toLowerCase().startsWith(lw)) items.push({v: k, more: has(nx)});
  if (node['@P']) {
    if (cur && tab === 'console') acFetchPlayers();
    for (const p of [...SELECTORS, ...acPlayers]) if (p.toLowerCase().startsWith(lw)) items.push({v: p, more: has(node['@P'])});
  }
  if (node['@TEAM']) {
    if (cur && tab === 'console') acFetchTeams();
    for (const t of acTeamsAll()) if (t.toLowerCase().startsWith(lw)) items.push({v: t, more: has(node['@TEAM'])});
  }
  const list = items.filter(i => i.v !== word || i.more).slice(0, 12);
  return {start: lead + head.length, items: list};
}
const AC_FREE = new Set(['say', 'me', 'msg', 'tell', 'w', 'teammsg', 'tm', 'tellraw', 'title', 'kick', 'ban']);  // llevan texto libre: nada que completar ni del historial
const AC_NONE = new Set(['say', 'me', 'teammsg', 'tm']);  // ni siquiera jugadores
function acUpdate() {
  const i = $('#cmd'); if (!i) return;
  const text = i.value, first = text.replace(/^\//, '').split(/\s+/)[0].toLowerCase(), typing = /^\/?\S*$/.test(text);
  if (!typing && AC_NONE.has(first)) { acItems = []; acSel = -1; acRender(); return; }
  let r = text.trim() ? acCompute(text) : null;
  if (!text.trim()) {  // línea vacía: los jugadores conectados
    if (cur && tab === 'console') acFetchPlayers();
    r = acPlayers.length ? {start: 0, items: acPlayers.slice(0, 12).map(v => ({v, more: true}))} : null;
  }
  if ((!r || !r.items.length) && text.trim() && !AC_FREE.has(first)) { // sin sugerencias del árbol: comandos del historial que empiecen igual
    const h = [...new Set(hist.slice().reverse())].filter(x => x.length > text.length && x.toLowerCase().startsWith(text.toLowerCase())).slice(0, 6);
    r = h.length ? {start: 0, items: h.map(v => ({v, more: false}))} : null;
  }
  acItems = r ? r.items : []; acStart = r ? r.start : 0; acSel = -1; acRender();
}
function acRender() {
  const box = $('#ac'); if (!box) return;
  if (!acItems.length) { box.hidden = true; box.innerHTML = ''; return; }
  box.hidden = false;
  box.innerHTML = acItems.map((it, n) => `<div class="${n === acSel ? 'on' : ''}" data-n="${n}">${esc(it.v)}</div>`).join('');
  box.querySelectorAll('div').forEach(d => d.onmousedown = e => { e.preventDefault(); acAccept(+d.dataset.n); });
  const on = box.querySelector('.on'); if (on) on.scrollIntoView({block: 'nearest'});
}
function acAccept(n) {
  const it = acItems[n]; if (!it) return;
  const i = $('#cmd'); i.value = i.value.slice(0, acStart) + it.v + (it.more ? ' ' : '');
  i.focus(); i.setSelectionRange(i.value.length, i.value.length); acUpdate();
}
const acClose = () => { acItems = []; acSel = -1; acRender(); };
function cmdKey(e) {
  if (e.isComposing) return;
  const open = acItems.length > 0;
  if (open && e.key === 'Tab' && !e.shiftKey) { e.preventDefault(); acAccept(acSel >= 0 ? acSel : 0); return; }
  if (open && e.key === 'Escape') { e.preventDefault(); acClose(); return; }
  if (open && (e.key === 'ArrowUp' || e.key === 'ArrowDown') && !e.altKey && !e.ctrlKey && !e.metaKey && !e.shiftKey) {
    e.preventDefault(); const n = acItems.length;
    acSel = e.key === 'ArrowDown' ? (acSel + 1) % n : (acSel <= 0 ? n - 1 : acSel - 1); acRender(); return;
  }
  if (e.key === 'Enter') { if (open && acSel >= 0) { e.preventDefault(); acAccept(acSel); return; } acClose(); sendCmd(); return; }
  if ((e.key !== 'ArrowUp' && e.key !== 'ArrowDown') || e.altKey || e.ctrlKey || e.metaKey || e.shiftKey) return;
  e.preventDefault();
  const i = e.target;
  if (!hist.length) return;
  if (e.key === 'ArrowUp') {
    if (hpos === hist.length) hdraft = i.value;   // guarda lo que estabas escribiendo
    if (hpos > 0) hpos--;
  } else {
    if (hpos >= hist.length) return;
    hpos++;
  }
  i.value = hpos === hist.length ? hdraft : hist[hpos];
  i.setSelectionRange(i.value.length, i.value.length);
}
async function sendCmd() {
  const i = $('#cmd'), cmd = i.value.trim(); if (!cmd) return; i.value = ''; histAdd(cmd); teamsTrack(cmd);
  $('#log').insertAdjacentHTML('beforeend', '&gt; ' + esc(cmd) + '\n');
  try {
    const r = await api(`/api/servers/${cur}/cmd`, {method:'POST', headers:J, body:JSON.stringify({cmd})});
    if (r.output) $('#log').insertAdjacentHTML('beforeend', esc(r.output) + '\n');
  } catch (e) { $('#log').insertAdjacentHTML('beforeend', '[error] ' + esc(e.message) + '\n'); }
  if ($('#auto') && $('#auto').checked) $('#log').scrollTop = $('#log').scrollHeight;
  focusCmd();
}
const focusCmd = () => { const i = $('#cmd'); if (i && tab === 'console') i.focus({preventScroll: true}); };
// escribir en cualquier parte de la consola (o hacer clic en el log sin seleccionar texto) lleva el foco a la barra de comandos
document.addEventListener('keydown', e => {
  if (tab !== 'console' || !$('#cmd') || e.ctrlKey || e.metaKey || e.altKey || e.key.length !== 1) return;
  if (e.target.closest('input, textarea, select, [contenteditable]')) return;
  $('#cmd').focus();
});

async function tabCrashes() {
  const l = await api(`/api/servers/${cur}/crashes`);
  if (!l.length) { $('#tab').innerHTML = '<p class="mut">No hay crash reports 🎉</p>'; return; }
  $('#tab').innerHTML = `<div class="split"><div class="l">${l.map(f => `<div style="margin-bottom:6px"><a data-f="${esc(f.name)}" onclick="showCrash(this.dataset.f)">${esc(f.name)}</a><br>
      <span class="mut" style="font-size:11px">${size(f.size)} · ${new Date(f.mtime * 1000).toLocaleString()}</span></div>`).join('')}</div>
    <div class="rr"><div class="bar"><b id="cr-name" class="mut">Elige un crash report</b><a id="cr-dl" style="display:none">descargar</a></div><pre id="crash"></pre></div></div>`;
  showCrash(l[0].name); // abre el más reciente
}
async function showCrash(f) {
  const pre = $('#crash'), nm = $('#cr-name'); if (!pre) return;
  nm.textContent = f + ' (cargando...)'; pre.textContent = '';
  const t = await api(`/api/servers/${cur}/crashes/${encodeURIComponent(f)}`);
  if (!$('#crash')) return;
  pre.textContent = t; pre.scrollTop = 0; nm.textContent = f;
  const dl = $('#cr-dl'); dl.href = `/api/servers/${encodeURIComponent(cur)}/fs/download?path=${encodeURIComponent('crash-reports/' + f)}`; dl.style.display = '';
}
async function tabFiles() {
  const items = await api(`/api/servers/${cur}/fs?path=${encodeURIComponent(path)}`);
  const parts = path.split('/').filter(Boolean), join = n => (path ? path + '/' : '') + n;
  const crumbs = '<a data-p="" onclick="go(this.dataset.p)">/</a>' + parts.map((p, i) => (i ? ' / ' : ' ') + `<a data-p="${esc(parts.slice(0, i + 1).join('/'))}" onclick="go(this.dataset.p)">${esc(p)}</a>`).join('');
  const up = path ? `<tr><td>${ic('folder', 'ic-dir')}<a data-p="${esc(parts.slice(0, -1).join('/'))}" onclick="go(this.dataset.p)">..</a></td><td class="r"></td><td class="r"></td><td class="r"></td></tr>` : '';
  $('#tab').innerHTML = `<div class="bar">${crumbs}<span style="flex:1"></span><input type="file" id="up" multiple onchange="upload()"><button onclick="upload()">Subir</button><button onclick="mkdir()">+ Carpeta</button><span class="mut" id="up-st">(o arrastra archivos aquí)</span></div>
    <table>${up}${items.map(f => { const p = esc(join(f.name)); return `<tr>
      <td>${f.dir ? `${ic('folder', 'ic-dir')}<a data-p="${p}" onclick="go(this.dataset.p)">${esc(f.name)}</a>` : `${ic('file')}<a data-p="${p}" onclick="edit(this.dataset.p)">${esc(f.name)}</a>`}</td>
      <td class="r">${f.dir ? '' : size(f.size)}</td><td class="r">${new Date(f.mtime*1000).toLocaleString()}</td>
      <td class="r">${f.dir ? '' : `<a href="/api/servers/${esc(cur)}/fs/download?path=${encodeURIComponent(join(f.name))}">descargar</a> · `}<a data-p="${p}" onclick="del(this.dataset.p)">borrar</a></td></tr>`; }).join('')}</table><div id="editor"></div>`;
  const t = $('#tab'); t.ondragover = e => e.preventDefault(); t.ondrop = e => { e.preventDefault(); upload(e.dataTransfer.files); };
}
function go(p) { path = p; syncUrl(); tabFiles(); }
async function edit(p) {
  try {
    const t = await getf(p);
    $('#editor').innerHTML = `<h4>${esc(p)}</h4><textarea id="ta"></textarea><div class="bar"><button id="sv">Guardar</button><button onclick="$('#editor').innerHTML=''">Cerrar</button></div>`;
    $('#editor').scrollIntoView({block: 'nearest'}); $('#ta').value = t; $('#sv').onclick = async () => { await put(p, $('#ta').value); alert('Guardado'); };
  } catch (e) { alert(e.message); }
}
async function del(p) { if (confirm('¿Borrar ' + p + '? No se puede deshacer.')) { await api(`/api/servers/${cur}/fs?path=${encodeURIComponent(p)}`, {method:'DELETE'}); tabFiles(); } }
async function mkdir() {
  const n = prompt('Nombre de la carpeta'); if (!n) return;
  await api(`/api/servers/${cur}/fs/mkdir`, {method:'POST', headers:J, body:JSON.stringify({path:(path ? path + '/' : '') + n})}); tabFiles();
}
function upload(files) {
  files = files || $('#up').files; if (!files || !files.length) return;
  const fd = new FormData(); fd.append('path', path); for (const f of files) fd.append('files', f);
  const st = $('#up-st'), x = new XMLHttpRequest(); st.textContent = 'Subiendo...';
  x.open('POST', `/api/servers/${cur}/fs/upload`);
  x.upload.onprogress = e => { if (e.lengthComputable) st.textContent = `Subiendo ${Math.round(e.loaded / e.total * 100)}% (${size(e.loaded)} de ${size(e.total)})`; };
  x.onload = () => {
    if (x.status >= 200 && x.status < 300) { let n = ''; try { n = JSON.parse(x.responseText).uploaded; } catch {} tabFiles().then(() => { const s2 = $('#up-st'); if (s2) s2.textContent = `Subido ✔ (${n} archivo${n === 1 ? '' : 's'})`; }); }
    else { let m = x.responseText; try { m = JSON.parse(m).error; } catch {} st.textContent = ''; alert(`Error al subir (${x.status}): ${m}`); }
  };
  x.onerror = () => { st.textContent = ''; alert('Error de red al subir el archivo'); };
  x.send(fd);
}

// ---------- logs (archivos de logs/, incluidos los .gz antiguos)
let logPath = null;
async function tabLogs() {
  const files = await api(`/api/servers/${cur}/logfiles`);
  if (!files.length) { $('#tab').innerHTML = '<p class="mut">No hay archivos de log.</p>'; return; }
  $('#tab').innerHTML = `<div class="split"><div class="l">${files.map(f => `<div><a data-p="${esc(f.path)}" onclick="openLog(this.dataset.p)">${esc(f.name)}</a>
      <span class="mut" style="font-size:11px">${size(f.size)} · ${new Date(f.mtime * 1000).toLocaleString()}</span></div>`).join('')}</div>
    <div class="rr"><div class="bar">
      <input type="text" id="lg-q" placeholder="buscar en el log..." style="width:220px">
      <select id="lg-lv"><option value="">Todos los niveles</option><option>INFO</option><option>WARN</option><option>ERROR</option><option>FATAL</option><option>DEBUG</option></select>
      <select id="lg-n"><option value="500">500 líneas</option><option value="2000" selected>2000 líneas</option><option value="5000">5000 líneas</option><option value="20000">20000 líneas</option></select>
      <label class="mut"><input type="checkbox" id="lg-auto"> auto-actualizar</label>
      <button onclick="loadLog()">Actualizar</button><a id="lg-dl">descargar</a><span class="mut" id="lg-info"></span></div>
      <pre id="lg" style="height:62vh"></pre></div></div>`;
  let t; $('#lg-q').oninput = () => { clearTimeout(t); t = setTimeout(loadLog, 300); };
  $('#lg-lv').onchange = $('#lg-n').onchange = loadLog;
  $('#lg-auto').onchange = () => { clearInterval(logTimer); logTimer = $('#lg-auto').checked ? setInterval(loadLog, 3000) : null; };
  openLog(files[0].path);
}
function openLog(p) { logPath = p; $('#lg-dl').href = `/api/servers/${encodeURIComponent(cur)}/fs/download?path=${encodeURIComponent(p)}`; loadLog(true); }
async function loadLog(jump) {
  const pre = $('#lg'); if (!pre || tab !== 'logs' || !logPath) return;
  const qs = new URLSearchParams({path: logPath, q: $('#lg-q').value, level: $('#lg-lv').value, limit: $('#lg-n').value});
  const r = await api(`/api/servers/${cur}/logread?${qs}`);
  if (!$('#lg')) return;
  const atEnd = jump === true || pre.scrollHeight - pre.scrollTop - pre.clientHeight < 40;
  let lv = '';
  pre.innerHTML = r.lines.map(l => { const m = /\/(INFO|WARN|ERROR|FATAL|DEBUG|TRACE)\]/.exec(l); if (m) lv = m[1]; return `<span class="lv-${lv}">${esc(l)}</span>`; }).join('\n');
  $('#lg-info').textContent = `${logPath} · ${r.truncated ? 'últimas ' + r.lines.length + ' de ' + r.matched : r.matched} líneas`;
  if (atEnd) pre.scrollTop = pre.scrollHeight;
}

// ---------- propiedades
async function tabProps() {
  const t = await getf('server.properties');
  $('#tab').innerHTML = `<div class="bar"><button onclick="saveProps()">Guardar</button><button onclick="enableRcon()">Activar RCON</button><span class="mut">Los cambios se aplican al reiniciar el servidor.</span></div><div id="pf"></div>`;
  ed = propsForm($('#pf'), t, {motd:true, hints:false});
}
async function saveProps() { await put('server.properties', ed.getText()); alert('Guardado. Reinicia el servidor para aplicar.'); }
function enableRcon() {
  ed.set('enable-rcon', 'true');
  if (!ed.get('rcon.port')) ed.set('rcon.port', '25575');
  if (!ed.get('rcon.password')) ed.set('rcon.password', [...crypto.getRandomValues(new Uint8Array(12))].map(b => b.toString(16).padStart(2, '0')).join(''));
  alert('RCON rellenado en el formulario (puerto ' + ed.get('rcon.port') + '). Pulsa Guardar y reinicia el servidor.');
}

// ---------- mods / config
async function tabMods() {
  const d = await api(`/api/servers/${cur}/mods`);
  const li = p => `<div><a data-p="${esc(p)}" onclick="openCfg(this.dataset.p)">${esc(p.replace(/^config\//, ''))}</a></div>`;
  $('#tab').innerHTML = `<div class="split"><div class="l">
    ${d.mods.map(m => `<details open><summary><b>${esc(m.name)}</b> <span class="mut">${esc(m.version)}</span></summary><div style="margin-left:14px">${m.configs.map(li).join('')}</div></details>`).join('')}
    ${d.others.length ? `<details><summary><b>Otros archivos en config/</b></summary><div style="margin-left:14px">${d.others.map(li).join('')}</div></details>` : ''}
    ${d.without.length ? `<p class="mut" style="font-size:12px">Mods sin config: ${esc(d.without.join(', '))}</p>` : ''}
    </div><div class="rr" id="cfg"><p class="mut">Elige un archivo de configuración.</p></div></div>`;
}
async function openCfg(p, mode, text) {
  cfgPath = p;
  const ext = p.split('.').pop().toLowerCase();
  text = text ?? await getf(p).catch(e => { $('#cfg').innerHTML = `<p class="err">${esc(e.message)}</p>`; return null; });
  if (text === null) return;
  let form = null, canForm = false, formErr = '';
  const box = document.createElement('div');
  if (mode !== 'raw') {
    if (ext === 'properties') { form = propsForm(box, text, {hints:true}); canForm = true; }
    else if (JSONX.includes(ext)) { try { form = jsoncForm(box, text); canForm = true; } catch (e) { formErr = e.message; } }
    else if (ext === 'toml') { try { form = tomlForm(box, text); canForm = true; } catch (e) { formErr = e.message; } }
  }
  $('#cfg').innerHTML = `<div class="bar"><b>${esc(p)}</b><button id="c-save">Guardar</button>${canForm || mode === 'raw' && ['properties', 'toml', ...JSONX].includes(ext) ? '<button id="c-mode"></button>' : ''}</div>${formErr ? `<p class="err">No se pudo mostrar como formulario: ${esc(formErr)}</p>` : ''}<div id="c-body"></div>`;
  if (form) $('#c-body').append(box);
  else { const ta = document.createElement('textarea'); ta.value = text; $('#c-body').append(ta); form = {getText: () => ta.value}; }
  const getText = () => form.getText();
  $('#c-save').onclick = async () => {
    const t = getText();
    if (JSONX.includes(ext)) { try { parseJsonc(t); } catch (e) { if (!confirm('No parece JSON válido (' + e.message + '). ¿Guardar igualmente?')) return; } }
    await put(p, t); alert('Guardado. Reinicia el servidor para aplicar, o haz /reload en la consola o a través del chat (si el mod lo admite).');
  };
  const mb2 = $('#c-mode');
  if (mb2) { mb2.textContent = canForm ? 'Ver como texto' : 'Ver como formulario'; mb2.onclick = () => openCfg(p, canForm ? 'raw' : 'form', getText()); }
}

// ---------- jugadores
const rng = (a, b) => Array.from({length: b - a}, (_, i) => a + i);
function grid(items, slots, cols) {
  const by = {}; items.forEach(i => by[i.slot] = i);
  return `<div class="grid" style="grid-template-columns:repeat(${cols},1fr)">${slots.map(s => {
    const it = by[s]; if (!it) return '<div class="cell"></div>';
    const [ns, nm] = it.id.includes(':') ? it.id.split(':') : ['minecraft', it.id];
    return `<div class="cell${it.bp ? ' bp' : ''}"${it.bp ? ` data-bp="${esc(it.bp)}" onclick="showBackpack(this.dataset.bp)"` : ''} title="${esc(it.id + (it.count > 1 ? ' x' + it.count : '') + (it.extra ? '\n' + it.extra : ''))}">`
      + `<img data-i3="${esc(cur + '|' + ns + '|' + nm)}" onerror="var n=this.nextElementSibling;this.remove();if(n)n.style.display=''">`
      + `<span class="t" style="display:none">${esc(nm.replace(/_/g, ' '))}</span>${it.count > 1 ? `<b>${it.count}</b>` : ''}</div>`;
  }).join('')}</div>`;
}
async function tabPlayers() {
  const l = await api(`/api/servers/${cur}/players`);
  $('#tab').innerHTML = `<div class="split"><div class="l">${l.length ? l.map(p => `<div><a data-u="${esc(p.uuid)}" onclick="showPlayer(this.dataset.u, this.textContent)">${esc(p.name)}</a> <span class="mut">${new Date(p.mtime*1000).toLocaleDateString()}</span></div>`).join('') : '<p class="mut">No hay datos de jugadores.</p>'}</div><div class="rr" id="pl"></div></div>`;
}
// Slots de Curios API (anillos, collar, espalda...), con los huecos vacíos; los cosméticos solo si tienen algo
function curiosHtml(cs) {
  if (!(cs || []).length) return '';
  const nice = id => id.replace(/_/g, ' ');
  return `<b>Curios</b><div style="display:flex;flex-wrap:wrap;gap:6px 18px;margin:4px 0 8px">${cs.map(g =>
    `<div style="width:${Math.max(1, Math.min(g.size, 9)) * 54}px;max-width:100%"><span class="mut">${esc(nice(g.id))}</span>${grid(g.items, rng(0, g.size), Math.max(1, Math.min(g.size, 9)))}${g.cosmetics.length ? `<span class="mut">cosméticos</span>${grid(g.cosmetics, rng(0, Math.max(g.size, ...g.cosmetics.map(i => (i.slot ?? 0) + 1))), Math.max(1, Math.min(g.size, 9)))}` : ''}</div>`).join('')}</div>`;
}
const bpCols = n => n > 54 && n % 12 === 0 ? 12 : 9;
// Una mochila se abre al hacer clic en ella (inventario, ender chest, Curios, otra mochila, también en los backups): ventana con su contenido
let bpCtx = null, bpStack = [];  // bpCtx = {f: backup} si se está mirando un backup, null si es el mundo en vivo
function bpClose() { const m = $('#bp-modal'); if (m) m.remove(); bpStack = []; }
function bpBack() { bpStack.pop(); const prev = bpStack.pop(); if (prev) showBackpack(prev); else bpClose(); }
document.addEventListener('keydown', e => { if (e.key === 'Escape') bpClose(); });
async function showBackpack(u) {
  if (!$('#bp-modal')) {
    bpStack = [];
    document.body.insertAdjacentHTML('beforeend', '<div id="bp-modal" class="modal" onclick="if(event.target===this)bpClose()"><div class="modalbox" id="bp-box"></div></div>');
  }
  bpStack.push(u);
  const box = $('#bp-box'); box.innerHTML = '<p class="mut">Cargando mochila...</p>';
  const nav = `<div style="display:flex;justify-content:space-between;gap:12px;margin-bottom:6px">${bpStack.length > 1 ? '<a onclick="bpBack()">← atrás</a>' : '<span></span>'}<a onclick="bpClose()">cerrar ✕</a></div>`;
  try {
    const b = await api(bpCtx ? `/api/servers/${cur}/backups/backpack?f=${encodeURIComponent(bpCtx.f)}&u=${u}` : `/api/servers/${cur}/backpack/${u}`);
    if (!b.found) { box.innerHTML = `${nav}<p class="mut">${esc(b.reason)}</p>`; return; }
    const upn = Math.max(b.upgrade_size, ...b.upgrades.map(i => (i.slot ?? 0) + 1), 0);
    box.innerHTML = `${nav}<b>Contenido de la mochila</b> <span class="mut">${esc(u.slice(0, 8))} · ${b.items.length} de ${b.size} huecos usados · ${bpCtx ? 'tal como estaba en el backup' : 'datos del último guardado del mundo'} · clic en una mochila para abrirla</span>
      ${grid(b.items, rng(0, b.size), bpCols(b.size))}${b.upgrades.length ? `<b>Mejoras</b>${grid(b.upgrades, rng(0, upn), 9)}` : ''}`;
  } catch (e) { box.innerHTML = `${nav}<p class="err">${esc(e.message)}</p>`; }
}
function bpLink(b) {
  const [ns, nm] = b.id.includes(':') ? b.id.split(':') : ['minecraft', b.id];
  return `<div style="margin:3px 0"><a data-bp="${esc(b.uuid)}" onclick="showBackpack(this.dataset.bp)"><img src="/api/icon/${encodeURIComponent(cur)}/${encodeURIComponent(ns)}/${encodeURIComponent(nm)}.png" style="width:22px;height:22px;vertical-align:middle;image-rendering:pixelated" onerror="this.remove()"> ${esc(nm.replace(/_/g, ' '))}</a>
    <span class="mut">${esc(b.where)} · ${b.found ? b.items + ' objeto' + (b.items === 1 ? '' : 's') : 'sin datos guardados'}</span></div>`;
}
async function delPlayer(u, nm) {
  const st = $('#pd-stats').checked, ad = $('#pd-adv').checked;
  if (!confirm(`¿Borrar los datos de ${nm || u}?\n\nPierde inventario, ender chest, posición, vida y nivel${st ? ', estadísticas' : ''}${ad ? ' y logros' : ''}.\nLos archivos se mueven a la papelera del servidor (.panel-trash/jugadores), no se eliminan del disco.`)) return;
  try { const r = await api(`/api/servers/${cur}/players/${u}?stats=${st ? 1 : 0}&advancements=${ad ? 1 : 0}`, {method: 'DELETE'}); alert('Hecho. Papelera: ' + r.trash); tabPlayers(); }
  catch (e) { alert('No se pudo borrar: ' + e.message); }
}
async function showPlayer(u, nm) {
  bpCtx = null;
  const p = await api(`/api/servers/${cur}/players/${u}`);
  document.querySelectorAll('.split > .l [data-u]').forEach(a => a.parentElement.classList.toggle('psel', a.dataset.u === u));  // se marca en la lista cuál está abierto
  $('#pl').innerHTML = `<div class="phead"><b>${esc(nm || u.slice(0, 8))}</b><span class="mut">${esc(u)}</span></div>
    <p class="mut">Datos guardados el ${new Date(p.mtime*1000).toLocaleString()} (si está conectado, puede estar desfasado hasta el siguiente autoguardado). Solo lectura (abajo puedes borrar sus datos).</p>
    <p>Vida ${p.health ?? '?'} · Comida ${p.food ?? '?'} · Nivel ${p.xp ?? '?'} · ${esc(p.dimension ?? '')} ${esc((p.pos || []).join(', '))}</p>
    <b>Armadura (casco→botas) y mano secundaria</b>${grid(p.inventory, [103, 102, 101, 100, -106], 5)}
    <b>Inventario</b>${grid(p.inventory, rng(9, 36), 9)}<b>Hotbar</b>${grid(p.inventory, rng(0, 9), 9)}
    <b>Ender chest</b>${grid(p.ender, rng(0, 27), 9)}
    ${curiosHtml(p.curios)}
    ${(p.backpacks || []).length ? `<b>Mochilas (Sophisticated Backpacks)</b><div style="margin:6px 0 12px">${p.backpacks.map(bpLink).join('')}</div><div id="bp"></div>` : ''}
    <details style="margin-top:14px"><summary class="mut" style="cursor:pointer">Borrar los datos de este jugador</summary>
      <p class="mut" style="margin:8px 0">Se borra su inventario, ender chest, posición, vida y nivel: al entrar de nuevo empezará de cero. Solo se puede si no está conectado. Los archivos van a la papelera del servidor (<code>.panel-trash/jugadores/</code>); para recuperarlos, devuélvelos a su sitio con el servidor apagado.</p>
      <div class="bar"><label class="mut"><input type="checkbox" id="pd-stats" checked> estadísticas</label><label class="mut"><input type="checkbox" id="pd-adv" checked> logros</label>
      <button type="button" class="red" data-u="${esc(u)}" data-n="${esc(nm || '')}" onclick="delPlayer(this.dataset.u, this.dataset.n)">Borrar datos</button></div></details>`;
}


// ---------- Backups (mod Simple Backups): lista, previsualizar sin extraer, revertir
const bkSize = b => b >= 1073741824 ? (b / 1073741824).toFixed(2) + ' GB' : b >= 1048576 ? (b / 1048576).toFixed(1) + ' MB' : Math.max(1, Math.round(b / 1024)) + ' KB';
const bkDate = ts => new Date(ts * 1000).toLocaleString(undefined, {dateStyle: 'medium', timeStyle: 'short'});
let bkList = [], bkCur = null, bkT = null;
async function tabBackups() {
  clearTimeout(bkT); clearTimeout(bkBmT); bkV = null; bpCtx = null;
  const d = await api(`/api/servers/${cur}/backups`);
  bkList = d.backups;
  $('#tab').innerHTML = `<p><b>${d.backups.length}</b> backup${d.backups.length === 1 ? '' : 's'} · <b>${bkSize(d.total)}</b> en total${d.free != null ? ` · ${bkSize(d.free)} libres en el disco` : ''}
      <span class="mut">· carpetas: ${d.dirs.map(x => '<code>' + esc(x) + '</code>').join(', ')} · mundo actual: <code>${esc(d.level)}</code></span></p>
    <div id="bk-restore"></div>
    ${d.backups.length ? `<table class="tbl"><tr><th>Fecha</th><th>Nombre</th><th>Tipo</th><th>Peso</th><th></th></tr>${d.backups.map((b, i) => `<tr${bkCur === b.id ? ' class="sel"' : ''}>
        <td>${esc(bkDate(b.ts))}</td><td title="${esc(b.id)}">${esc(b.name)}</td><td class="mut">${b.kind === 'dir' ? 'carpeta' : esc(b.name.split('.').slice(1).join('.') || 'archivo')}</td><td>${bkSize(b.size)}</td>
        <td><a onclick="bkPreview(${i})">Previsualizar</a> · <a onclick="bkRestoreAsk(${i})">Revertir</a></td></tr>`).join('')}</table>`
      : '<p class="mut">No hay backups. El mod los deja en <code>simplebackups/</code> dentro de la carpeta del servidor (zips con la carpeta del mundo).</p>'}
    <div id="bk-pv"></div>`;
  if (d.restoring && ['starting', 'extracting', 'swapping'].includes(d.restoring.state)) bkPoll();
  else if (d.restoring && d.restoring.state !== 'idle') bkShowStatus(d.restoring);
}
function bkShowStatus(st) {
  const el = $('#bk-restore'); if (!el) return;
  const run = ['starting', 'extracting', 'swapping'].includes(st.state), pct = st.total ? Math.round(100 * st.done / st.total) : 0;
  el.innerHTML = `<div class="bpbox" style="margin:8px 0">${st.state === 'error' ? '<span class="err">Error al revertir: ' + esc(st.msg) + '</span>' : `<b>${run ? 'Revirtiendo...' : 'Revertido'}</b> ${esc(st.msg)}`}
    ${run ? `<div style="background:#2a2f36;height:8px;border-radius:4px;margin-top:6px"><div style="background:#4aa3ff;height:8px;border-radius:4px;width:${pct}%"></div></div><span class="mut">${bkSize(st.done)} de ${bkSize(st.total)}</span>` : ''}</div>`;
}
async function bkPoll() {
  clearTimeout(bkT);
  try {
    const st = await api(`/api/servers/${cur}/backups/restore`); bkShowStatus(st);
    if (['starting', 'extracting', 'swapping'].includes(st.state)) bkT = setTimeout(bkPoll, 800);
  } catch (e) { /* se reintenta al volver a la pestaña */ }
}
async function bkRestoreAsk(i) {
  const b = bkList[i];
  let pv; try { pv = await api(`/api/servers/${cur}/backups/preview?f=${encodeURIComponent(b.id)}`); } catch (e) { alert(e.message); return; }
  const full = confirm(`Revertir el servidor «${cur}» al backup del ${bkDate(b.ts)} (${b.name})?\n\nSe sustituye TODO el mundo (${bkSize(pv.world_size)}): lo que se haya hecho después se pierde. El mundo actual no se borra: va a .panel-trash/mundos/ por si quieres recuperarlo.\n\nAceptar = mundo completo.\nCancelar = te pregunto si quieres restaurar solo los jugadores.`);
  let mode = 'world';
  if (!full) { if (!confirm('¿Restaurar SOLO los datos de jugadores (inventarios, ender chest, estadísticas y logros) de ese backup, sin tocar el mundo?')) return; mode = 'players'; }
  try { await api(`/api/servers/${cur}/backups/restore`, {method: 'POST', headers: {'Content-Type': 'application/json'}, body: JSON.stringify({f: b.id, mode})}); bkPoll(); }
  catch (e) { alert(e.message); }
}
async function bkPreview(i) {
  const b = bkList[i]; bkCur = b.id; bkV = null;
  const box = $('#bk-pv'); box.innerHTML = '<p class="mut">Leyendo el backup...</p>';
  try {
    const p = await api(`/api/servers/${cur}/backups/preview?f=${encodeURIComponent(b.id)}`), l = p.level || {};
    const gm = ['Supervivencia', 'Creativo', 'Aventura', 'Espectador'][l.gamemode] ?? '?', df = ['Pacífico', 'Fácil', 'Normal', 'Difícil'][l.difficulty] ?? '?';
    const day = l.game_time != null ? Math.floor(l.game_time / 24000) : null, tod = l.day_time != null ? l.day_time % 24000 : null;
    box.innerHTML = `<div class="bpbox"><b>${esc(b.name)}</b> <span class="mut">${bkDate(b.ts)} · ${bkSize(b.size)} comprimido · ${bkSize(p.world_size)} · ${p.world_files} archivos</span>
      ${l.error ? `<p class="err">${esc(l.error)}</p>` : `<p style="margin:8px 0">${esc(l.level_name ?? '')} · versión ${esc(l.version ?? '?')} · ${gm} · ${df}${l.hardcore ? ' · hardcore' : ''}
        ${day != null ? ` · día ${day}${tod != null ? ' (' + String(Math.floor(((tod / 1000) + 6) % 24)).padStart(2, '0') + ':' + String(Math.floor((tod % 1000) * 0.06)).padStart(2, '0') + ')' : ''}` : ''}
        ${l.spawn && l.spawn[0] != null ? ` · spawn ${l.spawn.join(', ')}` : ''}${l.seed != null ? ` · semilla ${esc(String(l.seed))}` : ''}
        ${l.last_played ? `<br><span class="mut">Última vez jugado: ${new Date(l.last_played).toLocaleString()}</span>` : ''}</p>`}
      <b>Jugadores en este backup</b> ${p.players.length ? p.players.map(u => `<a data-u="${esc(u.uuid)}" onclick="bkPlayer(${i}, this.dataset.u, this.textContent)" style="margin-right:10px">${esc(u.name)}</a>`).join('') : '<span class="mut">ninguno</span>'}
      <div id="bk-pl"></div>
      <div style="margin-top:10px">${p.has_map ? `<button type="button" onclick="bkMap(${i})">Ver mapa del mundo</button> <span class="mut">vista desde arriba, se arrastra y se hace zoom con la rueda; no extrae nada</span>` : '<span class="mut">Sin mapa: no encuentro regiones del overworld en el backup.</span>'}</div>
      <div id="bk-map"></div>
      <div style="margin-top:10px"><button type="button" onclick="bkBlueMap(${i})">Mapa con BlueMap</button>
        <select id="bk-bmmode" onchange="try{localStorage.setItem('mcpanel.bmmode',this.value)}catch{}" title="Cuanto más completo, más tarda">
          <option value="fast">Rápido: 1500 bloques alrededor del spawn y los jugadores, solo vista plana</option>
          <option value="normal">Normal: 4000 bloques, con la capa 3D</option>
          <option value="full">Completo: todo el mundo y las 3 dimensiones</option></select>
        <span class="mut">renderiza una copia del mundo con BlueMap (tarda; opcional)</span></div>
      <div id="bk-bm"></div></div>`;
    box.scrollIntoView({behavior: 'smooth', block: 'nearest'}); bkBmModeInit();
  } catch (e) { box.innerHTML = `<p class="err">${esc(e.message)}</p>`; }
}
async function bkPlayer(i, u, nm) {
  bpCtx = {f: bkList[i].id};
  const box = $('#bk-pl'); box.innerHTML = '<p class="mut">Cargando...</p>';
  try {
    const p = await api(`/api/servers/${cur}/backups/player?f=${encodeURIComponent(bkList[i].id)}&u=${u}`);
    document.querySelectorAll('#bk-pv a[data-u]').forEach(a => a.classList.toggle('psel', a.dataset.u === u));
    box.innerHTML = `<div class="phead" style="margin-top:8px"><b>${esc(nm)}</b><span class="mut">${esc(u)} · en este backup</span></div><p style="margin:8px 0"><b>${esc(nm)}</b> en este backup · Vida ${p.health ?? '?'} · Comida ${p.food ?? '?'} · Nivel ${p.xp ?? '?'} · ${esc(p.dimension ?? '')} ${esc((p.pos || []).join(', '))}</p>
      <b>Armadura (casco→botas) y mano secundaria</b>${grid(p.inventory, [103, 102, 101, 100, -106], 5)}
      <b>Inventario</b>${grid(p.inventory, rng(9, 36), 9)}<b>Hotbar</b>${grid(p.inventory, rng(0, 9), 9)}<b>Ender chest</b>${grid(p.ender, rng(0, 27), 9)}${curiosHtml(p.curios)}
      ${(p.backpacks || []).length ? `<b>Mochilas (Sophisticated Backpacks)</b><div style="margin:6px 0 12px">${p.backpacks.map(bpLink).join('')}</div>` : ''}`;
  } catch (e) { box.innerHTML = `<p class="err">${esc(e.message)}</p>`; }
}
// Mapa con BlueMap (opcional): el panel extrae el backup, lo renderiza con el CLI y deja abierto su visor en un puerto propio
let bkBmT = null, bkBmAsked = false;
function bkBmModeInit() { try { const m = localStorage.getItem('mcpanel.bmmode'), el = $('#bk-bmmode'); if (el && m) el.value = m; } catch {} }
async function bkBlueMap(i) {
  const box = $('#bk-bm'), b = bkList[i];
  clearTimeout(bkBmT);
  try {
    const st = await api(`/api/servers/${cur}/backups/bluemap`);
    if (!st.setup.ok) {
      const su = st.setup;
      box.innerHTML = `<div class="bpbox" style="margin-top:8px"><b>BlueMap no está listo:</b> ${esc(su.msg)}.
        ${!su.have_cli ? `<div style="margin:6px 0"><button type="button" onclick="bkBmInstall(${i})">Descargar BlueMap CLI</button> <span class="mut">baja el último <code>bluemap-…-cli.jar</code> de GitHub a <code>${esc(su.cli)}</code></span></div>` : ''}
        ${su.have_cli && su.java_required ? `<div class="mut">Instala Java ${su.java_required} o superior (en Arch, por ejemplo, <code>sudo pacman -S jre-openjdk-headless</code> si tu repositorio ya trae esa versión) y comprueba con <code>java -version</code>; si tienes varios, <code>"bluemap_java": "/ruta/al/java"</code> en <code>config.json</code>.</div>` : ''}
        <div class="mut" style="margin-top:4px">Opciones de <code>config.json</code>: <code>"bluemap_cli"</code>, <code>"bluemap_java"</code>, <code>"bluemap_xmx"</code>, <code>"bluemap_threads"</code>, <code>"bluemap_port"</code>.</div></div>`;
      return;
    }
    const mode = ($('#bk-bmmode') || {}).value || 'fast';
    if (!(st.state !== 'idle' && st.backup === b.id && st.mode === mode)) {
      if (!bkBmAsked && !confirm('BlueMap descarga el cliente de Minecraft (de Mojang) para sacar las texturas de los bloques: al continuar aceptas su EULA.\n\nSe extrae una copia del mundo del backup (hace falta espacio libre) y renderizarlo puede tardar de minutos a horas según el tamaño y gasta CPU del servidor. ¿Continuar?')) return;
      bkBmAsked = true;
      await api(`/api/servers/${cur}/backups/bluemap`, {method: 'POST', headers: {'Content-Type': 'application/json'}, body: JSON.stringify({f: b.id, accept: true, mode})});
    }
    bkBmPoll();
  } catch (e) { box.innerHTML = `<p class="err">${esc(e.message)}</p>`; }
}
async function bkBmInstall(i) {
  const box = $('#bk-bm'); box.innerHTML = '<p class="mut">Descargando BlueMap CLI de GitHub...</p>';
  try { await api('/api/bluemap/install', {method: 'POST', headers: {'Content-Type': 'application/json'}, body: JSON.stringify({confirm: true})}); }
  catch (e) { box.innerHTML = `<p class="err">${esc(e.message)}</p>`; return; }
  bkBlueMap(i);
}
async function bkBmPoll() {
  const box = $('#bk-bm'); if (!box) return;
  try {
    const st = await api(`/api/servers/${cur}/backups/bluemap`), url = st.port ? `${location.protocol}//${location.hostname}:${st.port}/` : '';
    const run = ['starting', 'extracting', 'rendering'].includes(st.state), pct = st.total ? Math.round(100 * st.done / st.total) : 0;
    box.innerHTML = `<div class="bpbox" style="margin-top:8px">${st.state === 'error' ? `<span class="err">BlueMap falló:</span><pre style="white-space:pre-wrap">${esc(st.msg)}</pre>` : `<b>${{starting: 'Preparando', extracting: 'Extrayendo el mundo', rendering: 'Renderizando', ready: 'BlueMap listo', stopped: 'BlueMap cerrado', idle: ''}[st.state] || ''}</b> <span class="mut">${esc(st.msg || '')}</span>`}
      ${st.mode && st.modes ? `<span class="mut">· modo ${esc(st.modes[st.mode] || st.mode)}${st.regions ? ' · ' + st.regions + ' regiones' : ''}${st.started ? ' · ' + Math.round((Date.now() / 1000 - st.started) / 60) + ' min' : ''}</span>` : ''}
      ${st.state === 'extracting' || (st.state === 'rendering' && st.progress != null) ? `<div style="background:#2a2f36;height:8px;border-radius:4px;margin-top:6px"><div style="background:#4aa3ff;height:8px;border-radius:4px;width:${st.state === 'extracting' ? pct : Math.min(100, st.progress)}%"></div></div>${st.state === 'rendering' ? `<span class="mut">${st.progress}% renderizado</span>` : ''}` : ''}
      ${st.state === 'rendering' && st.log ? `<pre style="white-space:pre-wrap;font-size:11px;max-height:120px;overflow:auto">${esc(st.log)}</pre>` : ''}
      <div style="margin-top:6px">${st.web_ready ? `<a href="${esc(url)}" target="_blank">Abrir BlueMap (${esc(url)})</a> ` : ''}${st.state !== 'idle' && st.state !== 'stopped' ? `<button type="button" onclick="bkBmStop()">Cerrar BlueMap</button>` : ''}</div>
      ${st.state === 'rendering' ? '<span class="mut">El visor ya se puede abrir: el mapa se va completando según se renderiza.</span>' : ''}</div>`;
    if (run || (st.state === 'rendering')) bkBmT = setTimeout(bkBmPoll, 2000);
  } catch (e) { box.innerHTML = `<p class="err">${esc(e.message)}</p>`; }
}
async function bkBmStop() {
  clearTimeout(bkBmT);
  try { await api(`/api/servers/${cur}/backups/bluemap`, {method: 'DELETE'}); } catch (e) { alert(e.message); }
  bkBmPoll();
}

// color medio de un bloque a partir de su textura (la de arriba si la tiene)
const bkCol = new Map();
function bkBlockColor(name) {
  if (bkCol.has(name)) return bkCol.get(name);
  const [ns, nm] = name.includes(':') ? name.split(':') : ['minecraft', name];
  const fixed = {water: [63, 118, 228], lava: [220, 90, 20], air: null, cave_air: null, void_air: null};
  const t = (async () => {
    if (nm in fixed) return fixed[nm];
    const tint = /^(grass_block|short_grass|tall_grass|fern|large_fern)$/.test(nm) ? [123, 162, 85] : nm === 'birch_leaves' ? [124, 150, 100] : nm === 'spruce_leaves' ? [95, 135, 105] : /leaves$/.test(nm) && !/(cherry|azalea|flowering)/.test(nm) ? [75, 141, 46] : null;
    for (const path of [`block/${nm}_top`, `block/${nm}`, `block/${nm}_side`, `block/${nm}_front`, `block/${nm.replace(/_(stairs|slab|wall|fence|fence_gate|button|pressure_plate)$/, '')}`, `block/${nm.replace(/_(stairs|slab|wall|fence|fence_gate|button|pressure_plate)$/, '')}_planks`]) {
      const im = await new Promise(res => { const i = new Image(); i.onload = () => res(i); i.onerror = () => res(null); i.src = `/api/tex/${encodeURIComponent(cur)}/${encodeURIComponent(ns)}/${path}.png`; });
      if (!im) continue;
      const c = document.createElement('canvas'); c.width = im.width; c.height = Math.min(im.height, im.width); const g = c.getContext('2d'); g.drawImage(im, 0, 0);
      const px = g.getImageData(0, 0, c.width, c.height).data; let r = 0, gg = 0, b = 0, n = 0;
      for (let i = 0; i < px.length; i += 4) if (px[i + 3] > 128) { r += px[i]; gg += px[i + 1]; b += px[i + 2]; n++; }
      if (!n) continue;
      let col = [r / n, gg / n, b / n]; if (tint) col = col.map((x, k) => x * tint[k] / 255);
      return col;
    }
    return [128, 128, 128];
  })();
  bkCol.set(name, t); return t;
}
// Visor del mapa: se arrastra, se hace zoom con la rueda y las regiones (512x512 bloques) se cargan según se miran.
let bkV = null;
async function bkMap(i) {
  const f = bkList[i].id, box = $('#bk-map');
  box.innerHTML = '<p class="mut">Preparando el mapa...</p>';
  let info;
  try { info = await api(`/api/servers/${cur}/backups/mapinfo?f=${encodeURIComponent(f)}`); } catch (e) { box.innerHTML = `<p class="err">${esc(e.message)}</p>`; return; }
  if (!info.regions.length) { box.innerHTML = '<p class="mut">Ese backup no tiene regiones del overworld.</p>'; return; }
  const W = Math.max(320, Math.min(1100, $('#tab').clientWidth - 24)), H = Math.round(Math.min(W * 0.62, 640));
  const v = bkV = {f, info, W, H, tiles: new Map(), scale: 1, cx: info.spawn[0], cz: info.spawn[1], busy: 0, all: false, queue: [], regs: new Set(info.regions.map(r => r.join(',')))};
  const over = info.players.filter(p => p.pos && p.pos.length === 3 && /overworld$/.test(p.dimension || 'overworld')), other = info.players.filter(p => !over.includes(p));
  box.innerHTML = `<div style="margin:8px 0"><button type="button" onclick="bkFit()">Ver todo</button> <button type="button" id="bk-all" onclick="bkLoadAll()">Renderizar todo</button>
      <button type="button" onclick="bkZoom(2)">+</button> <button type="button" onclick="bkZoom(0.5)">−</button> <label class="mut" id="bk-claimsw" style="display:none"><input type="checkbox" id="bk-claimson" checked onchange="bkRedraw()"> Claims (OpenPAC)</label> <span id="bk-st" class="mut"></span></div>
    <canvas id="bk-cv" width="${W}" height="${H}" style="width:${W}px;height:${H}px;max-width:100%;border:1px solid #333;cursor:grab;touch-action:none"></canvas>
    <div id="bk-xy" class="mut" style="min-height:18px"></div>
    <div id="bk-claimsleg" style="margin:4px 0"></div>
    <div style="margin-top:4px"><b>Última posición de los jugadores</b> ${over.map(p => `<a data-x="${p.pos[0]}" data-z="${p.pos[2]}" onclick="bkGo(+this.dataset.x, +this.dataset.z)" style="margin-right:12px">${esc(p.name)} (${Math.round(p.pos[0])}, ${Math.round(p.pos[2])})</a>`).join('') || '<span class="mut">ninguno en el overworld</span>'}
      ${other.length ? `<br><span class="mut">En otra dimensión: ${other.map(p => esc(p.name) + ' → ' + esc((p.dimension || '?').replace('minecraft:', '')) + (p.pos && p.pos.length === 3 ? ' (' + p.pos.map(Math.round).join(', ') + ')' : '')).join(' · ')}</span>` : ''}</div>`;
  const cv = $('#bk-cv'); v.cv = cv; v.ctx = cv.getContext('2d');
  bkLoadClaims(v);
  let drag = null;
  cv.onpointerdown = e => { cv.setPointerCapture(e.pointerId); drag = {x: e.clientX, y: e.clientY, cx: v.cx, cz: v.cz}; cv.style.cursor = 'grabbing'; };
  cv.onpointerup = () => { drag = null; cv.style.cursor = 'grab'; };
  cv.onpointermove = e => {
    const r = cv.getBoundingClientRect(), k = v.W / r.width;
    if (drag) { v.cx = drag.cx - (e.clientX - drag.x) * k / v.scale; v.cz = drag.cz - (e.clientY - drag.y) * k / v.scale; bkRedraw(); }
    const [x, z] = [Math.floor(v.cx + ((e.clientX - r.left) * k - v.W / 2) / v.scale), Math.floor(v.cz + ((e.clientY - r.top) * k - v.H / 2) / v.scale)];
    const t = v.tiles.get((x >> 9) + ',' + (z >> 9)), o = ((z & 511) * 512) + (x & 511);
    const ow = v.claimAt && v.claimAt.get((x >> 4) + ',' + (z >> 4));
    $('#bk-xy').textContent = `x ${x}, z ${z}` + (t && t.blocks ? (t.blocks[o] ? ` · ${t.pal[t.blocks[o]].replace('minecraft:', '')} (y ${t.hts[o]})` : ' · sin generar') : '') + (ow ? ` · claim de ${ow.name}` : '');
  };
  cv.addEventListener('wheel', e => {
    e.preventDefault();
    const r = cv.getBoundingClientRect(), k = v.W / r.width, mx = (e.clientX - r.left) * k, mz = (e.clientY - r.top) * k;
    const wx = v.cx + (mx - v.W / 2) / v.scale, wz = v.cz + (mz - v.H / 2) / v.scale;
    v.scale = Math.max(0.0625, Math.min(8, v.scale * (e.deltaY < 0 ? 1.25 : 0.8)));
    v.cx = wx - (mx - v.W / 2) / v.scale; v.cz = wz - (mz - v.H / 2) / v.scale; bkRedraw();
  }, {passive: false});
  bkRedraw();
}
// Claims de Open Parties and Claims: cuadrados de 16x16 con el color de su dueño y, si se ve bien, su nombre
async function bkLoadClaims(v) {
  try {
    const d = await api(`/api/servers/${cur}/backups/claims?f=${encodeURIComponent(v.f)}`);
    if (bkV !== v || !d.available || !d.owners.length) return;
    v.claims = d.owners; v.claimAt = new Map();
    for (const o of v.claims) {
      const set = new Set(o.chunks.map(c => c[0] + ',' + c[1])); o.set = set;
      for (const k of set) v.claimAt.set(k, o);
      o.comps = [];  // grupos de chunks pegados: el nombre se pone en el centro de cada uno
      const seen = new Set();
      for (const k of set) {
        if (seen.has(k)) continue;
        const st = [k], pts = []; seen.add(k);
        while (st.length) { const c = st.pop(), [x, z] = c.split(',').map(Number); pts.push([x, z]);
          for (const n of [[x + 1, z], [x - 1, z], [x, z + 1], [x, z - 1]]) { const nk = n[0] + ',' + n[1]; if (set.has(nk) && !seen.has(nk)) { seen.add(nk); st.push(nk); } } }
        o.comps.push({n: pts.length, x: pts.reduce((a, p) => a + p[0], 0) / pts.length * 16 + 8, z: pts.reduce((a, p) => a + p[1], 0) / pts.length * 16 + 8});
      }
      o.comps.sort((a, b) => b.n - a.n);
    }
    $('#bk-claimsw').style.display = '';
    $('#bk-claimsleg').innerHTML = `<b>Claims</b> ` + v.claims.map((o, i) => `<a data-i="${i}" onclick="bkClaimGo(+this.dataset.i)" style="margin-right:12px;white-space:nowrap"><span style="display:inline-block;width:10px;height:10px;background:${esc(o.color)};border-radius:2px"></span> ${esc(o.name)} <span class="mut">(${o.chunks.length})</span></a>`).join('');
    bkRedraw();
  } catch (e) { /* sin OpenPAC o sin claims: no se dibuja nada */ }
}
function bkClaimGo(i) { const c = bkV && bkV.claims && bkV.claims[i].comps[0]; if (c) bkGo(c.x, c.z); }
function bkPaintClaims(v, g, sx, sz) {
  const s = v.scale, x0 = v.cx - v.W / 2 / s - 16, x1 = v.cx + v.W / 2 / s + 16, z0 = v.cz - v.H / 2 / s - 16, z1 = v.cz + v.H / 2 / s + 16;
  for (const o of v.claims) {
    // relleno: todos los chunks del dueño en un solo trazado, así no se ven costuras entre chunks vecinos
    const vis = o.chunks.filter(([cx, cz]) => cx * 16 >= x0 && cx * 16 <= x1 && cz * 16 >= z0 && cz * 16 <= z1);
    if (!vis.length) continue;
    g.fillStyle = o.color + '3a'; g.beginPath();
    for (const [cx, cz] of vis) g.rect(sx(cx * 16), sz(cz * 16), 16 * s, 16 * s);
    g.fill();
    // borde: solo en los lados donde el chunk de al lado no es del mismo dueño (como en el juego)
    if (s >= 0.25) {
      g.strokeStyle = o.color + 'b0'; g.lineWidth = s >= 1 ? 2 : 1; g.beginPath();
      for (const [cx, cz] of vis) {
        const l = sx(cx * 16), t = sz(cz * 16), r = l + 16 * s, b = t + 16 * s;
        if (!o.set.has((cx - 1) + ',' + cz)) { g.moveTo(l, t); g.lineTo(l, b); }
        if (!o.set.has((cx + 1) + ',' + cz)) { g.moveTo(r, t); g.lineTo(r, b); }
        if (!o.set.has(cx + ',' + (cz - 1))) { g.moveTo(l, t); g.lineTo(r, t); }
        if (!o.set.has(cx + ',' + (cz + 1))) { g.moveTo(l, b); g.lineTo(r, b); }
      }
      g.stroke();
    }
    if (s >= 0.3) for (const c of o.comps) {
      if (c.x < x0 || c.x > x1 || c.z < z0 || c.z > z1 || c.n * 256 * s * s < 900) continue;  // los claims diminutos no llevan nombre
      g.font = 'bold 12px sans-serif'; g.textAlign = 'center'; g.lineWidth = 3; g.strokeStyle = '#000'; g.strokeText(o.name, sx(c.x), sz(c.z)); g.fillStyle = '#fff'; g.fillText(o.name, sx(c.x), sz(c.z)); g.textAlign = 'start';
    }
  }
}
function bkZoom(f) { if (!bkV) return; bkV.scale = Math.max(0.0625, Math.min(8, bkV.scale * f)); bkRedraw(); }
function bkGo(x, z) { if (!bkV) return; bkV.cx = x; bkV.cz = z; bkV.scale = Math.max(bkV.scale, 2); bkRedraw(); }
function bkFit() {
  const v = bkV; if (!v) return;
  const rs = v.info.regions, x0 = Math.min(...rs.map(r => r[0])) * 512, x1 = (Math.max(...rs.map(r => r[0])) + 1) * 512, z0 = Math.min(...rs.map(r => r[1])) * 512, z1 = (Math.max(...rs.map(r => r[1])) + 1) * 512;
  v.scale = Math.max(0.0625, Math.min(8, Math.min(v.W / (x1 - x0), v.H / (z1 - z0)) * 0.95)); v.cx = (x0 + x1) / 2; v.cz = (z0 + z1) / 2; bkRedraw();
}
function bkLoadAll() {
  const v = bkV; if (!v) return;
  v.all = !v.all; $('#bk-all').textContent = v.all ? 'Parar' : 'Renderizar todo'; bkRedraw();
}
function bkRedraw() {
  const v = bkV; if (!v) return;
  cancelAnimationFrame(v.raf); v.raf = requestAnimationFrame(() => bkPaint(v));
}
function bkPaint(v) {
  const g = v.ctx, s = v.scale;
  g.fillStyle = '#181a1d'; g.fillRect(0, 0, v.W, v.H); g.imageSmoothingEnabled = s < 1;
  const sx = x => (x - v.cx) * s + v.W / 2, sz = z => (z - v.cz) * s + v.H / 2;
  const rx0 = Math.floor((v.cx - v.W / 2 / s) / 512), rx1 = Math.floor((v.cx + v.W / 2 / s) / 512), rz0 = Math.floor((v.cz - v.H / 2 / s) / 512), rz1 = Math.floor((v.cz + v.H / 2 / s) / 512);
  const want = [];
  for (let rz = rz0; rz <= rz1; rz++) for (let rx = rx0; rx <= rx1; rx++) {
    const k = rx + ',' + rz; if (!v.regs.has(k)) continue;
    const t = v.tiles.get(k);
    if (t && t.cv) g.drawImage(t.cv, sx(rx * 512), sz(rz * 512), 512 * s, 512 * s);
    else { g.fillStyle = '#23272c'; g.fillRect(sx(rx * 512), sz(rz * 512), 512 * s, 512 * s); if (!t) want.push([rx, rz, k]); }
    if (s >= 0.25) { g.strokeStyle = 'rgba(255,255,255,.12)'; g.strokeRect(sx(rx * 512) + .5, sz(rz * 512) + .5, 512 * s, 512 * s); }
  }
  if (v.claims && $('#bk-claimson') && $('#bk-claimson').checked) bkPaintClaims(v, g, sx, sz);
  // spawn y jugadores (última posición guardada en el backup)
  const dot = (x, z, col, label) => { const px = sx(x), pz = sz(z); g.beginPath(); g.arc(px, pz, 5, 0, 7); g.fillStyle = col; g.fill(); g.lineWidth = 2; g.strokeStyle = '#fff'; g.stroke();
    if (label) { g.font = '12px sans-serif'; g.lineWidth = 3; g.strokeStyle = '#000'; g.strokeText(label, px + 8, pz + 4); g.fillStyle = '#fff'; g.fillText(label, px + 8, pz + 4); } };
  dot(v.info.spawn[0], v.info.spawn[1], '#4aa3ff', 'spawn');
  for (const p of v.info.players) if (p.pos && p.pos.length === 3 && /overworld$/.test(p.dimension || 'overworld')) dot(p.pos[0], p.pos[2], '#ff4d4d', p.name);
  const all = v.info.regions.length, done = [...v.tiles.values()].filter(t => t.cv).length;
  $('#bk-st').textContent = `${done}/${all} regiones dibujadas${v.busy ? ' · cargando...' : ''}`;
  // cola: primero lo que se ve (las más cercanas al centro), luego, si se pidió, todo el resto
  want.sort((a, b) => Math.hypot(a[0] * 512 + 256 - v.cx, a[1] * 512 + 256 - v.cz) - Math.hypot(b[0] * 512 + 256 - v.cx, b[1] * 512 + 256 - v.cz));
  const todo = want.map(w => w.slice());
  if (v.all) for (const r of v.info.regions) if (!v.tiles.has(r.join(','))) todo.push([r[0], r[1], r.join(',')]);
  for (const [rx, rz, k] of todo) { if (v.busy >= 2) break; if (!v.tiles.has(k)) bkLoadTile(v, rx, rz, k); }
}
async function bkLoadTile(v, rx, rz, k) {
  v.tiles.set(k, {}); v.busy++;
  try {
    const d = await api(`/api/servers/${cur}/backups/maptile?f=${encodeURIComponent(v.f)}&rx=${rx}&rz=${rz}`);
    if (bkV !== v) return;
    const dec = b64 => { const bin = atob(b64), u = new Uint8Array(bin.length); for (let q = 0; q < bin.length; q++) u[q] = bin.charCodeAt(q); return u.buffer; };
    const blocks = new Uint16Array(dec(d.blocks)), hts = new Int16Array(dec(d.heights)), dep = d.depth ? new Uint8Array(dec(d.depth)) : new Uint8Array(blocks.length), cols = await Promise.all(d.palette.map(n => n ? bkBlockColor(n) : null));
    const water = d.palette.map(n => n === 'minecraft:water' || n === 'minecraft:bubble_column');
    const cv = document.createElement('canvas'); cv.width = cv.height = 512; const g = cv.getContext('2d'), img = g.createImageData(512, 512), px = img.data;
    const cl = (x, lo, hi) => Math.max(lo, Math.min(hi, x));
    for (let z = 0; z < 512; z++) for (let x = 0; x < 512; x++) {
      const o = z * 512 + x, bi = blocks[o], q = o * 4;
      if (!bi || !cols[bi]) continue;  // transparente: sin generar
      let c = cols[bi], sh = 1;
      if (water[bi]) {  // agua: más oscura cuanto más profunda, como en Xaero's
        const t = Math.min(1, dep[o] / 18); c = [52 + (26 - 52) * t, 76 + (40 - 76) * t, 118 + (76 - 118) * t];
      } else {  // pendientes: más claro al subir hacia el sur-este y más oscuro al bajar, con las curvas de nivel marcadas
        const h = hts[o], hn = z > 0 && blocks[o - 512] ? hts[o - 512] : h, hw = x > 0 && blocks[o - 1] ? hts[o - 1] : h;
        const dn = cl(h - hn, -3, 3), dw = cl(h - hw, -3, 3);
        sh = 1 + 0.045 * dn + 0.025 * dw; if (dn < 0 || dw < 0) sh *= 0.95;
        sh *= 1 + (((x * 73856093) ^ (z * 19349663)) & 15) / 15 * 0.04 - 0.02;  // el ligero grano de las texturas
        sh = cl(sh, 0.72, 1.18);
      }
      px[q] = Math.min(255, c[0] * sh); px[q + 1] = Math.min(255, c[1] * sh); px[q + 2] = Math.min(255, c[2] * sh); px[q + 3] = 255;
    }
    g.putImageData(img, 0, 0);
    v.tiles.set(k, {cv, blocks, hts, pal: d.palette});
  } catch (e) { if (bkV === v) v.tiles.set(k, {err: e.message}); }
  finally { v.busy--; if (bkV === v) bkRedraw(); }
}

// ---------- servidor «cerrado»
// ---------- Discord: un embed con el estado del servidor que el bot EDITA (no manda uno nuevo cada vez)
const DC_NAMES = {status:'Estado', players:'Jugadores', playerlist:'Lista de jugadores', tps:'TPS', mspt:'MSPT', cpu:'CPU', ram:'RAM', uptime:'Tiempo activo', version:'Versión', address:'IP / dirección', gamemode:'Modo de juego', difficulty:'Dificultad', world:'Mundo', motd:'MOTD'};
let dcT = null, dcView = '', dcLast = null;
function dcTs(s, f) {  // marcas <t:UNIX:formato> de Discord
  const d = new Date(s * 1000), L = (o) => d.toLocaleString(undefined, o);
  let r;
  if (f === 'R') {
    const diff = Math.round((d - Date.now()) / 1000), a = Math.abs(diff), rtf = new Intl.RelativeTimeFormat('es', {numeric: 'auto'});
    r = a < 60 ? rtf.format(diff, 'second') : a < 3600 ? rtf.format(Math.round(diff / 60), 'minute') : a < 86400 ? rtf.format(Math.round(diff / 3600), 'hour') : rtf.format(Math.round(diff / 86400), 'day');
  } else r = {t: L({timeStyle: 'short'}), T: L({timeStyle: 'medium'}), d: L({dateStyle: 'short'}), D: L({dateStyle: 'long'}), f: L({dateStyle: 'long', timeStyle: 'short'}), F: L({dateStyle: 'full', timeStyle: 'short'})}[f] || L({dateStyle: 'long', timeStyle: 'short'});
  return `<span class="dce-ts">${esc(r)}</span>`;
}
function dcInline(t) { return esc(t).replace(/&lt;t:(\d+)(?::([tTdDfFR]))?&gt;/g, (m, s, f) => dcTs(+s, f || 'f')).replace(/\*\*(.+?)\*\*/g, '<b>$1</b>').replace(/\*(.+?)\*/g, '<i>$1</i>').replace(/`(.+?)`/g, '<code>$1</code>'); }
function dcMd(t) {  // markdown mínimo de Discord: bloques ```, títulos #, negrita, cursiva, código
  return String(t).split(/(```[\s\S]*?```)/g).map(part => {
    const m = /^```\n?([\s\S]*?)\n?```$/.exec(part);
    if (m) return `<pre class="dce-code">${esc(m[1])}</pre>`;
    return part.split('\n').map(l => { const h = /^(#{1,3}) (.+)$/.exec(l); return h ? `<div class="dce-h${h[1].length}">${dcInline(h[2])}</div>` : dcInline(l); }).join('<br>').replace(/<\/div><br>/g, '</div>');
  }).join('').replace(/<br>(<pre)/g, '$1').replace(/(<\/pre>)<br>/g, '$1');  // Discord no deja línea en blanco alrededor de un bloque de código
}
function dcEmbedHtml(e) {
  const col = '#' + (e.color || 0).toString(16).padStart(6, '0');
  return `<div class="dce" style="border-left-color:${col}"><div class="dce-in"><div class="dce-main">
    ${e.title ? `<div class="dce-t">${dcMd(e.title)}</div>` : ''}${e.description ? `<div class="dce-d">${dcMd(e.description)}</div>` : ''}
    <div class="dce-f">${(e.fields || []).map(f => `<div class="${f.inline ? 'in' : ''}"><b>${dcMd(f.name)}</b><div>${dcMd(f.value)}</div></div>`).join('')}</div></div>
    ${e.thumbnail ? `<img class="dce-th" src="${esc(e.thumbnail.url)}" alt="">` : ''}</div>
    ${e.image ? `<img class="dce-im" src="${esc(e.image.url)}" alt="">` : ''}
    ${e.footer || e.timestamp ? `<div class="dce-ft">${esc((e.footer && e.footer.text) || '')}${e.footer && e.timestamp ? ' • ' : ''}${e.timestamp ? new Date(e.timestamp).toLocaleString() : ''}</div>` : ''}</div>`;
}
const DC_DIVS = ['━━━━━━━━━━━━━━━━━━━━━━━━', '──────────────────────────', '═══════════════════════', '▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬', '· · · · · · · · · · · · · ·', '✦ ✦ ✦ ✦ ✦ ✦ ✦ ✦', '⋆｡°✩ ━━━━━━━━ ✩°｡⋆'];
function dcRowHtml(f) {
  const custom = f.id.startsWith('custom'), div = f.id.startsWith('divider');
  const offBox = `<label class="mut" title="Si está marcado, este campo se sigue mostrando cuando el servidor está cerrado"><input type="checkbox" class="f-off" ${f.off ? 'checked' : ''}> visible cerrado</label>`;
  const arrows = `<span class="al"><button type="button" onclick="dcMove(this,-1)" title="Subir">↑</button><button type="button" onclick="dcMove(this,1)" title="Bajar">↓</button>${custom || div ? '<button type="button" onclick="dcDel(this)" title="Quitar">✕</button>' : ''}</span>`;
  if (div) return `<div class="prow dcf" data-id="${esc(f.id)}"><label style="width:200px">Divisor</label><div class="f" style="display:flex;gap:8px;flex-wrap:wrap;align-items:center">
    <input type="checkbox" class="f-on" ${f.on ? 'checked' : ''} title="Mostrar">
    <input type="text" class="f-value" value="${esc(f.value || DC_DIVS[0])}" style="width:260px" title="Dibujo del divisor (escribe el tuyo)">
    <label class="mut" title="Repite el dibujo hasta ocupar el ancho del embed (calculado por el texto más ancho). Si lo quitas, se usa la línea tal cual."><input type="checkbox" class="f-auto" ${f.auto !== false ? 'checked' : ''}> ancho automático</label>
    <select onchange="if(this.value){this.closest('.dcf').querySelector('.f-value').value=this.value;this.selectedIndex=0;dcPreviewSoon()}"><option value="">estilo…</option>${DC_DIVS.map(x => `<option value="${esc(x)}">${esc(x)}</option>`).join('')}</select>
    ${offBox}${arrows}</div></div>`;
  return `<div class="prow dcf" data-id="${esc(f.id)}"><label style="width:200px">${custom ? 'Campo personalizado' : esc(DC_NAMES[f.id] || f.id)}</label><div class="f" style="display:flex;gap:8px;flex-wrap:wrap;align-items:center">
    <input type="checkbox" class="f-on" ${f.on ? 'checked' : ''} title="Mostrar">
    <input type="text" class="f-label" value="${esc(f.label)}" placeholder="Título del campo" style="width:170px">
    ${custom ? `<input type="text" class="f-value" value="${esc(f.value || '')}" placeholder="Valor (admite {players}, {tps}...)" style="width:240px">` : ''}
    <label class="mut"><input type="checkbox" class="f-inline" ${f.inline ? 'checked' : ''}> en línea</label>
    ${offBox}${arrows}</div></div>`;
}
function dcMove(b, d) { const r = b.closest('.dcf'), o = d < 0 ? r.previousElementSibling : r.nextElementSibling; if (!o) return; d < 0 ? r.parentNode.insertBefore(r, o) : r.parentNode.insertBefore(o, r); dcPreviewSoon(); }
function dcDel(b) { b.closest('.dcf').remove(); dcPreviewSoon(); }
function dcNextId(prefix) { const used = [...document.querySelectorAll('.dcf')].map(r => r.dataset.id); let n = 1; while (used.includes(prefix + n)) n++; return prefix + n; }
function dcAdd() { $('#dc-fields').insertAdjacentHTML('beforeend', dcRowHtml({id: dcNextId('custom'), on: true, label: '', value: '', inline: true, off: false})); dcPreviewSoon(); }
function dcAddDiv() { $('#dc-fields').insertAdjacentHTML('beforeend', dcRowHtml({id: dcNextId('divider'), on: true, value: DC_DIVS[0], off: false, auto: true})); dcPreviewSoon(); }
const DC_FONT = '14px "gg sans", "Noto Sans", "Helvetica Neue", Helvetica, Arial, sans-serif';  // la tipografía de Discord
function dcMeasure(text) {  // ancho (px a 14 px) de cada carácter con la misma tipografía y los mismos tipos de reserva que Discord
  const ctx = dcMeasure.c || (dcMeasure.c = document.createElement('canvas').getContext('2d')); ctx.font = DC_FONT;
  return Object.fromEntries([...new Set([...text])].slice(0, 80).map(c => [c, +ctx.measureText(c).width.toFixed(2)]));
}
function dcCollect() {
  const v = id => $('#dc-' + id).value, c = id => $('#dc-' + id).checked;
  const cfg = {enabled: c('enabled'), mode: v('mode'), channel_id: v('channel_id'), interval: +v('interval') || 60,
    chat_relay: c('chat_relay'), chat_channel_id: v('chat_channel_id'), chat_format: v('chat_format'),
    chat_webhook_name: v('chat_webhook_name'), chat_avatar_mode: v('chat_avatar_mode'), chat_avatar: v('chat_avatar'),
    title: v('title'), description: v('description'), color_on: v('color_on'), color_off: v('color_off'), color_starting: v('color_starting'), color_stopping: v('color_stopping'),
    status_on: v('status_on'), status_off: v('status_off'), status_starting: v('status_starting'), status_stopping: v('status_stopping'),
    closed_text: v('closed_text'), closed_media: c('closed_media'), playerlist_style: v('playerlist_style'), playerlist_max: +v('playerlist_max') || 40,
    thumbnail_mode: v('thumbnail_mode'), thumbnail: v('thumbnail'), image: v('image'), footer: v('footer'), timestamp: c('timestamp'), address: v('address'),
    address_style: v('address_style'), uptime_style: v('uptime_style'), divider_scale: +v('divider_scale') || 100, divider_px: dcMeasure([...document.querySelectorAll('.dcf[data-id^=divider] .f-value')].map(i => i.value).join('')), offline_text: v('offline_text'), tps_command: v('tps_command'), webhook_name: v('webhook_name'), webhook_avatar_mode: v('webhook_avatar_mode'), webhook_avatar: v('webhook_avatar')};
  cfg.fields = [...document.querySelectorAll('.dcf')].map(r => ({id: r.dataset.id, on: r.querySelector('.f-on').checked, off: r.querySelector('.f-off').checked,
    label: r.querySelector('.f-label') ? r.querySelector('.f-label').value : '', inline: r.querySelector('.f-inline') ? r.querySelector('.f-inline').checked : false,
    ...(r.querySelector('.f-value') ? {value: r.querySelector('.f-value').value} : {}), ...(r.querySelector('.f-auto') ? {auto: r.querySelector('.f-auto').checked} : {})}));
  return cfg;
}
async function dcPreview() {
  if (!$('#dc-pv')) return;
  try {
    const r = await api(`/api/servers/${cur}/discord/preview`, {method:'POST', headers:J, body:JSON.stringify({cfg: dcCollect(), as: dcView})});
    if (!$('#dc-pv')) return;
    $('#dc-pv').innerHTML = dcEmbedHtml(r.embed);
    $('#dc-pvn').textContent = (r.rcon_error && !dcView ? 'RCON: ' + r.rcon_error + ' (TPS y lista de jugadores no disponibles). ' : '') +
      (!r.has_icon && $('#dc-thumbnail_mode').value === 'server' ? 'No hay server-icon.png en la carpeta del servidor: no se mostrará miniatura. ' : '') +
      (r.view === 'off' ? 'Así se ve con el servidor cerrado (solo salen los campos marcados «visible cerrado»).' : '');
  } catch (e) { if ($('#dc-pv')) $('#dc-pv').innerHTML = `<span class="err">${esc(e.message)}</span>`; }
}
const DC_DEPS = [  // [id del campo, cuándo tiene sentido enseñarlo]: se esconde lo que no aplica con la configuración actual
  ['token', f => f.mode === 'bot'], ['channel_id', f => f.mode === 'bot'], ['chat_channel_id', f => f.mode === 'bot'], ['chat_webhook', f => f.mode === 'webhook'], ['chat_webhook_name', f => f.mode === 'webhook'], ['chat_avatar_mode', f => f.mode === 'webhook'], ['chat_avatar', f => f.mode === 'webhook' && f.chat_avatar_mode === 'url'],
  ['webhook', f => f.mode === 'webhook'], ['webhook_name', f => f.mode === 'webhook'], ['webhook_avatar_mode', f => f.mode === 'webhook'], ['webhook_avatar', f => f.mode === 'webhook' && f.webhook_avatar_mode === 'url'],
  ['thumbnail', f => f.thumbnail_mode === 'url'], ['closed_media', f => f.thumbnail_mode !== 'none' || !!f.image.trim()],
  ['playerlist_style', f => dcOn(f, 'playerlist')], ['tps_command', f => dcOn(f, 'tps') || dcOn(f, 'mspt') || dcUses(f, 'tps') || dcUses(f, 'mspt')],
  ['divider_scale', f => f.fields.some(x => x.id.startsWith('divider') && x.on && x.auto)], ['calbtn', f => f.fields.some(x => x.id.startsWith('divider') && x.on && x.auto)],
  ['uptime_style', f => dcOn(f, 'uptime')],
  ['address', f => dcOn(f, 'address') || dcUses(f, 'address')], ['address_style', f => dcOn(f, 'address') && !!f.address.trim()],
];
const dcOn = (f, id) => !!(f.fields.find(x => x.id === id) || {}).on;
const dcUses = (f, name) => { const re = new RegExp('\\{' + name + '\\}'); return [f.title, f.description, f.footer, f.closed_text, ...f.fields.map(x => x.value || '')].some(t => re.test(t || '')); };
function dcDeps() {
  const f = dcCollect();
  DC_DEPS.forEach(([id, ok]) => { const el = $('#dc-' + id), row = el && el.closest('.prow'); if (row) row.style.display = ok(f) ? '' : 'none'; });
}
function dcPreviewSoon() { clearTimeout(dcT); dcT = setTimeout(dcPreview, 500); }
function dcSetView(v) { dcView = v; document.querySelectorAll('.dcview a').forEach(a => a.classList.toggle('on', a.dataset.v === v)); dcPreview(); }
function dcInsertVar(name) {
  const t = '{' + name + '}', i = dcLast;
  if (i && document.body.contains(i)) { const a = i.selectionStart ?? i.value.length, b = i.selectionEnd ?? a; i.value = i.value.slice(0, a) + t + i.value.slice(b); i.focus(); i.setSelectionRange(a + t.length, a + t.length); dcPreviewSoon(); }
  else if (navigator.clipboard) navigator.clipboard.writeText(t).then(() => alert(t + ' copiado: pégalo donde quieras'));
}
async function dcSave(quiet) {
  const body = {cfg: dcCollect(), token: $('#dc-token').value, webhook_url: $('#dc-webhook').value, clear_token: $('#dc-clrtok') && $('#dc-clrtok').checked,
    chat_webhook_url: $('#dc-chat_webhook').value, clear_chat_webhook: $('#dc-clrchook') && $('#dc-clrchook').checked};
  await api(`/api/servers/${cur}/discord`, {method:'PUT', headers:J, body:JSON.stringify(body)});
  if (!quiet) { alert('Guardado'); tabDiscord(); }
}
async function dcChatTest() {
  try { await dcSave(true); const r = await api(`/api/servers/${cur}/discord/chat-test`, {method: 'POST', headers: {'Content-Type': 'application/json'}, body: JSON.stringify({confirm: true})}); alert('Mensaje de prueba enviado a Discord (' + r.message + ')'); dcChatLog(); }
  catch (e) { alert('No se pudo enviar: ' + e.message); }
}
async function dcChatLog() {
  const el = $('#dc-chatlog'); if (!el) return;
  try {
    const d = await api(`/api/servers/${cur}/discord/chat-log`);
    el.innerHTML = d.entries.length ? d.entries.map(e => `<div style="margin:2px 0"><span class="mut">${new Date(e.t * 1000).toLocaleString()}</span> · <b>${esc(e.source)}</b> · ${e.ok ? 'ok' : '<span class="err">' + esc(e.detail) + '</span>'} · ${esc(e.msg)}${e.origin ? ` <span class="mut">(${esc(e.origin)})</span>` : ''}</div>`).join('') : '<span class="mut">Todavía no se ha enviado nada.</span>';
  } catch (e) { el.textContent = e.message; }
}
async function dcSend(isNew) {
  if (isNew && !confirm('¿Borrar el mensaje actual y crear uno nuevo? (cambiará su posición en el canal)')) return;
  await dcSave(true);
  const b = $('#dc-st'); b.textContent = 'Enviando...'; b.className = 'mut';
  try { const r = await api(`/api/servers/${cur}/discord/send`, {method:'POST', headers:J, body:JSON.stringify({new: !!isNew})}); alert(r.message); }
  catch (e) { alert('Error: ' + e.message); }
  tabDiscord();
}
// calibración: el bot manda un mensaje de prueba y se elige la última línea que cabe sin partirse; de ahí sale el ancho real en Discord
let dcCalPieces = [];
async function dcCalStart() {
  const box = $('#dc-cal'); box.innerHTML = '<p class="mut">Enviando el mensaje de prueba a Discord...</p>';
  try {
    await dcSave(true);
    const r = await api(`/api/servers/${cur}/discord/calibrate`, {method: 'POST', headers: J, body: JSON.stringify({cfg: dcCollect()})});
    dcCalPieces = r.pieces;
    box.innerHTML = `<p style="margin:8px 0">Te he mandado un mensaje de prueba al canal de Discord. Mira cuál es la <b>última</b> (la más larga) de las líneas de cada símbolo que cabe en <b>una sola línea</b>, sin partirse, y elígela:</p>` +
      r.pieces.map((p, i) => `<div style="margin:4px 0"><b>${i + 1}</b> = <code>${esc(p.label)}</code> → <select id="dc-cal${i}"><option value="-1">ni la más corta cabe</option>${p.letters.map((l, k) => `<option value="${k}" ${k === 3 ? 'selected' : ''}>${i + 1}${l}</option>`).join('')}</select></div>`).join('') +
      `<div class="bar" style="margin-top:8px"><button type="button" onclick="dcCalApply()">Guardar calibración</button><button type="button" class="red" onclick="dcCalCancel()">Cancelar y borrar la prueba</button></div>`;
  } catch (e) { box.innerHTML = `<p class="err">${esc(e.message)}</p>`; }
}
async function dcCalApply() {
  const choices = {}; dcCalPieces.forEach((p, i) => choices[p.key] = +$('#dc-cal' + i).value);
  try {
    const r = await api(`/api/servers/${cur}/discord/calibrate/apply`, {method: 'POST', headers: J, body: JSON.stringify({choices})});
    $('#dc-cal').innerHTML = `<p class="mut">Calibrado (el mensaje de prueba se ha borrado). ${Object.entries(r.saved).map(([k, v]) => esc(k.replace(/\u00a0/g, '␣')) + ' = ' + v + ' px').join(' · ')}${r.notes.length ? '<br>' + r.notes.map(esc).join('<br>') : ''}</p>`;
    dcPreview();
  } catch (e) { alert(e.message); }
}
async function dcCalCancel() { try { await api(`/api/servers/${cur}/discord/calibrate`, {method: 'DELETE'}); } catch {} $('#dc-cal').innerHTML = ''; }
async function tabDiscord() {
  const d = await api(`/api/servers/${cur}/discord`), c = d.cfg; dcView = ''; dcLast = null;
  const t = (id, label, val, ph = '', w = 360) => `<div class="prow"><label>${label}</label><div class="f"><input type="text" id="dc-${id}" value="${esc(val)}" placeholder="${esc(ph)}" style="width:${w}px;max-width:100%"></div></div>`;
  const ck = (id, label, on) => `<div class="prow"><label>${label}</label><div class="f"><input type="checkbox" id="dc-${id}" ${on ? 'checked' : ''}></div></div>`;
  const col = (id, label, val) => `<div class="prow"><label>${label}</label><div class="f"><input type="color" id="dc-${id}" value="${esc(val)}"></div></div>`;
  const sel = (id, label, val, opts) => `<div class="prow"><label>${label}</label><div class="f"><select id="dc-${id}">${opts.map(([v, n]) => `<option value="${v}" ${val === v ? 'selected' : ''}>${esc(n)}</option>`).join('')}</select></div></div>`;
  $('#tab').innerHTML = `<div class="split dcs"><div class="rr">
    <p class="mut" style="margin-top:0">Un embed en Discord con el estado del servidor. El bot <b>edita siempre el mismo mensaje</b> (si lo borras, crea otro). Se actualiza cada cierto tiempo y al momento si el servidor se enciende/apaga o entra o sale alguien.</p>
    <div id="dc-st" class="${d.last_error ? 'err' : 'mut'}">${d.last_error ? 'Último error: ' + esc(d.last_error) : d.last_ok ? 'Última actualización correcta: ' + new Date(d.last_ok * 1000).toLocaleString() : 'Aún no se ha enviado nada.'}${d.message_id ? ' · mensaje ' + esc(d.message_id) : ''}</div>
    <h4>Conexión</h4>
    ${ck('enabled', 'Activado', c.enabled)}
    ${sel('mode', 'Modo', c.mode, [['bot', 'Bot (token + canal)'], ['webhook', 'Webhook del canal']])}
    <div class="prow"><label>Token del bot<small>Discord Developer Portal → tu aplicación → Bot. No se muestra una vez guardado. Invita al bot con permisos de ver canal, enviar mensajes e insertar enlaces.</small></label><div class="f"><input type="text" id="dc-token" autocomplete="off" placeholder="${d.token_set ? '•••••• guardado (déjalo vacío para conservarlo)' : 'pega aquí el token'}" style="width:360px;max-width:100%">${d.token_set ? ' <label class="mut"><input type="checkbox" id="dc-clrtok"> borrar</label>' : ''}</div></div>
    ${t('channel_id', 'ID del canal<small>Activa el modo desarrollador en Discord → clic derecho en el canal → Copiar ID</small>', c.channel_id, '123456789012345678', 240)}
    <div class="prow"><label>URL del webhook<small>Solo en modo webhook (Ajustes del canal → Integraciones). No se muestra una vez guardada.</small></label><div class="f"><input type="text" id="dc-webhook" autocomplete="off" placeholder="${d.webhook_set ? '•••••• guardada (déjalo vacío para conservarla)' : 'https://discord.com/api/webhooks/...'}" style="width:360px;max-width:100%"></div></div>
    ${t('webhook_name', 'Nombre del webhook', c.webhook_name, 'solo modo webhook', 240)}
    ${sel('webhook_avatar_mode', 'Avatar del webhook<small>«Icono del servidor» lo pone como avatar del webhook (server-icon.png) y se actualiza solo si lo cambias; el mensaje se recrea una vez para que lo use.</small>', c.webhook_avatar_mode, [['server', 'Icono del servidor (automático)'], ['url', 'URL de una imagen'], ['none', 'El del webhook tal cual']])}
    ${t('webhook_avatar', 'URL del avatar', c.webhook_avatar, 'https://...')}
    <div class="prow"><label>Actualizar cada (segundos)<small>Mínimo 15. Cada actualización con TPS o lista de jugadores abre una conexión RCON.</small></label><div class="f"><input type="number" id="dc-interval" min="15" max="3600" value="${c.interval}" style="width:100px"></div></div>
    <h4>Chat</h4>
    <p class="mut" style="margin:0 0 6px">Lo que el panel difunde con <code>tellraw</code> y no pasa por el chat del juego: el <b>say</b> de la consola y los <b>avisos de la cuenta atrás</b> al apagar o reiniciar (los manda <code>mc-stop.sh</code> con <code>mc-discord</code>). Usa el mismo bot o webhook de arriba.</p>
    ${ck('chat_relay', 'Enviar el say y la cuenta atrás al chat de Discord', c.chat_relay)}
    ${t('chat_channel_id', 'ID del canal de chat<small>Vacío = el mismo canal del estado. Pon aquí el canal donde el mod de Discord ↔ Minecraft pone el chat.</small>', c.chat_channel_id, '123456789012345678', 240)}
    <div class="prow"><label>URL del webhook del chat<small>Solo en modo webhook; vacía = el mismo webhook del estado. No se muestra una vez guardada.</small></label><div class="f"><input type="text" id="dc-chat_webhook" autocomplete="off" placeholder="${d.chat_webhook_set ? '•••••• guardada (déjalo vacío para conservarla)' : 'https://discord.com/api/webhooks/...'}" style="width:360px;max-width:100%">${d.chat_webhook_set ? ' <label class="mut"><input type="checkbox" id="dc-clrchook"> borrar</label>' : ''}</div></div>
    ${t('chat_format', 'Formato del mensaje<small>Puedes usar {tag} (la etiqueta del say, p. ej. [server]), {message} y {server}. Admite markdown de Discord.</small>', c.chat_format, '📢 **{tag}** {message}', 300)}
    ${t('chat_webhook_name', 'Nombre del webhook del chat<small>Distinto del nombre del estado. Admite {server}. Solo modo webhook (con un bot, el chat sale con el nombre y avatar del bot).</small>', c.chat_webhook_name, '{server} · chat', 240)}
    ${sel('chat_avatar_mode', 'Avatar del webhook del chat<small>«Icono del servidor» pone server-icon.png como avatar de este webhook (la primera vez que envía algo).</small>', c.chat_avatar_mode, [['server', 'Icono del servidor (automático)'], ['url', 'URL de una imagen'], ['none', 'El del webhook tal cual']])}
    ${t('chat_avatar', 'URL del avatar del chat', c.chat_avatar, 'https://...')}
    <div class="prow"><label>Probar<small>Guarda los ajustes y manda un mensaje de prueba.</small></label><div class="f"><button type="button" onclick="dcChatTest()">Enviar mensaje de prueba</button></div></div>
    <div class="prow"><label>Últimos envíos al chat<small>Qué salió, cuándo y desde dónde (consola, botón o cuenta atrás).</small></label><div class="f"><div id="dc-chatlog" style="font-size:12px"></div></div></div>
    <h4>Aspecto (servidor encendido)</h4>
    ${t('title', 'Título', c.title, '{server}')}
    <div class="prow"><label>Descripción</label><div class="f"><textarea id="dc-description" class="mini" style="max-width:420px">${esc(c.description)}</textarea></div></div>
    ${col('color_on', 'Color (encendido)', c.color_on)}${col('color_starting', 'Color (iniciando)', c.color_starting)}${col('color_stopping', 'Color (cerrando)', c.color_stopping)}${col('color_off', 'Color (apagado)', c.color_off)}
    ${t('status_on', 'Texto «encendido»', c.status_on, '', 240)}${t('status_starting', 'Texto «iniciando»', c.status_starting, '', 240)}${t('status_stopping', 'Texto «cerrando»<small>Sale mientras el servidor se cierra: la cuenta atrás de avisos y el apagado</small>', c.status_stopping, '', 240)}${t('status_off', 'Texto «apagado»', c.status_off, '', 240)}
    <div class="prow"><label>Miniatura<small>«Icono del servidor» sube el server-icon.png de la carpeta del servidor (64×64) y se actualiza solo si lo cambias.</small></label><div class="f"><select id="dc-thumbnail_mode"><option value="server" ${c.thumbnail_mode === 'server' ? 'selected' : ''}>Icono del servidor</option><option value="url" ${c.thumbnail_mode === 'url' ? 'selected' : ''}>URL de una imagen</option><option value="none" ${c.thumbnail_mode === 'none' ? 'selected' : ''}>Ninguna</option></select></div></div>
    ${t('thumbnail', 'URL de la miniatura<small>Solo si eliges «URL de una imagen»</small>', c.thumbnail, 'https://...')}${t('image', 'Imagen grande (URL)', c.image, 'https://...')}
    ${t('footer', 'Pie<small>Aquí no funcionan {updated} ni {next_update} (Discord no pinta ahí las horas dinámicas): usa {updated_text}</small>', c.footer, 'MC Panel')}${ck('timestamp', 'Mostrar hora de la actualización', c.timestamp)}
    ${t('address', 'IP / dirección a mostrar', c.address, 'mc.midominio.com', 240)}
    ${sel('uptime_style', 'Tiempo activo<small>«Relativo» y «fecha» son marcas de tiempo de Discord: salen en la hora de quien mira y el «hace X horas» se refresca solo sin que el bot edite el mensaje.</small>', c.uptime_style, [['relative', 'Relativo: «hace 3 horas»'], ['date', 'Fecha y hora de encendido'], ['text', 'Duración en texto: 3h 20m']])}
    ${sel('address_style', 'La IP en el embed<small>Un bloque de código se copia fácil con un clic (Discord pone un botón de copiar al pasar el ratón en escritorio)</small>', c.address_style, [['block', 'Bloque de código'], ['inline', 'Código en línea'], ['text', 'Texto normal']])}${t('offline_text', 'Texto de los datos con el servidor apagado', c.offline_text, '—', 120)}
    ${t('tps_command', 'Comando de TPS<small>Vacío = automático (forge tps, neoforge tps, tps, tick query). Fabric solo tiene TPS con un mod como Carpet.</small>', c.tps_command, 'auto', 200)}
    <h4>Servidor cerrado</h4>
    <p class="mut" style="margin-top:0">Con el servidor apagado el embed se queda con el título, este texto y solo los campos marcados «visible cerrado» (abajo). Usa <code># texto</code> para que salga en grande.</p>
    <div class="prow"><label>Texto cuando está cerrado</label><div class="f"><textarea id="dc-closed_text" class="mini" style="max-width:420px">${esc(c.closed_text)}</textarea></div></div>
    ${ck('closed_media', 'Mantener miniatura e imagen cuando está cerrado', c.closed_media)}
    <h4>Campos (marca, renombra y ordena)</h4>
    <div class="prow"><label>Lista de conectados<small>Si crece mucho, deja «Conectados» al final y sin «en línea». En columnas ocupa menos y los nombres con _ no se rompen.</small></label><div class="f" style="display:flex;gap:8px;flex-wrap:wrap;align-items:center"><select id="dc-playerlist_style"><option value="columns" ${c.playerlist_style === 'columns' ? 'selected' : ''}>En columnas (bloque de código)</option><option value="lines" ${c.playerlist_style === 'lines' ? 'selected' : ''}>Uno por línea</option><option value="inline" ${c.playerlist_style === 'inline' ? 'selected' : ''}>Separados por comas</option></select><label class="mut">máx. <input type="number" id="dc-playerlist_max" min="1" max="100" value="${c.playerlist_max}" style="width:70px"> nombres</label></div></div>
    <div id="dc-fields">${c.fields.map(dcRowHtml).join('')}</div>
    <div class="bar" style="margin-top:6px"><button type="button" onclick="dcAdd()">+ Campo personalizado</button><button type="button" onclick="dcAddDiv()">+ Divisor</button></div>
    <div class="prow"><label>Calibrar con Discord<small>Cada símbolo mide distinto según la tipografía de quien lo mira, y el único que cuenta es Discord. El bot manda un mensaje de prueba con líneas de distinta longitud y tú eliges la última que no se parte: de ahí sale el ancho real (se guarda y se usa siempre).</small></label><div class="f"><button type="button" id="dc-calbtn" onclick="dcCalStart()">Calibrar los divisores con Discord</button> <span class="mut" id="dc-calinfo">${Object.keys(d.glyph_px || {}).length ? 'Calibrado: ' + Object.entries(d.glyph_px).map(([k, v]) => esc(k.replace(/\u00a0/g, '␣')) + ' = ' + v + ' px').join(' · ') : 'Sin calibrar: usa los anchos medidos en tu navegador.'}</span><div id="dc-cal"></div></div></div>
    <div class="prow"><label>Ajuste del ancho de los divisores<small>El panel mide cada símbolo con la tipografía de Discord y estima el ancho del embed (sin la columna de la miniatura). Si aun así en Discord el divisor se pasa y baja de línea, baja este porcentaje; si se queda corto, súbelo.</small></label><div class="f"><input type="number" id="dc-divider_scale" min="30" max="300" value="${c.divider_scale}" style="width:90px"> %</div></div>
    <div class="bar" style="margin-top:14px"><button type="button" onclick="dcSave()">Guardar</button><button type="button" onclick="dcSend(false)">Guardar y actualizar ahora</button><button type="button" class="red" onclick="dcSend(true)">Recrear mensaje</button></div>
  </div>
  <div class="rr dcpv"><h4 style="margin-top:0">Vista previa <a onclick="dcPreview()">actualizar</a></h4>
    <div class="dcview mut">Ver como: <a class="on" data-v="" onclick="dcSetView('')">estado actual</a> · <a data-v="off" onclick="dcSetView('off')">cerrado</a> · <a data-v="starting" onclick="dcSetView('starting')">iniciando</a> · <a data-v="stopping" onclick="dcSetView('stopping')">cerrando</a></div>
    <div id="dc-pv" class="mut">Cargando...</div><div id="dc-pvn" class="mut" style="margin-top:6px;font-size:12px"></div></div>
  <div class="rr dcvc"><h4 style="margin-top:0">Variables para los textos</h4>
    <p class="mut" style="margin:0 0 6px;font-size:12px">Haz clic en una variable para insertarla donde tengas el cursor (título, descripción, pie, texto cerrado o valor de un campo personalizado).</p>
    <table class="dcvars">${d.placeholders.map(p => `<tr onclick="dcInsertVar('${p.name}')" title="Insertar {${p.name}}"><td><code>{${p.name}}</code></td><td>${esc(p.desc)}</td></tr>`).join('')}</table></div></div>`;
  const form = document.querySelector('.dcs > .rr');
  form.addEventListener('input', dcPreviewSoon); form.addEventListener('change', dcPreviewSoon);
  form.addEventListener('input', dcDeps); form.addEventListener('change', dcDeps); dcDeps(); dcChatLog();
  form.addEventListener('focusin', e => { if (e.target.matches('input[type=text], textarea')) dcLast = e.target; });
  dcPreview();
}

async function tabFake() {
  const f = await api(`/api/servers/${cur}/fake`);
  $('#tab').innerHTML = `<p>Cuando el servidor está apagado, el panel escucha en el puerto <b>${esc(f.port)}</b> y muestra este mensaje en la lista de servidores de Minecraft. Estado: <b>${f.running ? 'activo ahora mismo' : 'inactivo (servidor encendido o desactivado)'}</b>.</p>
    ${f.error ? `<p class="err">${esc(f.error)}</p>` : ''}
    <label><input type="checkbox" id="f-en" ${f.enabled ? 'checked' : ''}> Activado</label>
    <h4>MOTD (lista de servidores)</h4><div id="f-motd"></div>
    <h4>Texto de conexión y jugadores</h4>
    <div class="bar"><input type="text" id="f-st" value="${esc(f.status)}" style="width:260px"><span class="mut">Sustituye al «0/20» y marca la conexión como no disponible. Admite códigos § (por defecto §cOffline).</span></div>
    <h4>Mensaje al intentar entrar</h4><div id="f-kick"></div>
    <div class="bar" style="margin-top:10px"><button id="f-save">Guardar</button></div>
    <h4>Diagnóstico</h4><div id="f-diag" class="mut" style="line-height:1.6"></div>
    <div class="bar" style="margin-top:6px"><button id="f-open">Abrir cartel ahora</button><button id="f-close">Liberar puerto (120 s)</button><button id="f-ref">Actualizar</button></div>`;
  const icon = `/api/servers/${encodeURIComponent(cur)}/fs/download?path=server-icon.png`;
  const m = motdEditor($('#f-motd'), f.motd, {offline: true, icon, status: () => $('#f-st').value}), k = motdEditor($('#f-kick'), f.kick, {mode: 'screen'});
  $('#f-st').oninput = () => m.redraw();
  $('#f-ref').onclick = fakeDiag;
  $('#f-open').onclick = async () => { await api(`/api/servers/${cur}/fake/open`, {method:'POST'}); fakeDiag(); };
  $('#f-close').onclick = async () => { await api(`/api/servers/${cur}/fake/release?hold=120`, {method:'POST'}); fakeDiag(); };
  fakeDiag();
  $('#f-save').onclick = async () => {
    await api(`/api/servers/${cur}/fake`, {method:'PUT', headers:J, body:JSON.stringify({enabled:$('#f-en').checked, motd:m.get(), kick:k.get(), status:$('#f-st').value})});
    alert('Guardado'); tabFake();
  };
}

async function fakeDiag() {
  const d = await api(`/api/servers/${cur}/fake/diag`), el = $('#f-diag'); if (!el) return;
  el.innerHTML = `Unidad: <b>${esc(d.unit)}</b> (${esc(d.state)}) · procesos java en la carpeta: <b>${d.java.length ? d.java.join(', ') : 'ninguno'}</b><br>
    Puerto <b>${d.port}</b> en uso por: <b>${esc(d.owner)}</b> · cartel ${d.running ? 'abierto' : 'cerrado'}${d.hold ? ' · en pausa ' + d.hold + ' s' : ''}
    ${d.loaded ? '' : '<br><span class="err">systemd no encuentra la unidad ' + esc(d.unit) + ': este servidor no tendrá cartel (usa «units» en config.json si se llama distinto)</span>'}
    ${d.shares_port.length ? '<br><span class="err">Comparte el puerto ' + d.port + ' con: ' + esc(d.shares_port.join(', ')) + '</span> · cartel abierto por: <b>' + esc(d.fake_owner || 'nadie') + '</b>' : ''}
    ${d.error ? `<br><span class="err">${esc(d.error)}</span>` : ''}<br>Config guardada en: ${esc(d.data_dir)}`;
}

// ---------- versión instalada y aviso de actualizaciones (compara con GitHub; el botón lanza mcpanel-update)
let updInfo = null;
async function loadVersion() {
  try { const v = await api('/api/version'); $('#ver').textContent = v.version ? 'v' + v.version.slice(0, 7) : 'versión ?'; } catch {}
}
async function checkUpdate(manual) {
  try {
    const d = await api('/api/update/check' + (manual ? '?force=1' : ''));
    updInfo = d;
    if (d.available) { if (manual || localStorage.getItem('mcp-upd-skip') !== d.latest) showUpdate(d); }
    else if (manual) alert(d.error ? 'No pude consultar GitHub: ' + d.error : (d.reason || 'Ya tienes la última versión.'));
  } catch (e) { if (manual) alert('Error: ' + e.message); }
}
function closeUpdate() { const o = $('#upd'); if (o) o.remove(); }
function skipUpdate() { if (updInfo) localStorage.setItem('mcp-upd-skip', updInfo.latest); closeUpdate(); }
function showUpdate(d) {
  closeUpdate();
  const notes = d.notes.map(n => `<div class="upd-n"><b>${esc(n.title)}</b> <span class="mut">${esc(n.sha)} · ${new Date(n.date).toLocaleDateString()}</span>${n.body ? `<div class="upd-b">${esc(n.body)}</div>` : ''}</div>`).join('');
  document.body.insertAdjacentHTML('beforeend', `<div id="upd" class="ovl"><div class="upd-box">
    <h3 style="margin:0 0 4px">Actualización disponible</h3>
    <div class="mut">${esc(d.current.slice(0, 7))} → ${esc(d.latest.slice(0, 7))} · ${d.behind} cambio${d.behind === 1 ? '' : 's'}</div>
    <h4 style="margin:12px 0 4px">Notas de la actualización</h4><div class="upd-notes">${notes}</div>
    <pre id="upd-log" class="upd-log" hidden></pre>
    <div class="bar" style="margin-top:12px">${d.updater ? '<button id="upd-go" onclick="applyUpdate()">Actualizar ahora</button>' : ''}<button id="upd-later" onclick="skipUpdate()">Más tarde</button></div>
    ${d.updater ? '<p class="mut" style="font-size:12px;margin-bottom:0">Descarga el último commit y ejecuta update.sh. El panel se reinicia un momento (los servidores de Minecraft no se tocan).</p>'
      : '<p class="mut" style="margin-bottom:0">El actualizador aún no está instalado: en el portátil, desde tu clon, ejecuta <code>git pull &amp;&amp; sudo ./update.sh</code> (solo esta vez; después te saldrá el botón).</p>'}
  </div></div>`);
}
async function applyUpdate() {
  const go = $('#upd-go'), log = $('#upd-log'); go.disabled = true; go.textContent = 'Actualizando...'; $('#upd-later').hidden = true; log.hidden = false; log.textContent = 'Lanzando el actualizador...';
  const fail = msg => { log.textContent += '\n' + msg; go.disabled = false; go.textContent = 'Reintentar'; $('#upd-later').hidden = false; };
  try { await api('/api/update/apply', {method: 'POST'}); } catch (e) { return fail('Error: ' + e.message); }
  const t0 = Date.now(), target = updInfo.latest;
  const poll = async () => {
    try {
      const s = await api('/api/update/status');
      if (s.log) { log.textContent = s.log; log.scrollTop = log.scrollHeight; }
      if (s.version === target) { log.textContent += '\nListo. Recargando...'; setTimeout(() => location.reload(), 1200); return; }
      if (/ERROR/.test(s.log || '')) return fail('La actualización ha fallado: revisa el registro de arriba.');
    } catch { /* el panel se está reiniciando */ }
    if (Date.now() - t0 > 240000) return fail('Tarda demasiado: en el servidor mira «journalctl -u mcpanel-update».');
    setTimeout(poll, 2000);
  };
  setTimeout(poll, 2500);
}

route();
loadVersion();
setTimeout(checkUpdate, 1500);
setInterval(checkUpdate, 30 * 60 * 1000);
