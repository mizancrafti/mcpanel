// pestaña Jugadores: inventario, ender chest, Curios y mochilas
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
