// pestañas Crash reports, Archivos, Logs, Propiedades y Mods / Config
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
