#!/usr/bin/env python3
"""Panel web para gestionar servidores de Minecraft (systemd + RCON). Sin login."""
import base64
import ipaddress
import gzip
from collections import deque
import json
import os
import re
import signal
import shutil
import socket
import struct
import subprocess
import threading
import urllib.error
import urllib.request
from collections import defaultdict
import time
import zipfile
from pathlib import Path

import psutil
try:
    import tomllib
except ImportError:  # Python < 3.11
    tomllib = None
from flask import Flask, Response, abort, jsonify, redirect, request, send_file

BASE_DIR = Path(__file__).resolve().parent
CONFIG_PATH = Path(os.environ.get("MCPANEL_CONFIG", BASE_DIR / "config.json"))
if not CONFIG_PATH.is_file():  # recién clonado: usar el ejemplo (y avisar)
    print(f"AVISO: no existe {CONFIG_PATH}; uso config.example.json (copia ese archivo a config.json y edítalo)", flush=True)
    CONFIG_PATH = BASE_DIR / "config.example.json"
CFG = json.loads(CONFIG_PATH.read_text(encoding="utf-8"))
ROOT = Path(CFG["root"]).resolve()
if not ROOT.is_dir():
    raise SystemExit(f'La carpeta "root" ({ROOT}) no existe. Edita "root" en {CONFIG_PATH}.')
UNIT = CFG.get("unit_template", "{name}.service")
UNITS = CFG.get("units", {})  # override opcional: {"carpeta": "otro.service"}
NAME_RE = re.compile(r"^[A-Za-z0-9_.-]+$")
UUID_RE = re.compile(r"^[0-9a-fA-F-]{32,36}$")
MAX_EDIT = 2 * 1024 * 1024
def pick_data_dir():
    """data/ junto al panel; si no se puede escribir (dueño distinto, p. ej.), una carpeta de reserva."""
    for cand in (BASE_DIR / "data", Path("/var/tmp") / f"mcpanel-data-{os.getuid()}"):
        try:
            cand.mkdir(parents=True, exist_ok=True)
            t = cand / ".w"
            t.write_text("x")
            t.unlink()
            return cand
        except Exception as e:
            print(f"AVISO: no puedo escribir en {cand}: {e}", flush=True)
    raise SystemExit("no hay ninguna carpeta de datos escribible")


DATA = pick_data_dir()
ICONS = DATA / "icons"
ICON_RE = re.compile(r"^[a-z0-9_.-]+$")

app = Flask(__name__, static_folder=str(BASE_DIR / "static"), static_url_path="/static")
app.config["MAX_CONTENT_LENGTH"] = CFG.get("max_upload_mb", 1024) * 1024 * 1024


# ================================================================ acceso por red
# "allowed_networks" en config.json: redes desde las que se permite usar el panel (la propia máquina siempre puede).
# Lista vacía = cualquiera que llegue al puerto.
NETS = [ipaddress.ip_network(n, strict=False) for n in CFG.get("allowed_networks", [])]


@app.before_request
def only_allowed_networks():
    if not NETS:
        return
    try:
        ip = ipaddress.ip_address(request.remote_addr or "")
        if ip.version == 6 and ip.ipv4_mapped:
            ip = ip.ipv4_mapped
    except ValueError:
        abort(403, "acceso no permitido")
    if ip.is_loopback or any(ip in n for n in NETS):
        return
    abort(403, f"acceso no permitido desde {ip}")


# ================================================================ helpers
def server_dir(name: str) -> Path:
    if not NAME_RE.match(name):
        abort(400, "nombre inválido")
    d = (ROOT / name).resolve()
    if d.parent != ROOT or not d.is_dir():
        abort(404, "servidor no existe")
    return d


def safe_path(name: str, rel: str) -> Path:
    base = server_dir(name)
    target = (base / rel.lstrip("/")).resolve()
    if target != base and base not in target.parents:
        abort(400, "ruta fuera del servidor")
    return target


def unit_of(name: str) -> str:
    return UNITS.get(name) or UNIT.format(name=name)


def unit_info(name: str):
    out = subprocess.run(
        ["systemctl", "show", unit_of(name), "-p", "ActiveState", "-p", "MainPID", "-p", "LoadState"],
        capture_output=True, text=True,
    ).stdout
    d = dict(l.split("=", 1) for l in out.splitlines() if "=" in l)
    return d.get("ActiveState", "unknown"), int(d.get("MainPID", "0") or 0), d.get("LoadState", "")


def unit_state(name: str):
    a, p, _ = unit_info(name)
    return a, p


def java_scan():
    out = []
    for p in psutil.process_iter(["pid", "name", "cwd", "cmdline"]):
        try:
            if "java" in (p.info["name"] or "").lower():
                out.append((p.pid, p.info["cwd"] or "", " ".join(p.info["cmdline"] or [])))
        except (psutil.Error, OSError):
            continue
    return out


def java_pids(name, scan=None):
    """PIDs de procesos java que corren en la carpeta del servidor (funciona aunque systemd no lo refleje)."""
    d = str((ROOT / name).resolve())
    return [pid for pid, cwd, cl in (scan if scan is not None else java_scan())
            if cwd == d or cwd.startswith(d + "/") or (d + "/") in cl or cl.endswith(d)]


BUSY_STATES = ("active", "activating", "deactivating", "reloading")


def server_busy(name, scan=None):
    state, _ = unit_state(name)
    return state in BUSY_STATES or bool(java_pids(name, scan))


def is_server(d: Path) -> bool:
    """Una carpeta cuenta como servidor si tiene sus ficheros típicos (o está en "units" de config.json).
    Así carpetas con zips, backups sueltos, etc. no aparecen ni reciben cartel."""
    return (d.name in UNITS or any((d / f).exists() for f in ("server.properties", "eula.txt", "run.sh", "libraries", "world")))


def all_servers():
    return [d.name for d in sorted(ROOT.iterdir())
            if d.is_dir() and NAME_RE.match(d.name) and not d.name.startswith(".") and is_server(d)]


def server_port(name):
    try:
        return int(read_props(ROOT / name).get("server-port") or 25565)
    except ValueError:
        return 25565


def port_group(name):
    """Servidores (carpetas) que comparten puerto con éste: solo uno puede ocupar ese puerto a la vez."""
    p = server_port(name)
    return [n for n in all_servers() if server_port(n) == p]


_procs = {}


def proc_stats(pid: int):
    if not pid:
        return None
    try:
        p = _procs.get(pid) or psutil.Process(pid)
        _procs[pid] = p
        plist = [p] + p.children(recursive=True)
        rss = sum(x.memory_info().rss for x in plist)
        cpu = 0.0
        for x in plist:
            _procs.setdefault(x.pid, x)
            cpu += _procs[x.pid].cpu_percent(None)
        return {"rss": rss, "cpu": round(cpu, 1), "uptime": int(time.time() - p.create_time())}
    except psutil.Error:
        _procs.pop(pid, None)
        return None


def read_props(d: Path) -> dict:
    props = {}
    f = d / "server.properties"
    if f.exists():
        for line in f.read_text(encoding="utf-8", errors="replace").splitlines():
            if "=" in line and not line.startswith("#"):
                k, v = line.split("=", 1)
                props[k.strip()] = v.strip()
    return props


# ================================================================ RCON
def rcon(host, port, password, cmd, timeout=5):
    def readn(s, n):
        buf = b""
        while len(buf) < n:
            c = s.recv(n - len(buf))
            if not c:
                raise ConnectionError("RCON cerrado")
            buf += c
        return buf

    def send(s, rid, typ, payload):
        data = struct.pack("<ii", rid, typ) + payload.encode() + b"\0\0"
        s.sendall(struct.pack("<i", len(data)) + data)

    def recv(s):
        (n,) = struct.unpack("<i", readn(s, 4))
        body = readn(s, n)
        rid, typ = struct.unpack("<ii", body[:8])
        return rid, typ, body[8:-2].decode("utf-8", "replace")

    with socket.create_connection((host, port), timeout=timeout) as s:
        send(s, 1, 3, password)
        rid, _, _ = recv(s)
        if rid == -1:
            raise PermissionError("contraseña RCON incorrecta")
        send(s, 2, 2, cmd)
        return recv(s)[2]


def server_rcon(name, cmd):
    p = read_props(server_dir(name))
    if p.get("enable-rcon", "false") != "true":
        raise RuntimeError("RCON desactivado (pestaña Propiedades → «Activar RCON», guardar y reiniciar)")
    return rcon("127.0.0.1", int(p.get("rcon.port", 25575)), p.get("rcon.password", ""), cmd)


# ================================================================ servidor "falso"
DEFAULT_FAKE = {
    "enabled": True,
    "motd": "§c§lServidor cerrado\n§7Contacta con el administrador para que lo abra",
    "kick": "§cServidor cerrado.\n§7Contacta con el administrador para que lo abra.",
    "status": "§cOffline",
}
DEFAULT_FAKE.update({k: v for k, v in CFG.get("fake_defaults", {}).items() if k in DEFAULT_FAKE})
_fake_lock = threading.RLock()
_fakes = {}  # name -> Fake


def fake_cfg(name):
    try:
        all_ = json.loads((DATA / "fake.json").read_text(encoding="utf-8"))
    except Exception:
        all_ = {}
    return {**DEFAULT_FAKE, **all_.get(name, {})}


def fake_save(name, cfg):
    with _fake_lock:
        try:
            all_ = json.loads((DATA / "fake.json").read_text(encoding="utf-8"))
        except Exception:
            all_ = {}
        all_[name] = {k: cfg[k] for k in DEFAULT_FAKE if k in cfg}
        (DATA / "fake.json").write_text(json.dumps(all_, indent=2, ensure_ascii=False), encoding="utf-8")


def _varint(n):
    out = b""
    while True:
        b = n & 0x7F
        n >>= 7
        out += bytes([b | (0x80 if n else 0)])
        if not n:
            return out


def _pkt(pid, payload=b""):
    data = _varint(pid) + payload
    return _varint(len(data)) + data


def _mcstr(s):
    b = s.encode()
    return _varint(len(b)) + b


def _recvn(c, n):
    buf = b""
    while len(buf) < n:
        x = c.recv(n - len(buf))
        if not x:
            raise ConnectionError
        buf += x
    return buf


def _read_varint(c):
    n = 0
    for i in range(5):
        b = _recvn(c, 1)[0]
        n |= (b & 0x7F) << (7 * i)
        if not b & 0x80:
            return n
    raise ValueError("varint")


def _buf_varint(buf, pos):
    n = 0
    for i in range(5):
        b = buf[pos]
        pos += 1
        n |= (b & 0x7F) << (7 * i)
        if not b & 0x80:
            return n, pos
    raise ValueError


def _handle_fake(c, name):
    c.settimeout(5)
    try:
        cfg = fake_cfg(name)
        ln = _read_varint(c)
        buf = _recvn(c, ln)
        pid, pos = _buf_varint(buf, 0)
        if pid != 0:
            return
        proto, pos = _buf_varint(buf, pos)
        # handshake: protocolo, dirección (string), puerto (u16), next_state
        slen, p2 = _buf_varint(buf, pos)
        p2 += slen + 2
        nxt, _ = _buf_varint(buf, p2)
        if nxt == 1:  # status
            while True:
                ln = _read_varint(c)
                data = _recvn(c, ln)
                pid, p = _buf_varint(data, 0)
                if pid == 0:
                    status = {
                        # protocolo -1 = "versión incompatible": el cliente muestra el texto de versión (en vez de
                        # jugadores) y el icono de conexión en rojo
                        "version": {"name": cfg["status"], "protocol": -1},
                        "players": {"max": 0, "online": 0,
                                    "sample": [{"name": cfg["status"], "id": "00000000-0000-0000-0000-000000000000"}]},
                        "description": {"text": cfg["motd"]},
                    }
                    icon = ROOT / name / "server-icon.png"
                    if icon.is_file() and icon.stat().st_size < 100_000:
                        status["favicon"] = "data:image/png;base64," + base64.b64encode(icon.read_bytes()).decode()
                    c.sendall(_pkt(0, _mcstr(json.dumps(status))))
                elif pid == 1:
                    c.sendall(_pkt(1, data[p:p + 8]))
                    return
                else:
                    return
        else:  # login (2) o transfer (3): expulsar con el mensaje
            _recvn(c, _read_varint(c))  # Login Start
            c.sendall(_pkt(0, _mcstr(json.dumps({"text": cfg["kick"]}))))
    except Exception:
        pass
    finally:
        try:
            c.close()
        except Exception:
            pass


class Fake:
    def __init__(self, name):
        self.name, self.sock, self.error, self.stop_ev, self.thread = name, None, None, threading.Event(), None

    def start(self, host, port):
        s = socket.socket()
        s.setsockopt(socket.SOL_SOCKET, socket.SO_REUSEADDR, 1)
        s.bind((host, port))
        s.listen(32)
        s.settimeout(1.0)
        self.sock, self.error = s, None
        self.thread = threading.Thread(target=self._loop, args=(s,), daemon=True)
        self.thread.start()

    def _loop(self, s):
        while not self.stop_ev.is_set():
            try:
                c, _ = s.accept()
            except socket.timeout:
                continue
            except OSError:
                break
            threading.Thread(target=_handle_fake, args=(c, self.name), daemon=True).start()
        try:
            s.close()
        except Exception:
            pass

    def stop(self):
        """Devuelve cuando el puerto ya está libre (el hilo de accept ha terminado)."""
        self.stop_ev.set()
        try:
            self.sock.shutdown(socket.SHUT_RDWR)
        except Exception:
            pass
        try:
            self.sock.close()
        except Exception:
            pass
        if self.thread:
            self.thread.join(3)


def fake_stop(name):
    with _fake_lock:
        f = _fakes.pop(name, None)
        if f:
            f.stop()


def fake_start(name):
    with _fake_lock:
        if name in _fakes or _hold.get(name, 0) > time.time():
            return
        p = read_props(ROOT / name)
        host = p.get("server-ip") or "0.0.0.0"
        port = int(p.get("server-port", 25565) or 25565)
        f = Fake(name)
        try:
            f.start(host, port)
            _fakes[name] = f
            _fake_errors.pop(name, None)
        except OSError as e:
            _fake_errors[name] = f"no puedo abrir el puerto {port}: {e}"


_fake_errors = {}
_hold = {}  # name -> timestamp hasta el que NO se reabre el cartel


def release_group(name, secs):
    """Cierra los carteles de TODAS las carpetas que comparten el puerto de `name` y los pausa `secs` segundos."""
    released = []
    for m in port_group(name):
        _hold[m] = time.time() + secs
        if m in _fakes:
            released.append(m)
        fake_stop(m)
    return released


def fake_watcher():
    """Una decisión por PUERTO: si cualquier servidor que lo usa está en marcha, ningún cartel lo toca;
    si todos están parados, lo abre como mucho UN cartel (el del primer servidor con unidad y cartel activado)."""
    while True:
        try:
            scan, groups, loaded = java_scan(), {}, {}
            for n in all_servers():
                groups.setdefault(server_port(n), []).append(n)
                loaded[n] = unit_info(n)[2] != "not-found"
            now = time.time()
            for port, members in groups.items():
                if any(server_busy(m, scan) for m in members):
                    for m in members:
                        fake_stop(m)
                    continue
                eligible = [m for m in members if loaded[m] and fake_cfg(m)["enabled"] and _hold.get(m, 0) <= now]
                owner = eligible[0] if eligible else None
                for m in members:
                    if m == owner:
                        if m not in _fakes:
                            fake_start(m)
                    elif m in _fakes:
                        fake_stop(m)
        except Exception as e:
            print("watcher:", e)
        time.sleep(2)


@app.get("/api/servers/<name>/fake")
def fake_get(name):
    server_dir(name)
    p = read_props(ROOT / name)
    return jsonify({**fake_cfg(name), "running": name in _fakes,
                    "error": _fake_errors.get(name), "port": p.get("server-port", "25565")})


@app.put("/api/servers/<name>/fake")
def fake_put(name):
    server_dir(name)
    cfg = {**fake_cfg(name), **{k: v for k, v in (request.json or {}).items() if k in DEFAULT_FAKE}}
    fake_save(name, cfg)
    return jsonify(ok=True)


@app.post("/api/servers/<name>/fake/release")
def fake_release(name):
    """Lo llama el ExecStartPre de la unidad: libera el puerto (de todas las carpetas que lo comparten)."""
    server_dir(name)
    released = release_group(name, min(int(request.args.get("hold", 20)), 3600))
    return jsonify(ok=True, released=released, port=server_port(name))


@app.post("/api/servers/<name>/fake/open")
def fake_open(name):
    server_dir(name)
    group = port_group(name)
    if any(server_busy(m) for m in group):
        return jsonify(error="hay un servidor en marcha que usa ese puerto; no puedo abrir el cartel"), 409
    for m in group:
        _hold.pop(m, None)
        if m != name:
            fake_stop(m)
    fake_start(name)
    return jsonify(ok=name in _fakes, error=_fake_errors.get(name))


@app.get("/api/servers/<name>/fake/diag")
def fake_diag(name):
    server_dir(name)
    state, _, load = unit_info(name)
    pids = java_pids(name)
    port = server_port(name)
    owner = "nadie (puerto libre)"
    try:
        for c in psutil.net_connections(kind="tcp"):
            if c.status == "LISTEN" and c.laddr.port == port:
                if c.pid == os.getpid():
                    owner = "este panel (cartel de cerrado)"
                elif c.pid in pids:
                    owner = f"el servidor real (java, pid {c.pid})"
                else:
                    owner = f"otro proceso (pid {c.pid})" if c.pid else "otro proceso/usuario"
                break
    except Exception as e:
        owner = f"no se pudo comprobar ({e})"
    group = port_group(name)
    return jsonify(unit=unit_of(name), state=state, loaded=load != "not-found", java=pids, running=name in _fakes,
                   port=port, owner=owner, shares_port=[m for m in group if m != name],
                   fake_owner=next((m for m in group if m in _fakes), None),
                   hold=max(0, int(_hold.get(name, 0) - time.time())), error=_fake_errors.get(name),
                   enabled=fake_cfg(name)["enabled"], data_dir=str(DATA))


# ================================================================ NBT / jugadores
def nbt_parse(raw: bytes):
    data = gzip.decompress(raw) if raw[:2] == b"\x1f\x8b" else raw
    pos = 0

    def rd(fmt):
        nonlocal pos
        v = struct.unpack_from(">" + fmt, data, pos)[0]
        pos += struct.calcsize(">" + fmt)
        return v

    def string():
        nonlocal pos
        n = rd("H")
        s = data[pos:pos + n].decode("utf-8", "replace")
        pos += n
        return s

    def payload(t):
        nonlocal pos
        if t in (1, 2, 3, 4, 5, 6):
            return rd({1: "b", 2: "h", 3: "i", 4: "q", 5: "f", 6: "d"}[t])
        if t == 7:
            n = rd("i")
            pos += n
            return f"<{n} bytes>"
        if t == 8:
            return string()
        if t == 9:
            tt, n = rd("b"), rd("i")
            return [payload(tt) for _ in range(n)]
        if t == 10:
            d = {}
            while True:
                tt = rd("B")
                if tt == 0:
                    return d
                k = string()
                d[k] = payload(tt)
        if t == 11:
            return [rd("i") for _ in range(rd("i"))]
        if t == 12:
            return [rd("q") for _ in range(rd("i"))]
        raise ValueError(f"tag NBT {t}")

    t = rd("B")
    string()
    return payload(t)


def norm_items(lst):
    out = []
    for it in lst or []:
        extra = it.get("components") or it.get("tag") or {}
        out.append({
            "slot": it.get("Slot", it.get("slot")),
            "id": it.get("id", "?"),
            "count": it.get("count", it.get("Count", 1)),
            "extra": json.dumps(extra, ensure_ascii=False, default=str)[:500] if extra else "",
        })
    return out


def player_dirs(name):
    d = server_dir(name)
    world = read_props(d).get("level-name", "world")
    return [p for p in (d / world / "playerdata", d / world / "players" / "data") if p.is_dir()]


@app.get("/api/servers/<name>/players")
def players(name):
    d = server_dir(name)
    names = {}
    try:
        for e in json.loads((d / "usercache.json").read_text(encoding="utf-8")):
            names[e["uuid"].lower()] = e["name"]
    except Exception:
        pass
    seen = {}
    for pd in player_dirs(name):
        for f in pd.glob("*.dat"):
            u = f.stem.lower()
            seen[u] = {"uuid": u, "name": names.get(u, u), "mtime": int(f.stat().st_mtime)}
    return jsonify(sorted(seen.values(), key=lambda x: x["name"].lower()))


@app.get("/api/servers/<name>/players/<uuid>")
def player(name, uuid):
    if not UUID_RE.match(uuid):
        abort(400)
    for pd in player_dirs(name):
        f = pd / f"{uuid}.dat"
        if f.is_file():
            n = nbt_parse(f.read_bytes())
            return jsonify(
                mtime=int(f.stat().st_mtime),
                inventory=norm_items(n.get("Inventory")),
                ender=norm_items(n.get("EnderItems")),
                health=n.get("Health"), food=n.get("foodLevel"), xp=n.get("XpLevel"),
                pos=[round(x, 1) for x in n.get("Pos", [])], dimension=n.get("Dimension"),
            )
    abort(404, "sin datos de jugador")


# ================================================================ iconos de items
# Orden: caché -> jars de mods (assets/<ns>/textures) y jars extra de config ("assets_jars", p. ej. el jar
# del cliente de Minecraft) -> descarga de las texturas de vanilla (se guarda en caché).
SUFFIXES = ("_stairs", "_slab", "_wall", "_fence_gate", "_fence", "_button", "_pressure_plate")
_jar_idx, _icon_locks, _ver = {}, defaultdict(threading.Lock), None
ASSETS_REPO = "https://raw.githubusercontent.com/InventivetalentDev/minecraft-assets"


def icon_candidates(name):
    c = [f"item/{name}", f"block/{name}", f"block/{name}_front", f"block/{name}_side", f"block/{name}_top"]
    for sfx in SUFFIXES:
        if name.endswith(sfx):
            b = name[: -len(sfx)]
            c += [f"block/{b}", f"block/{b}_planks", f"block/{b}_block", f"block/{b}s"]
            break
    return c


def jar_names(path):
    mt = path.stat().st_mtime
    c = _jar_idx.get(str(path))
    if c and c[0] == mt:
        return c[1]
    with zipfile.ZipFile(path) as z:
        names = {n for n in z.namelist() if n.startswith("assets/") and "/textures/" in n and n.endswith(".png")}
    _jar_idx[str(path)] = (mt, names)
    return names


def local_icon(server, ns, name):
    jars = []
    mods_dir = ROOT / server / "mods"
    if mods_dir.is_dir():
        jars += sorted(mods_dir.glob("*.jar"))
    jars += [Path(x) for x in CFG.get("assets_jars", []) if Path(x).is_file()]
    for rel in icon_candidates(name):
        want = f"assets/{ns}/textures/{rel}.png"
        for jar in jars:
            try:
                if want in jar_names(jar):
                    with zipfile.ZipFile(jar) as z:
                        return z.read(want)
            except Exception:
                continue
    return None


def _get(url):
    req = urllib.request.Request(url, headers={"User-Agent": "mcpanel"})
    with urllib.request.urlopen(req, timeout=6) as r:
        return r.read()


def assets_version(server):
    global _ver
    if _ver:
        return _ver
    cands = []
    try:  # versión que anuncia el propio servidor en su log
        head = (ROOT / server / "logs" / "latest.log").read_text(encoding="utf-8", errors="replace")[:65536]
        m = re.search(r"Starting minecraft server version (\S+)", head)
        if m:
            cands.append(m.group(1))
    except Exception:
        pass
    v = CFG.get("assets_version")
    cands += ([v] if isinstance(v, str) else list(v or [])) + ["26.1", "1.21.11", "1.21.4"]
    for v in dict.fromkeys(cands):
        try:
            _get(f"{ASSETS_REPO}/{v}/assets/minecraft/textures/item/stick.png")
            _ver = v
            return v
        except urllib.error.HTTPError:
            continue
        except Exception:
            return None  # sin red: no cachear nada
    return None


def icon_bytes(server, ns, name):
    f = ICONS / ns / f"{name}.png"
    if f.is_file():
        return f.read_bytes()
    data = local_icon(server, ns, name)
    if data or ns != "minecraft":
        return data
    miss = ICONS / ns / f"{name}.miss"
    if miss.is_file() and time.time() - miss.stat().st_mtime < 6 * 3600:
        return None
    with _icon_locks[name]:
        if f.is_file():
            return f.read_bytes()
        v = assets_version(server)
        if not v:
            return None
        for rel in icon_candidates(name):
            try:
                data = _get(f"{ASSETS_REPO}/{v}/assets/minecraft/textures/{rel}.png")
            except urllib.error.HTTPError:
                continue
            except Exception:
                return None
            if data[:4] == b"\x89PNG":
                f.parent.mkdir(parents=True, exist_ok=True)
                f.write_bytes(data)
                return data
        miss.parent.mkdir(parents=True, exist_ok=True)
        miss.touch()
    return None


ASSET_RE = re.compile(r"^(font/include/[a-z_]+\.json|textures/font/[a-z0-9_]+\.png|textures/gui/sprites/server_list/[a-z0-9_]+\.png|textures/misc/unknown_server\.png)$")


def asset_bytes(rel):
    """Recursos de vanilla para la vista previa del MOTD: caché -> assets_jars -> descarga."""
    f = DATA / "assets" / rel
    if f.is_file():
        return f.read_bytes()
    for jar in [Path(x) for x in CFG.get("assets_jars", []) if Path(x).is_file()]:
        try:
            with zipfile.ZipFile(jar) as z:
                return z.read(f"assets/minecraft/{rel}")
        except Exception:
            continue
    server = next((d.name for d in sorted(ROOT.iterdir()) if d.is_dir() and NAME_RE.match(d.name)), None)
    v = assets_version(server)
    for ver in dict.fromkeys([v, "1.21.4"]):
        if not ver:
            continue
        try:
            data = _get(f"{ASSETS_REPO}/{ver}/assets/minecraft/{rel}")
        except urllib.error.HTTPError:
            continue
        except Exception:
            return None
        f.parent.mkdir(parents=True, exist_ok=True)
        f.write_bytes(data)
        return data
    return None


@app.get("/api/mcasset/<path:rel>")
def mcasset(rel):
    if not ASSET_RE.match(rel):
        abort(404)
    data = asset_bytes(rel)
    if not data:
        abort(404, "recurso no disponible")
    return Response(data, mimetype="application/json" if rel.endswith(".json") else "image/png",
                    headers={"Cache-Control": "public, max-age=86400"})


@app.get("/api/icon/<server>/<ns>/<name>.png")
def icon(server, ns, name):
    server_dir(server)
    if not (ICON_RE.match(ns) and ICON_RE.match(name)):
        abort(400)
    data = icon_bytes(server, ns, name)
    if not data:
        abort(404, "sin textura")
    return Response(data, mimetype="image/png", headers={"Cache-Control": "public, max-age=86400"})


# ================================================================ mods + configs
def norm(s):
    return re.sub(r"[^a-z0-9]", "", s.lower())


def read_mod_ids(jar):
    """Devuelve [(id, nombre, versión)] leyendo el descriptor del jar (Fabric, Quilt, NeoForge, Forge)."""
    out = []
    with zipfile.ZipFile(jar) as z:
        names = set(z.namelist())
        if "fabric.mod.json" in names:
            j = json.loads(z.read("fabric.mod.json").decode("utf-8-sig"), strict=False)
            out.append((j.get("id", jar.stem), j.get("name", jar.stem), str(j.get("version", ""))))
        elif "quilt.mod.json" in names:
            q = json.loads(z.read("quilt.mod.json").decode("utf-8-sig"), strict=False).get("quilt_loader", {})
            out.append((q.get("id", jar.stem), q.get("metadata", {}).get("name", q.get("id", jar.stem)), str(q.get("version", ""))))
        for tn in ("META-INF/neoforge.mods.toml", "META-INF/mods.toml"):
            if tn not in names:
                continue
            txt = z.read(tn).decode("utf-8-sig", "replace")
            mods_ = []
            try:
                mods_ = (tomllib.loads(txt).get("mods") or []) if tomllib else []
            except Exception:
                pass
            if not mods_:  # TOML ilegible: sacar al menos el modId
                mods_ = [{"modId": m} for m in re.findall(r'modId\s*=\s*["\']([^"\']+)', txt)]
            for m in mods_:
                mid = str(m.get("modId", jar.stem))
                ver = str(m.get("version", ""))
                out.append((mid, str(m.get("displayName", mid)), "" if ver.startswith("${") else ver))
            break
    return out


@app.get("/api/servers/<name>/mods")
def mods(name):
    d = server_dir(name)
    found = []
    for jar in sorted((d / "mods").glob("*.jar")) if (d / "mods").is_dir() else []:
        try:
            for mid, mname, ver in read_mod_ids(jar):
                found.append({"id": mid, "name": mname, "version": ver, "file": jar.name, "configs": []})
        except Exception:
            continue
    # entradas de configuración: ./config (archivo suelto o carpeta config/[mod]/...)
    # y <mundo>/serverconfig (ajustes de servidor de NeoForge/Forge)
    entries = []
    world = read_props(d).get("level-name", "world")
    for cdir in (d / "config", d / world / "serverconfig"):
        if not cdir.is_dir():
            continue
        for e in sorted(cdir.iterdir()):
            if e.is_file():
                entries.append((e.stem, [str(e.relative_to(d))]))
            elif e.is_dir():
                files = [str(f.relative_to(d)) for f in sorted(e.rglob("*")) if f.is_file()][:200]
                entries.append((e.name, files))
    others = []
    for stem, files in entries:
        ns, hit, best = norm(stem), None, 0
        for m in found:  # gana el id más largo que encaje
            nid = norm(m["id"])
            if len(nid) >= 3 and len(nid) > best and (ns == nid or ns.startswith(nid) or (len(ns) >= 4 and nid.startswith(ns))):
                hit, best = m, len(nid)
        (hit["configs"] if hit else others).extend(files)
    return jsonify(mods=[m for m in found if m["configs"]], without=[m["name"] for m in found if not m["configs"]],
                   others=others)


# ================================================================ páginas / sistema / servidores
@app.get("/")
def index():
    return send_file(BASE_DIR / "static" / "index.html")


# Cada servidor y pestaña tiene su URL:  /<servidor>/<pestaña>/   (y /<servidor>/archivos/<ruta>/ dentro de Archivos).
# Todas sirven la misma página; el JavaScript lee la URL y muestra lo que toca.
TAB_SLUGS = ("consola", "logs", "crashes", "archivos", "propiedades", "mods", "jugadores", "cerrado")
RESERVED_PATHS = ("api", "static")


@app.get("/<server>/")
def server_root(server):
    if server in RESERVED_PATHS:
        abort(404)
    return redirect(f"/{server}/consola/")


@app.get("/<server>/<tab>/")
@app.get("/<server>/<tab>/<path:rest>")
def server_page(server, tab, rest=""):
    if server in RESERVED_PATHS:
        abort(404)
    if tab not in TAB_SLUGS:
        return redirect(f"/{server}/consola/")
    return send_file(BASE_DIR / "static" / "index.html")


@app.get("/api/system")
def system():
    vm, sw, du = psutil.virtual_memory(), psutil.swap_memory(), psutil.disk_usage(str(ROOT))
    temp = None
    try:
        t = psutil.sensors_temperatures().get("coretemp")
        if t:
            temp = max(x.current for x in t)
    except Exception:
        pass
    return jsonify(cpu=psutil.cpu_percent(None), load=os.getloadavg(),
                   ram_used=vm.used, ram_total=vm.total, ram_avail=vm.available,
                   swap_used=sw.used, swap_total=sw.total, disk_used=du.used, disk_total=du.total,
                   temp=temp, uptime=int(time.time() - psutil.boot_time()))


@app.get("/api/servers")
def servers():
    out = []
    for n in all_servers():
        state, pid = unit_state(n)
        out.append({"name": n, "state": state, "stats": proc_stats(pid), "fake": n in _fakes})
    return jsonify(out)


@app.get("/api/servers/<name>/info")
def info(name):
    d = server_dir(name)
    state, _ = unit_state(name)
    p = read_props(d)
    data = {"state": state, "port": p.get("server-port"), "players": None}
    if state == "active":
        try:
            data["players"] = server_rcon(name, "list")
        except Exception as e:
            data["players"] = f"(RCON: {e})"
    return jsonify(data)


CGROUP_ROOT = Path("/sys/fs/cgroup")


def cgroup_pids(unit):
    """PIDs de TODOS los procesos del servicio (servidor, scripts de ExecStop, etc.) según su cgroup."""
    cg = subprocess.run(["systemctl", "show", unit, "-p", "ControlGroup", "--value"],
                        capture_output=True, text=True).stdout.strip()
    if not cg.startswith("/"):
        return []
    try:
        return [int(x) for x in (CGROUP_ROOT / cg.lstrip("/") / "cgroup.procs").read_text().split()]
    except (OSError, ValueError):
        return []


@app.post("/api/servers/<name>/kill")
def kill(name):
    """Último recurso: SIGKILL a todos los procesos del servidor (sin guardar el mundo)."""
    server_dir(name)
    unit = unit_of(name)
    _, main, _ = unit_info(name)
    pids = set(cgroup_pids(unit)) | set(java_pids(name)) | ({main} if main else set())
    pids -= {1, os.getpid()}
    if not pids:
        return jsonify(ok=True, killed=[], message="No hay ningún proceso de este servidor en marcha.")
    killed, failed = [], []
    for pid in sorted(pids):
        try:
            os.kill(pid, signal.SIGKILL)
            killed.append(pid)
        except ProcessLookupError:
            pass
        except PermissionError:
            failed.append(pid)
    if not killed and not failed:  # los PIDs ya habían desaparecido
        return jsonify(ok=True, killed=[], message="No hay ningún proceso de este servidor en marcha.")
    if failed:  # el servidor corre con otro usuario: pedírselo a systemd (necesita la regla en sudoers)
        r = subprocess.run(["sudo", "-n", "systemctl", "kill", "--signal=SIGKILL", unit], capture_output=True, text=True)
        if r.returncode == 0:
            killed, failed = killed + failed, []
    if failed:
        return jsonify(error=f"No tengo permiso para matar los procesos {failed}. El panel debe correr con el mismo usuario que "
                             f"el servidor, o añade 'systemctl kill --signal=SIGKILL {unit}' al sudoers."), 403
    return jsonify(ok=True, killed=killed, message=f"Proceso(s) matado(s): {', '.join(map(str, killed))}.")


@app.post("/api/servers/<name>/<action>")
def control(name, action):
    server_dir(name)
    if action not in ("start", "stop", "restart"):
        abort(400)
    if action in ("start", "restart"):
        release_group(name, 45)  # libera el puerto (y el de las carpetas que lo comparten) mientras arranca
    subprocess.Popen(["sudo", "-n", "systemctl", action, unit_of(name)],
                     stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
    return jsonify(ok=True)


@app.post("/api/servers/<name>/cmd")
def command(name):
    cmd = (request.json or {}).get("cmd", "").strip().lstrip("/")
    if not cmd:
        abort(400)
    tag = CFG.get("say_tag", "[server]")
    m = re.match(r"^say\s+(.+)$", cmd, re.I | re.S)
    announced = None
    if m and tag:  # RCON muestra "[Rcon] msg"; con tellraw el prefijo lo elegimos nosotros
        announced = f"{tag} {m.group(1)}"
        cmd = "tellraw @a " + json.dumps({"text": announced}, ensure_ascii=False)
    try:
        out = server_rcon(name, cmd)
        if announced:  # tellraw no queda en latest.log: se anota en logs/panel.log
            panel_log(name, "panel", announced)
        return jsonify(output=out)
    except Exception as e:
        return jsonify(error=str(e)), 500


# ================================================================ logs (SSE)
def sse(obj):
    return "data: " + json.dumps(obj) + "\n\n"


def panel_log(name, who, text):
    """Anota en logs/panel.log lo que se difunde con tellraw: Minecraft solo registra el chat y el say, no el tellraw."""
    try:
        d = ROOT / name / "logs"
        d.mkdir(exist_ok=True)
        f = d / "panel.log"
        if f.exists() and f.stat().st_size > 1_000_000:   # rotación sencilla
            f.replace(d / "panel-old.log")
        text = re.sub("§.", "", text).replace("\n", " ")
        with open(f, "a", encoding="utf-8") as fh:
            fh.write(f"[{time.strftime('%H:%M:%S')}] [{who}/INFO]: {text}\n")
    except OSError:
        pass


def follow(path: Path, history=300):
    last_hb, f, ino, first = time.time(), None, None, True
    while True:
        try:
            st = path.stat()
        except FileNotFoundError:
            f = None
            if first:
                yield sse([])
                first = False
            time.sleep(1)
            continue
        if f is None or st.st_ino != ino or st.st_size < f.tell():
            if f:
                f.close()
            f = open(path, "r", encoding="utf-8", errors="replace")
            ino = st.st_ino
            if first:
                if history:
                    f.seek(max(0, st.st_size - 96 * 1024))
                    yield sse(f.read().splitlines()[-history:])
                else:  # solo lo que se escriba a partir de ahora
                    f.seek(0, 2)
                    yield sse([])
                first = False
        lines = f.read().splitlines()
        if lines:
            yield sse(lines)
            last_hb = time.time()
        elif time.time() - last_hb > 15:
            yield ": hb\n\n"
            last_hb = time.time()
        time.sleep(0.5)


@app.get("/api/servers/<name>/logs/stream")
def logs_stream(name):
    fname = request.args.get("file", "latest.log")
    if not re.match(r"^[A-Za-z0-9_.-]+\.log$", fname):
        abort(400)
    path = server_dir(name) / "logs" / fname
    history = 0 if request.args.get("history") == "0" else 300
    return Response(follow(path, history), mimetype="text/event-stream",
                    headers={"Cache-Control": "no-cache", "X-Accel-Buffering": "no"})


# ================================================================ visor de logs (archivos)
LEVEL_RE = re.compile(r"/(INFO|WARN|ERROR|FATAL|DEBUG|TRACE)\]")
LOGFILE_RE = re.compile(r"^(logs/[A-Za-z0-9_.-]+\.(log|txt)(\.gz)?|hs_err_pid[0-9]+\.log)$")


@app.get("/api/servers/<name>/logfiles")
def logfiles(name):
    d = server_dir(name)
    out = []
    for base, pat in ((d / "logs", "*"), (d, "hs_err_pid*.log")):
        if base.is_dir():
            for f in base.glob(pat):
                rel = str(f.relative_to(d))
                if f.is_file() and LOGFILE_RE.match(rel):
                    st = f.stat()
                    out.append({"path": rel, "name": f.name, "size": st.st_size, "mtime": int(st.st_mtime)})
    out.sort(key=lambda x: (x["name"] != "latest.log", -x["mtime"]))
    return jsonify(out)


@app.get("/api/servers/<name>/logread")
def logread(name):
    rel = request.args.get("path", "")
    if not LOGFILE_RE.match(rel):
        abort(400, "archivo de log no permitido")
    f = safe_path(name, rel)
    if not f.is_file():
        abort(404)
    q = request.args.get("q", "").lower()
    level = request.args.get("level", "").upper()
    limit = max(10, min(int(request.args.get("limit", 2000)), 20000))
    out, matched, cur_level = deque(maxlen=limit), 0, ""
    opener = gzip.open if f.name.endswith(".gz") else open
    with opener(f, "rt", encoding="utf-8", errors="replace") as fh:
        for line in fh:
            line = line.rstrip("\n")
            m = LEVEL_RE.search(line)
            if m:
                cur_level = m.group(1)  # las líneas sin nivel (stacktraces) heredan el de la anterior
            if level and cur_level != level:
                continue
            if q and q not in line.lower():
                continue
            matched += 1
            out.append(line)
    return jsonify(lines=list(out), matched=matched, truncated=matched > limit, size=f.stat().st_size)


# ================================================================ crash reports
@app.get("/api/servers/<name>/crashes")
def crashes(name):
    d = server_dir(name) / "crash-reports"
    files = []
    if d.is_dir():
        for f in sorted(d.iterdir(), key=lambda x: x.stat().st_mtime, reverse=True):
            if f.is_file():
                files.append({"name": f.name, "size": f.stat().st_size, "mtime": int(f.stat().st_mtime)})
    return jsonify(files)


@app.get("/api/servers/<name>/crashes/<fname>")
def crash(name, fname):
    f = safe_path(name, f"crash-reports/{fname}")
    if not f.is_file():
        abort(404)
    return Response(f.read_text(encoding="utf-8", errors="replace"), mimetype="text/plain")


# ================================================================ archivos
@app.get("/api/servers/<name>/fs")
def fs_list(name):
    t = safe_path(name, request.args.get("path", ""))
    if not t.is_dir():
        abort(400, "no es una carpeta")
    items = []
    for f in sorted(t.iterdir(), key=lambda x: (not x.is_dir(), x.name.lower())):
        st = f.stat()
        items.append({"name": f.name, "dir": f.is_dir(), "size": st.st_size, "mtime": int(st.st_mtime)})
    return jsonify(items)


@app.get("/api/servers/<name>/fs/file")
def fs_read(name):
    t = safe_path(name, request.args.get("path", ""))
    if not t.is_file():
        abort(404)
    if t.stat().st_size > MAX_EDIT:
        abort(413, "archivo demasiado grande para editar (usa descargar)")
    try:
        return Response(t.read_text(encoding="utf-8"), mimetype="text/plain")
    except UnicodeDecodeError:
        abort(415, "archivo binario (usa descargar)")


@app.put("/api/servers/<name>/fs/file")
def fs_write(name):
    d = request.json or {}
    t = safe_path(name, d.get("path", ""))
    if t.is_dir():
        abort(400)
    t.write_text(d.get("content", ""), encoding="utf-8")
    return jsonify(ok=True)


@app.get("/api/servers/<name>/fs/download")
def fs_download(name):
    t = safe_path(name, request.args.get("path", ""))
    if not t.is_file():
        abort(404)
    return send_file(t, as_attachment=True)


@app.post("/api/servers/<name>/fs/upload")
def fs_upload(name):
    d = safe_path(name, request.form.get("path", ""))
    if not d.is_dir():
        abort(400)
    n = 0
    for f in request.files.getlist("files"):
        fn = os.path.basename(f.filename or "")
        if fn in ("", ".", ".."):
            continue
        f.save(d / fn)
        n += 1
    return jsonify(ok=True, uploaded=n)


@app.post("/api/servers/<name>/fs/mkdir")
def fs_mkdir(name):
    safe_path(name, (request.json or {}).get("path", "")).mkdir(parents=True, exist_ok=True)
    return jsonify(ok=True)


@app.delete("/api/servers/<name>/fs")
def fs_delete(name):
    base = server_dir(name)
    t = safe_path(name, request.args.get("path", ""))
    if t == base:
        abort(400, "no puedes borrar la raíz del servidor")
    shutil.rmtree(t) if t.is_dir() else t.unlink()
    return jsonify(ok=True)


@app.errorhandler(Exception)
def on_error(e):
    code = getattr(e, "code", 500)
    return jsonify(error=getattr(e, "description", str(e))), code if isinstance(code, int) else 500


if __name__ == "__main__":
    from waitress import serve
    psutil.cpu_percent(None)
    threading.Thread(target=fake_watcher, daemon=True).start()
    hosts = CFG.get("host", "0.0.0.0")
    hosts = [hosts] if isinstance(hosts, str) else list(hosts)
    if not any(h in ("0.0.0.0", "::", "") for h in hosts) and "127.0.0.1" not in hosts:
        hosts.append("127.0.0.1")  # imprescindible: el ExecStartPre de systemd llama a http://127.0.0.1
    port = CFG.get("port", 8080)
    try:
        t = DATA / ".w"
        t.write_text("x")
        t.unlink()
    except Exception as e:
        print(f"AVISO: no puedo escribir en {DATA} ({e}); el cartel de cerrado no podrá guardar su config", flush=True)
    print("escuchando en", ", ".join(f"{h or '0.0.0.0'}:{port}" for h in hosts), flush=True)
    serve(app, listen=" ".join(f"{h or '0.0.0.0'}:{port}" for h in hosts), threads=24, send_bytes=1,
          max_request_body_size=CFG.get("max_upload_mb", 1024) * 1024 * 1024)
