// pestaña Backups: lista, previsualizar, mapa del mundo, claims de OpenPAC, revertir y BlueMap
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
