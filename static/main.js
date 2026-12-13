// servidor «cerrado», versión instalada, avisos de actualización y arranque (tiene que cargarse el último)
// ---------- servidor «cerrado»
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
