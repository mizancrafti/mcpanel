// Iconos 3D de los items-bloque (como en el inventario del juego), dibujados en un <canvas> a partir de su modelo.
// El servidor resuelve el modelo (/api/model/...) y sirve las texturas (/api/tex/...); aquí se proyecta con la
// transformación "gui" del modelo (por defecto 30°/225°/0°, escala 0.625), así que valen escaleras, losas, vallas,
// antorchas... y los bloques de mods. Lo que no tiene elementos (items planos, entidades) se queda con el icono 2D.
const I3 = {models: new Map(), imgs: new Map(), tinted: new Map(), out: new Map(), size: 96};
const I3_FACE = {  // vértices (x1,y1,z1 = from, x2,y2,z2 = to) en el orden de Minecraft: arriba-izq, abajo-izq, abajo-der, arriba-der de la textura
  down:  (f, t) => [[f[0], f[1], t[2]], [f[0], f[1], f[2]], [t[0], f[1], f[2]], [t[0], f[1], t[2]]],
  up:    (f, t) => [[f[0], t[1], f[2]], [f[0], t[1], t[2]], [t[0], t[1], t[2]], [t[0], t[1], f[2]]],
  north: (f, t) => [[t[0], t[1], f[2]], [t[0], f[1], f[2]], [f[0], f[1], f[2]], [f[0], t[1], f[2]]],
  south: (f, t) => [[f[0], t[1], t[2]], [f[0], f[1], t[2]], [t[0], f[1], t[2]], [t[0], t[1], t[2]]],
  west:  (f, t) => [[f[0], t[1], f[2]], [f[0], f[1], f[2]], [f[0], f[1], t[2]], [f[0], t[1], t[2]]],
  east:  (f, t) => [[t[0], t[1], t[2]], [t[0], f[1], t[2]], [t[0], f[1], f[2]], [t[0], t[1], f[2]]],
};
const I3_UV = {  // uv por defecto de cada cara
  down:  (f, t) => [f[0], 16 - t[2], t[0], 16 - f[2]], up:    (f, t) => [f[0], f[2], t[0], t[2]],
  north: (f, t) => [16 - t[0], 16 - t[1], 16 - f[0], 16 - f[1]], south: (f, t) => [f[0], 16 - t[1], t[0], 16 - f[1]],
  west:  (f, t) => [f[2], 16 - t[1], t[2], 16 - f[1]], east:  (f, t) => [16 - t[2], 16 - t[1], 16 - f[2], 16 - f[1]],
};
const I3_NORMAL = {down: [0, -1, 0], up: [0, 1, 0], north: [0, 0, -1], south: [0, 0, 1], west: [-1, 0, 0], east: [1, 0, 0]};
const rad = d => d * Math.PI / 180;
function i3Rot(v, axis, deg) {
  const c = Math.cos(rad(deg)), s = Math.sin(rad(deg)); let [x, y, z] = v;
  if (axis === 'x') return [x, y * c - z * s, y * s + z * c];
  if (axis === 'y') return [x * c + z * s, y, -x * s + z * c];
  return [x * c - y * s, x * s + y * c, z];
}
const i3Xyz = (v, r) => i3Rot(i3Rot(i3Rot(v, 'z', r[2]), 'y', r[1]), 'x', r[0]);  // JOML rotationXYZ: primero Z, luego Y y X

// color de las texturas en gris (hierba, hojas) según el item; los demás tintes no se aplican
function i3Tint(name) {
  if (/^(grass_block|short_grass|grass|tall_grass|fern|large_fern|sugar_cane|vine)$/.test(name)) return [0x7c, 0xbd, 0x6b];
  if (name === 'birch_leaves') return [0x80, 0xa7, 0x55];
  if (name === 'spruce_leaves') return [0x61, 0x99, 0x61];
  if (/^(oak|jungle|acacia|dark_oak|mangrove)_leaves$/.test(name)) return [0x48, 0xb5, 0x18];
  return null;
}
function i3Model(server, ns, name) {
  const k = server + '|' + ns + ':' + name;
  if (!I3.models.has(k)) I3.models.set(k, fetch(`/api/model/${encodeURIComponent(server)}/${encodeURIComponent(ns)}/${encodeURIComponent(name)}.json`).then(r => r.ok ? r.json() : {kind: 'flat'}).catch(() => ({kind: 'flat'})));
  return I3.models.get(k);
}
function i3Img(server, tex) {
  const [ns, path] = tex.includes(':') ? tex.split(/:(.*)/s) : ['minecraft', tex];
  const url = `/api/tex/${encodeURIComponent(server)}/${encodeURIComponent(ns)}/${path.split('/').map(encodeURIComponent).join('/')}.png`;
  if (!I3.imgs.has(url)) I3.imgs.set(url, new Promise(res => { const im = new Image(); im.onload = () => res(im); im.onerror = () => res(null); im.src = url; }));
  return I3.imgs.get(url).then(im => [url, im]);
}
// textura con el tinte y el sombreado de la cara ya aplicados (conserva la transparencia)
function i3Shaded(url, im, tint, shade) {
  const k = [url, tint, shade].join('|');
  if (I3.tinted.has(k)) return I3.tinted.get(k);
  const c = document.createElement('canvas'); c.width = im.width; c.height = im.height;
  const g = c.getContext('2d'); g.drawImage(im, 0, 0);
  const m = tint ? tint.map(x => x * shade / 255) : [shade, shade, shade];
  if (m.some(x => Math.abs(x - 1) > 1e-3)) {
    const d = g.getImageData(0, 0, c.width, c.height), p = d.data;
    for (let i = 0; i < p.length; i += 4) { p[i] *= m[0]; p[i + 1] *= m[1]; p[i + 2] *= m[2]; }
    g.putImageData(d, 0, 0);
  }
  I3.tinted.set(k, c);
  return c;
}
function i3Shade(n, light, shadeFlag) {  // n: normal en el espacio de la pantalla (x derecha, y arriba, z hacia ti)
  if (light === 'front' || shadeFlag === false) return 1;
  const side = n[0] < 0 ? 0.8 : 0.6;
  return n[1] > 0 ? side + (1 - side) * Math.min(1, n[1]) : side + (0.5 - side) * Math.min(1, -n[1]);
}

async function i3Render(server, ns, name) {
  const m = await i3Model(server, ns, name);
  if (m.kind !== 'model') return null;
  const S = I3.size, g = m.gui, sc = g.scale || [0.625, 0.625, 0.625], tr = g.translation || [0, 0, 0], ro = g.rotation || [30, 225, 0];
  const tint = i3Tint(name), faces = [];
  const texs = [...new Set(m.elements.flatMap(e => Object.values(e.faces).map(f => f.tex)))];
  const loaded = Object.fromEntries(await Promise.all(texs.map(async t => [t, await i3Img(server, t)])));
  const tf = p => {  // coordenadas del modelo (0-1) -> pantalla (x derecha, y arriba, z hacia ti) en unidades de bloque
    let v = [(p[0] - 0.5) * sc[0], (p[1] - 0.5) * sc[1], (p[2] - 0.5) * sc[2]];
    v = i3Xyz(v, ro);
    return [v[0] + tr[0] / 16, v[1] + tr[1] / 16, v[2] + tr[2] / 16];
  };
  m.elements.forEach((e, ei) => {
    const f = e.from, t = e.to, er = e.rotation;
    const thin = f[0] === t[0] || f[1] === t[1] || f[2] === t[2];
    for (const [fn, fd] of Object.entries(e.faces)) {
      const [url, im] = loaded[fd.tex] || [];
      if (!im) continue;
      let vs = I3_FACE[fn](f, t).map(p => p.map(x => x / 16)), nrm = I3_NORMAL[fn];
      if (er && er.axis) {
        const o = (er.origin || [8, 8, 8]).map(x => x / 16), a = er.angle || 0;
        const resc = er.rescale ? 1 / Math.cos(rad(Math.abs(a))) : 1;
        vs = vs.map(p => { let q = p.map((x, i) => x - o[i]); if (resc !== 1) q = q.map((x, i) => 'xyz'[i] === er.axis ? x : x * resc); q = i3Rot(q, er.axis, a); return q.map((x, i) => x + o[i]); });
        nrm = i3Rot(nrm, er.axis, a);
      }
      const P = vs.map(tf), n = i3Xyz(nrm, ro);
      if (!thin && n[2] <= 1e-6) continue;  // cara de atrás
      const k = Math.max(1, im.width / 16), kv = im.height > im.width ? k : im.height / 16;  // las texturas animadas son una tira: solo el primer fotograma
      const uv = (fd.uv || I3_UV[fn](f, t)).map(Number), r = ((Number(fd.rot) || 0) / 90 % 4 + 4) % 4;
      const corner = [[uv[0], uv[1]], [uv[0], uv[3]], [uv[2], uv[3]], [uv[2], uv[1]]];
      const U = i => corner[(i + 4 - r) % 4].map((x, j) => x * (j ? kv : k));
      const u0 = U(0), u1 = U(1), u3 = U(3);
      const px = P.map(p => [S / 2 + p[0] * S, S / 2 - p[1] * S]);
      const d1 = [u1[0] - u0[0], u1[1] - u0[1]], d3 = [u3[0] - u0[0], u3[1] - u0[1]], det = d1[0] * d3[1] - d3[0] * d1[1];
      if (Math.abs(det) < 1e-9) continue;
      const e1 = [px[1][0] - px[0][0], px[1][1] - px[0][1]], e3 = [px[3][0] - px[0][0], px[3][1] - px[0][1]];
      const A = (e1[0] * d3[1] - e3[0] * d1[1]) / det, C = (-e1[0] * d3[0] + e3[0] * d1[0]) / det;
      const B = (e1[1] * d3[1] - e3[1] * d1[1]) / det, D = (-e1[1] * d3[0] + e3[1] * d1[0]) / det;
      const xs = [u0[0], u1[0], u3[0], u1[0] + d3[0]], ys = [u0[1], u1[1], u3[1], u1[1] + d3[1]];
      const sx = Math.max(0, Math.min(...xs)), sy = Math.max(0, Math.min(...ys)), ex = Math.min(im.width, Math.max(...xs)), ey = Math.min(im.height, Math.max(...ys));
      if (ex <= sx || ey <= sy) continue;
      const shade = i3Shade(n, m.light, e.shade), tn = fd.tint != null && fd.tint >= 0 ? tint : null;
      faces.push({z: P.reduce((a, p) => a + p[2], 0) / 4, ei, px, M: [A, B, C, D, px[0][0] - A * u0[0] - C * u0[1], px[0][1] - B * u0[0] - D * u0[1]],
                  src: () => i3Shaded(url, im, tn, shade), r: [sx, sy, ex - sx, ey - sy]});
    }
  });
  if (!faces.length) return null;
  faces.sort((a, b) => Math.abs(a.z - b.z) < 1e-6 ? a.ei - b.ei : a.z - b.z);  // de lejos a cerca
  const cv = document.createElement('canvas'); cv.width = cv.height = S;
  const ctx = cv.getContext('2d'); ctx.imageSmoothingEnabled = false;
  for (const fc of faces) {
    ctx.save();
    ctx.beginPath(); fc.px.forEach((p, i) => i ? ctx.lineTo(p[0], p[1]) : ctx.moveTo(p[0], p[1])); ctx.closePath();
    ctx.clip();
    ctx.setTransform(...fc.M);
    ctx.drawImage(fc.src(), fc.r[0], fc.r[1], fc.r[2], fc.r[3], fc.r[0], fc.r[1], fc.r[2], fc.r[3]);
    ctx.restore();
  }
  return cv.toDataURL('image/png');
}
function icon3d(server, ns, name) {
  const k = server + '|' + ns + ':' + name;
  if (!I3.out.has(k)) I3.out.set(k, i3Render(server, ns, name).catch(e => { console.warn('icono 3D', ns, name, e); return null; }));
  return I3.out.get(k);
}
// los <img data-i3="servidor|ns|nombre"> que aparecen en la página se rellenan solos: icono 3D y, si no lo hay, el 2D de siempre
function i3Hydrate() {
  document.querySelectorAll('img[data-i3]:not([data-i3done])').forEach(img => {
    img.dataset.i3done = '1';
    const [server, ns, name] = img.dataset.i3.split('|');
    icon3d(server, ns, name).then(url => {
      if (url) { img.classList.add('i3'); img.src = url; }
      else i3Model(server, ns, name).then(m => {
        // GeckoLib: la textura de un item es un atlas con las piezas desplegadas, no un icono: se deja el nombre del item
        if (m.kind === 'geo') img.dispatchEvent(new Event('error'));
        else img.src = `/api/icon/${encodeURIComponent(server)}/${encodeURIComponent(ns)}/${encodeURIComponent(name)}.png`;
      });
    });
  });
}
new MutationObserver(i3Hydrate).observe(document.documentElement, {childList: true, subtree: true});
