// pestaña Consola: logs en vivo, historial y autocompletado de comandos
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
