// estado, utilidades, rutas (/<servidor>/<pestaña>/), render de la página y botones de encender/apagar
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
