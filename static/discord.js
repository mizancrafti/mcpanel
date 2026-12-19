// pestaña Status Discord: embed de estado, chat y calibración
// ---------- Discord: un embed con el estado del servidor que el bot EDITA (no manda uno nuevo cada vez)
const DC_NAMES = {status:'Estado', players:'Jugadores', playerlist:'Lista de jugadores', tps:'TPS', mspt:'MSPT', cpu:'CPU', ram:'RAM', uptime:'Tiempo activo', version:'Versión', address:'IP / dirección', gamemode:'Modo de juego', difficulty:'Dificultad', world:'Mundo', motd:'MOTD', lastjoin:'Última conexión', peak24:'Pico 24 h'};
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
  if (!$('#dc-pv') || !$('#dc-enabled').checked) return;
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
  // «Conexión» (modo, token, canal, webhook) la usan el estado y el chat: se enseña si cualquiera de los dos está activado
  ['mode', f => f.enabled || f.chat_relay], ['token', f => (f.enabled || f.chat_relay) && f.mode === 'bot'], ['channel_id', f => (f.enabled || f.chat_relay) && f.mode === 'bot'],
  ['webhook', f => (f.enabled || f.chat_relay) && f.mode === 'webhook'],
  // lo del chat solo si está activado
  ['chat_channel_id', f => f.chat_relay && f.mode === 'bot'], ['chat_webhook', f => f.chat_relay && f.mode === 'webhook'], ['chat_format', f => f.chat_relay],
  ['chat_webhook_name', f => f.chat_relay && f.mode === 'webhook'], ['chat_avatar_mode', f => f.chat_relay && f.mode === 'webhook'],
  ['chat_avatar', f => f.chat_relay && f.mode === 'webhook' && f.chat_avatar_mode === 'url'], ['chattest', f => f.chat_relay], ['chatlog', f => f.chat_relay],
  // identidad del webhook y ritmo del estado: solo con el estado activado
  ['interval', f => f.enabled], ['webhook_name', f => f.enabled && f.mode === 'webhook'], ['webhook_avatar_mode', f => f.enabled && f.mode === 'webhook'],
  ['webhook_avatar', f => f.enabled && f.mode === 'webhook' && f.webhook_avatar_mode === 'url'],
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
  // bloques enteros: con la conexión («Activado») apagada se esconde todo lo del estado en Discord y queda solo lo del chat
  document.querySelectorAll('[data-dcw="enabled"]').forEach(el => { el.style.display = f.enabled ? '' : 'none'; });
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
    <div id="dc-st" data-dcw="enabled" class="${d.last_error ? 'err' : 'mut'}">${d.last_error ? 'Último error: ' + esc(d.last_error) : d.last_ok ? 'Última actualización correcta: ' + new Date(d.last_ok * 1000).toLocaleString() : 'Aún no se ha enviado nada.'}${d.message_id ? ' · mensaje ' + esc(d.message_id) : ''}</div>
    <h4>Chat</h4>
    <p class="mut" style="margin:0 0 6px">Opcional y <b>apagado por defecto</b>. Lo que el panel difunde con <code>tellraw</code> y no pasa por el chat del juego: el <b>say</b> de la consola y los <b>avisos de la cuenta atrás</b> al apagar o reiniciar (los manda <code>mc-stop.sh</code> con <code>mc-discord</code>). Usa el bot o el webhook de «Conexión». <b>Si ya tienes un mod que pasa el chat de Minecraft a Discord y retransmite esto, no lo actives: saldría duplicado.</b></p>
    ${ck('chat_relay', 'Enviar el say y la cuenta atrás al chat de Discord', c.chat_relay)}
    ${t('chat_channel_id', 'ID del canal de chat<small>Vacío = el mismo canal del estado. Pon aquí el canal donde el mod de Discord ↔ Minecraft pone el chat.</small>', c.chat_channel_id, '123456789012345678', 240)}
    <div class="prow"><label>URL del webhook del chat<small>Solo en modo webhook; vacía = el mismo webhook del estado. No se muestra una vez guardada.</small></label><div class="f"><input type="text" id="dc-chat_webhook" autocomplete="off" placeholder="${d.chat_webhook_set ? '•••••• guardada (déjalo vacío para conservarla)' : 'https://discord.com/api/webhooks/...'}" style="width:360px;max-width:100%">${d.chat_webhook_set ? ' <label class="mut"><input type="checkbox" id="dc-clrchook"> borrar</label>' : ''}</div></div>
    ${t('chat_format', 'Formato del mensaje<small>Puedes usar {tag} (la etiqueta del say, p. ej. [server]), {message} y {server}. Admite markdown de Discord.</small>', c.chat_format, '📢 **{tag}** {message}', 300)}
    ${t('chat_webhook_name', 'Nombre del webhook del chat<small>Distinto del nombre del estado. Admite {server}. Solo modo webhook (con un bot, el chat sale con el nombre y avatar del bot).</small>', c.chat_webhook_name, '{server} · chat', 240)}
    ${sel('chat_avatar_mode', 'Avatar del webhook del chat<small>«Icono del servidor» pone server-icon.png como avatar de este webhook (la primera vez que envía algo).</small>', c.chat_avatar_mode, [['server', 'Icono del servidor (automático)'], ['url', 'URL de una imagen'], ['none', 'El del webhook tal cual']])}
    ${t('chat_avatar', 'URL del avatar del chat', c.chat_avatar, 'https://...')}
    <div class="prow"><label>Probar<small>Guarda los ajustes y manda un mensaje de prueba.</small></label><div class="f"><button type="button" id="dc-chattest" onclick="dcChatTest()">Enviar mensaje de prueba</button></div></div>
    <div class="prow"><label>Últimos envíos al chat<small>Qué salió, cuándo y desde dónde (consola, botón o cuenta atrás).</small></label><div class="f"><div id="dc-chatlog" style="font-size:12px"></div></div></div>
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
    <div data-dcw="enabled">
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
    </div>
    <div class="bar" style="margin-top:14px"><button type="button" onclick="dcSave()">Guardar</button><button type="button" data-dcw="enabled" onclick="dcSend(false)">Guardar y actualizar ahora</button><button type="button" class="red" data-dcw="enabled" onclick="dcSend(true)">Recrear mensaje</button></div>
  </div>
  <div class="rr dcpv" data-dcw="enabled"><h4 style="margin-top:0">Vista previa <a onclick="dcPreview()">actualizar</a></h4>
    <div class="dcview mut">Ver como: <a class="on" data-v="" onclick="dcSetView('')">estado actual</a> · <a data-v="off" onclick="dcSetView('off')">cerrado</a> · <a data-v="starting" onclick="dcSetView('starting')">iniciando</a> · <a data-v="stopping" onclick="dcSetView('stopping')">cerrando</a></div>
    <div id="dc-pv" class="mut">Cargando...</div><div id="dc-pvn" class="mut" style="margin-top:6px;font-size:12px"></div></div>
  <div class="rr dcvc" data-dcw="enabled"><h4 style="margin-top:0">Variables para los textos</h4>
    <p class="mut" style="margin:0 0 6px;font-size:12px">Haz clic en una variable para insertarla donde tengas el cursor (título, descripción, pie, texto cerrado o valor de un campo personalizado).</p>
    <table class="dcvars">${d.placeholders.map(p => `<tr onclick="dcInsertVar('${p.name}')" title="Insertar {${p.name}}"><td><code>{${p.name}}</code></td><td>${esc(p.desc)}</td></tr>`).join('')}</table></div></div>`;
  const form = document.querySelector('.dcs > .rr');
  form.addEventListener('input', dcPreviewSoon); form.addEventListener('change', dcPreviewSoon);
  form.addEventListener('input', dcDeps); form.addEventListener('change', dcDeps); dcDeps(); dcChatLog();
  form.addEventListener('focusin', e => { if (e.target.matches('input[type=text], textarea')) dcLast = e.target; });
  dcPreview();
}
