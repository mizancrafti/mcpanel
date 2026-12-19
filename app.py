#!/usr/bin/env python3
"""Panel web para gestionar servidores de Minecraft (systemd + RCON). Sin login."""
import array
import atexit
import base64
import datetime
import hashlib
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
import tarfile
import subprocess
import threading
import urllib.error
import urllib.parse
import urllib.request
from collections import defaultdict
import time
import zipfile
import zlib
from pathlib import Path
from uuid import UUID as _UUID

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
        if t in (11, 12):  # int[] / long[] de golpe: los chunks traen miles
            n, w = rd("i"), (4 if t == 11 else 8)
            v = list(struct.unpack_from(">%d%s" % (n, "i" if t == 11 else "q"), data, pos))
            pos += n * w
            return v
        raise ValueError(f"tag NBT {t}")

    t = rd("B")
    string()
    return payload(t)


def uuid_from_ints(v):
    n = 0
    for x in v:
        n = (n << 32) | (x & 0xFFFFFFFF)
    return str(_UUID(int=n))


BP_KEY = re.compile(r"(storage|contents)_?uuid", re.I)


def item_bp_uuid(it):
    """UUID del contenido de una mochila de Sophisticated Backpacks: componente storage_uuid (1.21) o etiqueta contentsUuid (1.20)."""
    def find(d, depth=0):
        if depth > 4 or not isinstance(d, dict):
            return None
        for k, v in d.items():
            if BP_KEY.search(k) and isinstance(v, list) and len(v) == 4 and all(isinstance(x, int) for x in v):
                return uuid_from_ints(v)
        for v in d.values():
            r = find(v, depth + 1) if isinstance(v, dict) else None
            if r:
                return r
        return None
    return find(it.get("components") or it.get("tag") or {})


def norm_items(lst):
    out = []
    for it in lst or []:
        extra = it.get("components") or it.get("tag") or {}
        e = {
            "slot": it.get("Slot", it.get("slot")),
            "id": it.get("id", "?"),
            "count": it.get("count", it.get("Count", 1)),
            "extra": json.dumps(extra, ensure_ascii=False, default=str)[:500] if extra else "",
        }
        bp = item_bp_uuid(it)
        if bp:
            e["bp"] = bp  # es una mochila: su contenido está en /backpack/<uuid>
        out.append(e)
    return out


def find_backpacks(root):
    """Todas las mochilas que lleva el jugador, estén donde estén (inventario, ender chest, Curios, dentro de otros contenedores...)."""
    out, seen = [], set()

    def walk(o, top, depth):
        if len(out) >= 100 or depth > 40:
            return
        if isinstance(o, dict):
            if isinstance(o.get("id"), str):
                u = item_bp_uuid(o)
                if u and u not in seen:
                    seen.add(u)
                    slot = o.get("Slot", o.get("slot"))
                    out.append({"uuid": u, "id": o["id"], "where": top + (f" (hueco {slot})" if isinstance(slot, int) and depth <= 2 else "")})
            for k, v in o.items():
                if isinstance(v, (dict, list)):
                    walk(v, top or k, depth + 1)
        elif isinstance(o, list):
            for v in o:
                if isinstance(v, (dict, list)):
                    walk(v, top, depth + 1)
    walk(root, "", 0)
    return out


_bp_cache = {}


def bp_storage(name):
    """Contenido de todas las mochilas del mundo: <mundo>/data/sophisticatedbackpacks.dat -> {uuid: contenido}."""
    d = server_dir(name)
    data = d / read_props(d).get("level-name", "world") / "data"
    f = data / "sophisticatedbackpacks.dat"
    if not f.is_file():
        c = list(data.glob("**/sophisticatedbackpacks*.dat")) if data.is_dir() else []
        f = c[0] if c else None
    if not f:
        return None
    stt = f.stat()
    key = (str(f), stt.st_mtime_ns, stt.st_size)
    c = _bp_cache.get(name)
    if c and c[0] == key:
        return c[1]
    idx = bp_index(f.read_bytes())
    _bp_cache[name] = (key, idx)
    return idx


def bp_index(raw):
    """sophisticatedbackpacks.dat -> {uuid: contenido}."""
    n = nbt_parse(raw)
    idx = {}
    for e in (n.get("data", n).get("backpackContents") or []):
        try:
            idx[uuid_from_ints(e["uuid"])] = e.get("contents") or {}
        except Exception:
            continue
    return idx


def bp_payload(c):
    """Contenido de una mochila (lo que guarda el mundo) listo para el visor."""
    inv, up = c.get("inventory") or {}, c.get("upgradeInventory") or {}
    items, ups = norm_items(inv.get("Items")), norm_items(up.get("Items"))
    top = lambda L: max([i["slot"] for i in L if isinstance(i["slot"], int)] + [-1]) + 1
    return dict(found=True, size=max(inv.get("Size") or 0, top(items)) or 27, items=items, upgrade_size=max(up.get("Size") or 0, top(ups)), upgrades=ups)


def mark_backpacks(n, idx):
    """Mochilas que lleva un jugador (dónde y si el mundo tiene sus datos)."""
    bps = find_backpacks(n)
    for b in bps:
        c = idx.get(b["uuid"]) if idx else None
        b["found"] = c is not None
        if c is not None:
            b["items"] = len((c.get("inventory") or {}).get("Items") or [])
    return bps


def find_key(o, key, depth=0):
    """Primer valor cuya clave sea `key`, esté donde esté (Curios lo guarda en ForgeCaps o en neoforge:attachments según la versión)."""
    if depth > 6:
        return None
    if isinstance(o, dict):
        if key in o:
            return o[key]
        for v in o.values():
            r = find_key(v, key, depth + 1) if isinstance(v, (dict, list)) else None
            if r is not None:
                return r
    elif isinstance(o, list):
        for v in o:
            r = find_key(v, key, depth + 1) if isinstance(v, (dict, list)) else None
            if r is not None:
                return r
    return None


def curios_from_nbt(n):
    """Slots de Curios API del jugador: [{id, size, items, cosmetics}] (id = anillo, collar, espalda...)."""
    root = find_key(n, "curios:inventory")
    out = []
    for c in (root.get("Curios") if isinstance(root, dict) else None) or []:
        if not isinstance(c, dict):
            continue
        h = c.get("StacksHandler") if isinstance(c.get("StacksHandler"), dict) else c
        st, co = h.get("Stacks") or {}, h.get("Cosmetics") or {}
        items, cos = norm_items(st.get("Items")), norm_items(co.get("Items"))
        top = max([i["slot"] for i in items if isinstance(i["slot"], int)] + [-1]) + 1
        out.append({"id": c.get("Identifier") or c.get("identifier") or "?", "size": max(st.get("Size") or 0, top), "items": items, "cosmetics": cos})
    return sorted((g for g in out if g["size"] or g["cosmetics"]), key=lambda g: g["id"])


def player_summary(n):
    return dict(inventory=norm_items(n.get("Inventory")), ender=norm_items(n.get("EnderItems")), curios=curios_from_nbt(n),
                health=n.get("Health"), food=n.get("foodLevel"), xp=n.get("XpLevel"),
                pos=[round(x, 1) for x in n.get("Pos", [])], dimension=n.get("Dimension"))


def player_dirs(name):
    d = server_dir(name)
    world = read_props(d).get("level-name", "world")
    return [p for p in (d / world / "playerdata", d / world / "players" / "data") if p.is_dir()]


@app.get("/api/servers/<name>/teams")
def teams(name):
    """Nombres de los teams del scoreboard (world/data/scoreboard.dat) para el autocompletado de la consola."""
    d = server_dir(name)
    out = []
    try:
        n = nbt_parse((d / read_props(d).get("level-name", "world") / "data" / "scoreboard.dat").read_bytes())
        out = [t["Name"] for t in (n.get("data", n).get("Teams") or []) if isinstance(t, dict) and t.get("Name")]
    except Exception:
        pass
    return jsonify(teams=sorted(set(out), key=str.lower))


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
            try:
                idx = bp_storage(name)
            except Exception:
                idx = None
            return jsonify(backpacks=mark_backpacks(n, idx), mtime=int(f.stat().st_mtime), **player_summary(n))
    abort(404, "sin datos de jugador")


@app.get("/api/servers/<name>/backpack/<uuid>")
def backpack(name, uuid):
    """Contenido de una mochila de Sophisticated Backpacks (la guarda el mundo, no el jugador)."""
    if not UUID_RE.match(uuid):
        abort(400)
    try:
        idx = bp_storage(name)
    except Exception as e:
        return jsonify(found=False, reason=f"no he podido leer sophisticatedbackpacks.dat: {e}")
    if idx is None:
        return jsonify(found=False, reason="No hay sophisticatedbackpacks.dat en el mundo (¿el servidor no tiene Sophisticated Backpacks o no se ha guardado todavía?).")
    c = idx.get(uuid.lower())
    if c is None:
        return jsonify(found=False, reason="Esta mochila no tiene datos en el mundo: nunca se ha abierto, el servidor aún no ha guardado, o es una mochila antigua ya limpiada por el mod.")
    return jsonify(**bp_payload(c))


PLAYER_FILES = [("playerdata", ".dat"), ("playerdata", ".dat_old"), ("players/data", ".dat"), ("players/data", ".dat_old")]
PLAYER_STATS = [("stats", ".json"), ("players/stats", ".json")]
PLAYER_ADV = [("advancements", ".json"), ("players/advancements", ".json")]


def usercache_name(name, u):
    try:
        for e in json.loads((server_dir(name) / "usercache.json").read_text(encoding="utf-8")):
            if e["uuid"].lower() == u:
                return e["name"]
    except Exception:
        pass
    return None


@app.delete("/api/servers/<name>/players/<uuid>")
def player_delete(name, uuid):
    """Borra los datos de un jugador (inventario, ender chest, posición...; opcionalmente estadísticas y logros).
    No se elimina nada del disco: los archivos se mueven a <servidor>/.panel-trash/jugadores/ para poder recuperarlos."""
    if not UUID_RE.match(uuid):
        abort(400)
    d, u = server_dir(name), uuid.lower()
    state, _ = unit_state(name)
    if state in BUSY_STATES:  # con el servidor encendido solo se borra a quien no está conectado (si no, se volverían a crear al guardar)
        st = collect_stats(name, {"playerlist"})
        if st["key"] == "starting":
            return jsonify(error="el servidor está arrancando: espera a que termine o apágalo"), 409
        if st["key"] == "on":
            who = usercache_name(name, u)
            if who and who in st["names"]:
                return jsonify(error=f"{who} está conectado: expúlsalo o apaga el servidor (al guardar se volverían a crear sus datos)"), 409
            if (st["online"] or 0) > len(st["names"]):
                return jsonify(error="no puedo comprobar si está conectado (el servidor no da la lista de jugadores): apaga el servidor antes"), 409
    world = d / read_props(d).get("level-name", "world")
    want = list(PLAYER_FILES)
    if request.args.get("stats") == "1":
        want += PLAYER_STATS
    if request.args.get("advancements") == "1":
        want += PLAYER_ADV
    found = [(world / sub / (u + ext), f"{sub}/{u}{ext}") for sub, ext in want if (world / sub / (u + ext)).is_file()]
    if not found:
        return jsonify(error="ese jugador no tiene datos guardados"), 404
    trash = d / ".panel-trash" / "jugadores" / f"{time.strftime('%Y%m%d-%H%M%S')}_{u}"
    for src, rel in found:
        dst = trash / rel
        dst.parent.mkdir(parents=True, exist_ok=True)
        shutil.move(str(src), str(dst))
    return jsonify(ok=True, deleted=[rel for _, rel in found], trash=str(trash.relative_to(d)))


# ================================================================ backups (mod Simple Backups y parecidos)
# Lista los backups (cuántos hay, cuánto pesan), deja previsualizar uno SIN extraerlo (datos del mundo, inventarios de los
# jugadores y un mapa cenital) y revertir a él. El mod guarda zips con la carpeta del mundo en <servidor>/simplebackups
# (en 1.21+ dentro de una subcarpeta con el nombre del mundo). También vale una carpeta con un mundo o un tar(.gz).
BACKUP_DIRS_DEFAULT = ["simplebackups", "backups", "backup"]
ARCHIVE_RE = re.compile(r"\.(zip|tar|tar\.gz|tgz|tar\.xz|tar\.bz2)$", re.I)
BACKUP_DATE_RE = re.compile(r"(\d{4})-(\d{2})-(\d{2})[_T. -](\d{2})[-.:h](\d{2})[-.:m](\d{2})")
MAX_MEMBER = 512 * 1024 * 1024  # lo máximo que se lee a memoria de un backup (una región .mca suele pesar < 30 MB)
_dsize, RESTORES = {}, {}


def dir_size(p):
    c = _dsize.get(str(p))
    if c and time.time() - c[0] < 60:
        return c[1]
    tot, stack = 0, [str(p)]
    while stack:
        try:
            with os.scandir(stack.pop()) as it:
                for e in it:
                    if e.is_dir(follow_symlinks=False):
                        stack.append(e.path)
                    elif e.is_file(follow_symlinks=False):
                        tot += e.stat().st_size
        except OSError:
            continue
    _dsize[str(p)] = (time.time(), tot)
    return tot


def backup_dirs():
    return [x for x in CFG.get("backup_dirs", BACKUP_DIRS_DEFAULT) if isinstance(x, str) and x and not x.startswith("/") and ".." not in x.split("/")]


def list_backups(name):
    d = server_dir(name).resolve()
    out, seen = [], set()

    def add(p, kind):
        rp = p.resolve()
        if rp in seen:
            return
        seen.add(rp)
        st = p.stat()
        ts = st.st_mtime
        m = BACKUP_DATE_RE.search(p.name)
        if m:
            try:
                ts = time.mktime(tuple(int(x) for x in m.groups()) + (0, 0, -1))
            except (ValueError, OverflowError):
                pass
        out.append({"id": rp.relative_to(d).as_posix(), "name": p.name, "kind": kind,
                    "size": dir_size(p) if kind == "dir" else st.st_size, "ts": int(ts), "mtime": int(st.st_mtime)})

    for bd in backup_dirs():
        base = d / bd
        if not base.is_dir() or not base.resolve().is_relative_to(d):
            continue
        for e in sorted(base.iterdir()):
            try:
                if e.is_file() and ARCHIVE_RE.search(e.name):
                    add(e, "archive")
                elif e.is_dir():
                    if (e / "level.dat").is_file():
                        add(e, "dir")
                    else:  # simplebackups/<mundo>/<fecha>.zip
                        for s2 in sorted(e.iterdir()):
                            if s2.is_file() and ARCHIVE_RE.search(s2.name):
                                add(s2, "archive")
                            elif s2.is_dir() and (s2 / "level.dat").is_file():
                                add(s2, "dir")
            except OSError:
                continue
    out.sort(key=lambda b: -b["ts"])
    return out


def find_backup(name, bid):
    for b in list_backups(name):
        if b["id"] == bid:
            return b
    abort(404, "ese backup ya no existe")


def clean_rel(n):
    n = n.replace("\\", "/").lstrip("/")
    while n.startswith("./"):
        n = n[2:]
    return n if n and ".." not in n.split("/") else None


class BackupSrc:
    """Un backup (carpeta, zip o tar) que se lee sin extraerlo. Las rutas son relativas a su raíz."""

    def __init__(self, path):
        self.path, self.z, self.t, self._files = path, None, None, None
        if path.is_dir():
            self.kind = "dir"
        elif path.name.lower().endswith(".zip"):
            self.kind, self.z = "zip", zipfile.ZipFile(path)
        else:
            self.kind, self.t = "tar", tarfile.open(path)

    def close(self):
        for x in (self.z, self.t):
            if x:
                x.close()

    def files(self):
        if self._files is None:
            f = {}
            if self.kind == "dir":
                for root, _, names in os.walk(self.path):
                    for n in names:
                        fp = Path(root) / n
                        if fp.is_file() and not fp.is_symlink():
                            f[fp.relative_to(self.path).as_posix()] = fp.stat().st_size
            elif self.kind == "zip":
                for i in self.z.infolist():
                    r = clean_rel(i.filename)
                    if r and not i.is_dir():
                        f[r] = i.file_size
            else:
                self._tm = {}
                for m in self.t.getmembers():
                    r = clean_rel(m.name)
                    if r and m.isfile():
                        f[r] = m.size
                        self._tm[r] = m
            self._files = f
        return self._files

    def open(self, rel):
        self.files()
        if rel not in self._files:
            raise FileNotFoundError(rel)
        if self.kind == "dir":
            return open(self.path / rel, "rb")
        if self.kind == "zip":
            for cand in (rel, "./" + rel):
                try:
                    return self.z.open(cand)
                except KeyError:
                    continue
            raise FileNotFoundError(rel)
        return self.t.extractfile(self._tm[rel])

    def read(self, rel):
        if self.files().get(rel, 0) > MAX_MEMBER:
            raise ValueError(f"{rel} es demasiado grande para previsualizarlo")
        with self.open(rel) as fh:
            return fh.read()

    def world_prefix(self):
        """Carpeta del mundo dentro del backup ('' si level.dat está en la raíz): el level.dat con la ruta más corta."""
        c = [r for r in self.files() if r == "level.dat" or r.endswith("/level.dat")]
        if not c:
            return None
        return min(c, key=lambda r: (r.count("/"), r))[:-len("level.dat")]


def open_backup(name, bid):
    b = find_backup(name, bid)
    try:
        src = BackupSrc(server_dir(name) / b["id"])
        pre = src.world_prefix()
    except Exception as e:
        abort(400, f"no puedo abrir el backup: {e}")
    if pre is None:
        src.close()
        abort(400, "ese backup no contiene un mundo (no hay level.dat)")
    return b, src, pre


@app.get("/api/servers/<name>/backups")
def backups(name):
    d = server_dir(name)
    lst = list_backups(name)
    try:
        free = shutil.disk_usage(d).free
    except OSError:
        free = None
    return jsonify(backups=lst, total=sum(b["size"] for b in lst), free=free, dirs=backup_dirs(), level=read_props(d).get("level-name", "world"),
                   restoring=RESTORES.get(name), bluemap=bm_status_info())


def level_info(src, pre):
    n = nbt_parse(src.read(pre + "level.dat"))
    dta = n.get("Data", n)
    sp = dta.get("spawn")
    spawn = sp["pos"] if isinstance(sp, dict) and isinstance(sp.get("pos"), list) else [dta.get("SpawnX"), dta.get("SpawnY"), dta.get("SpawnZ")]
    seed = dta.get("RandomSeed")
    if seed is None and isinstance(dta.get("WorldGenSettings"), dict):
        seed = dta["WorldGenSettings"].get("seed")
    return {"level_name": dta.get("LevelName"), "version": (dta.get("Version") or {}).get("Name"), "gamemode": dta.get("GameType"),
            "difficulty": dta.get("Difficulty"), "hardcore": bool(dta.get("hardcore")), "game_time": dta.get("Time"), "day_time": dta.get("DayTime"),
            "last_played": dta.get("LastPlayed"), "spawn": spawn, "seed": seed}


def backup_players(src, pre, name, with_pos=False):
    names = {}
    try:
        for e in json.loads((server_dir(name) / "usercache.json").read_text(encoding="utf-8")):
            names[e["uuid"].lower()] = e["name"]
    except Exception:
        pass
    out = {}
    for rel in src.files():
        for sub in ("playerdata/", "players/data/"):
            if rel.startswith(pre + sub) and rel.endswith(".dat") and "/" not in rel[len(pre + sub):]:
                u = rel[len(pre + sub):-4].lower()
                out[u] = {"uuid": u, "name": names.get(u, u)}
                if with_pos:  # última posición guardada en el backup
                    try:
                        n = nbt_parse(src.read(rel))
                        out[u].update(pos=[round(x, 1) for x in n.get("Pos", [])], dimension=n.get("Dimension"))
                    except Exception:
                        pass
    return sorted(out.values(), key=lambda x: x["name"].lower())


@app.get("/api/servers/<name>/backups/preview")
def backup_preview(name):
    b, src, pre = open_backup(name, request.args.get("f", ""))
    try:
        files = src.files()
        wf = [r for r in files if r.startswith(pre)]
        info = {}
        try:
            info = level_info(src, pre)
        except Exception as e:
            info = {"error": f"no puedo leer level.dat: {e}"}
        return jsonify(backup=b, level=info, players=backup_players(src, pre, name), world_files=len(wf),
                       world_size=sum(files[r] for r in wf), prefix=pre, has_map=bool(region_files(files, pre)))
    finally:
        src.close()


_bkbp = {}


def backup_bp_index(b, src, pre):
    """Mochilas (Sophisticated Backpacks) tal como estaban en el backup: <mundo>/data/sophisticatedbackpacks.dat."""
    key = (b["id"], b["size"], b["mtime"])
    if key in _bkbp:
        return _bkbp[key]
    cand = sorted((r for r in src.files() if r.startswith(pre + "data/") and r.endswith(".dat") and "sophisticatedbackpacks" in r.rsplit("/", 1)[-1]), key=lambda r: (r.count("/"), r))
    idx = bp_index(src.read(cand[0])) if cand else None
    if len(_bkbp) >= 3:
        _bkbp.pop(next(iter(_bkbp)))
    _bkbp[key] = idx
    return idx


@app.get("/api/servers/<name>/backups/backpack")
def backup_backpack(name):
    u = request.args.get("u", "").lower()
    if not UUID_RE.match(u):
        abort(400)
    b, src, pre = open_backup(name, request.args.get("f", ""))
    try:
        try:
            idx = backup_bp_index(b, src, pre)
        except Exception as e:
            return jsonify(found=False, reason=f"no he podido leer sophisticatedbackpacks.dat del backup: {e}")
        if idx is None:
            return jsonify(found=False, reason="Ese backup no trae sophisticatedbackpacks.dat (¿el mod no estaba o el backup no incluye la carpeta data del mundo?).")
        c = idx.get(u)
        if c is None:
            return jsonify(found=False, reason="Esta mochila no tenía datos en el mundo cuando se hizo el backup.")
        return jsonify(**bp_payload(c))
    finally:
        src.close()


@app.get("/api/servers/<name>/backups/player")
def backup_player(name):
    u = request.args.get("u", "").lower()
    if not UUID_RE.match(u):
        abort(400)
    b, src, pre = open_backup(name, request.args.get("f", ""))
    try:
        for sub in ("playerdata/", "players/data/"):
            if (pre + sub + u + ".dat") in src.files():
                n = nbt_parse(src.read(pre + sub + u + ".dat"))
                try:
                    idx = backup_bp_index(b, src, pre)
                except Exception:
                    idx = None
                return jsonify(**player_summary(n), mtime=b["ts"], backpacks=mark_backpacks(n, idx))
        abort(404, "ese jugador no está en el backup")
    finally:
        src.close()


# ---- claims de Open Parties and Claims (OpenPAC) dentro de un backup
# <mundo>/data/openpartiesandclaims/player-claims/<uuid>.nbt: {username, dimensions: {<dim>: {claims: [{state, positions: [{x, z}]}]}}} (x, z = chunk);
# el color y el nombre de cada dueño salen de player-configs/<uuid>.toml (playerConfig.claims.color / .name). El UUID 0 son los claims del
# servidor (serverconfig/openpartiesandclaims-server-claim-config.toml) y el UUID 1 los claims caducados.
OPAC_SERVER, OPAC_EXPIRED = "00000000-0000-0000-0000-000000000000", "00000000-0000-0000-0000-000000000001"
_bkclaims = {}


def opac_parse_color(raw):
    """Valor de claims.color en un .toml: número, "#RRGGBB" o "0xRRGGBB". None si no está."""
    if raw is None:
        return None
    try:
        if isinstance(raw, str):
            t = raw.strip().lower().lstrip("#")
            return int(t[2:] if t.startswith("0x") else t, 16) & 0xFFFFFF
        return int(raw) & 0xFFFFFF
    except (TypeError, ValueError):
        return None


def opac_auto_color(uid):
    """El color automático de OpenPAC (claims.color = 0): sale del hashCode() del UUID de Java, normalizado al canal más alto."""
    n = int(uid.replace("-", ""), 16)
    hilo = (n >> 64) ^ (n & 0xFFFFFFFFFFFFFFFF)
    h = ((hilo >> 32) & 0xFFFFFFFF) ^ (hilo & 0xFFFFFFFF)
    red, green, blue = (h >> 16) & 255, (h >> 8) & 255, h & 255
    mx = max(red, green, blue)
    if mx > 0:
        red, green, blue = int(red / mx * 255), int(green / mx * 255), int(blue / mx * 255)
    return ((red << 16) | (green << 8) | blue) or 0x010101


def opac_color(raw, uid, default_raw=None):
    """Color con el que el juego pinta los claims de ese dueño: el suyo; si no lo tiene, el del default-player-config; si es 0, el automático."""
    if uid in (OPAC_SERVER, OPAC_EXPIRED):
        v = opac_parse_color(raw)
        return "#%06x" % (v if v else 0xAA0000)  # ClaimsConstants.GLOBAL_CLAIM_DEFAULT_COLOR
    v = opac_parse_color(raw)
    if v is None:
        v = opac_parse_color(default_raw)
    if not v:
        v = opac_auto_color(uid)
    return "#%06x" % v


def opac_cfg(src, rel):
    try:
        import tomllib
        pc = tomllib.loads(src.read(rel).decode("utf-8", "replace")).get("playerConfig") or {}
        return (pc.get("claims") or {}).get("color"), (pc.get("claims") or {}).get("name") or ""
    except Exception:
        return None, ""


def opac_claims(b, src, pre):
    """Todos los claims del backup: [{uuid, name, color, dims: {dimension: [[chunkX, chunkZ], ...]}}] o None si no hay OpenPAC."""
    key = (b["id"], b["size"], b["mtime"])
    if key in _bkclaims:
        return _bkclaims[key]
    files = src.files()
    base = pre + "data/openpartiesandclaims/"
    cdir, kdir = base + "player-claims/", base + "player-configs/"
    cf = sorted(r for r in files if r.startswith(cdir) and r.endswith(".nbt") and "/" not in r[len(cdir):])
    owners = None
    if cf:
        owners = []
        dcfg_rel = pre + "serverconfig/openpartiesandclaims-default-player-config.toml"
        defcolor = opac_cfg(src, dcfg_rel)[0] if dcfg_rel in files else None
        for rel in cf:
            uid = rel[len(cdir):-4].lower()
            try:
                n = nbt_parse(src.read(rel))
            except Exception:
                continue
            dims = {}
            for dim, dd in (n.get("dimensions") or {}).items():
                pos = [[p["x"], p["z"]] for e in (dd.get("claims") or []) for p in (e.get("positions") or []) if "x" in p and "z" in p]
                if pos:
                    dims[dim] = pos
            if not dims:
                continue
            cfg = kdir + uid + ".toml"
            if uid == OPAC_SERVER:
                cfg = pre + "serverconfig/openpartiesandclaims-server-claim-config.toml"
            elif uid == OPAC_EXPIRED:
                cfg = pre + "serverconfig/openpartiesandclaims-expired-claim-config.toml"
            color, cname = opac_cfg(src, cfg) if cfg in files else (None, "")
            name = cname or n.get("username") or {OPAC_SERVER: "Servidor", OPAC_EXPIRED: "Claims caducados"}.get(uid) or uid[:8]
            owners.append({"uuid": uid, "name": str(name), "color": opac_color(color, uid, defcolor), "dims": dims})
    if len(_bkclaims) >= 3:
        _bkclaims.pop(next(iter(_bkclaims)))
    _bkclaims[key] = owners
    return owners


@app.get("/api/servers/<name>/backups/claims")
def backup_claims(name):
    b, src, pre = open_backup(name, request.args.get("f", ""))
    try:
        dim = request.args.get("dim", "minecraft:overworld")
        owners = opac_claims(b, src, pre)
        if owners is None:
            return jsonify(available=False)
        dims = defaultdict(int)
        for o in owners:
            for d, pos in o["dims"].items():
                dims[d] += len(pos)
        return jsonify(available=True, dims=dims, dim=dim, owners=[{"uuid": o["uuid"], "name": o["name"], "color": o["color"], "chunks": o["dims"][dim]} for o in owners if dim in o["dims"]])
    except Exception as e:
        return jsonify(available=False, error=str(e))
    finally:
        src.close()


MAP_SKIP = ("dim-1", "dim1", "nether", "the_end", "/end", "entities", "poi")


def region_files(files, pre):
    """{(rx, rz): ruta} de las regiones del overworld del backup."""
    pat = re.compile(r"^(.*)region/r\.(-?\d+)\.(-?\d+)\.mca$")
    groups = defaultdict(dict)
    for rel in files:
        m = pat.match(rel)
        if m and rel.startswith(pre) and not any(x in rel.lower() for x in MAP_SKIP):
            groups[m.group(1)][(int(m.group(2)), int(m.group(3)))] = rel
    return min(groups.values(), key=lambda g: len(next(iter(g.values()))), default={}) if groups else {}


def read_chunk(reg, cx, cz):
    off = struct.unpack_from(">I", reg, (((cz & 31) << 5) | (cx & 31)) * 4)[0]
    if not off:
        return None
    start = (off >> 8) * 4096
    length, comp = struct.unpack_from(">IB", reg, start)
    raw = reg[start + 5:start + 4 + length]
    if comp == 2:
        raw = zlib.decompress(raw)
    elif comp == 1:
        raw = gzip.decompress(raw)
    elif comp != 3:
        return None
    return nbt_parse(raw)


def unpack_bits(data, bits, count):
    """Índices empaquetados sin cruzar de un long a otro (1.16+)."""
    per, mask, out = 64 // bits, (1 << bits) - 1, []
    for w in data:
        w &= 0xFFFFFFFFFFFFFFFF
        for k in range(per):
            out.append((w >> (k * bits)) & mask)
            if len(out) >= count:
                return out
    return out


def chunk_surface(ch):
    """Para cada columna (z*16+x) del chunk: (nombre del bloque de la superficie, y, profundidad del agua). Solo formato 1.18+."""
    secs, hm = ch.get("sections"), (ch.get("Heightmaps") or {}).get("WORLD_SURFACE")
    if not secs or not hm:
        return None
    ys = [s["Y"] for s in secs if isinstance(s.get("Y"), int) and s.get("block_states")]
    if not ys:
        return None
    miny = min(ys) * 16
    # bits por altura: salen del tamaño del mapa de alturas (256 valores, sin cruzar de un long a otro)
    bits = next((b for b in range(4, 17) if -(-256 // (64 // b)) == len(hm)), None)
    if bits is None:
        return None
    heights = unpack_bits(hm, bits, 256)
    of = (ch.get("Heightmaps") or {}).get("OCEAN_FLOOR")
    floor = unpack_bits(of, bits, 256) if of and len(of) == len(hm) else heights  # sin él, profundidad 0
    by, cache, out = {s["Y"]: s for s in secs if isinstance(s.get("Y"), int)}, {}, []
    for i in range(256):
        y = miny + heights[i] - 1
        sec = by.get(y >> 4)
        bs = (sec or {}).get("block_states") or {}
        pal = bs.get("palette") or []
        dep = min(255, max(0, heights[i] - floor[i]))
        if not pal or heights[i] == 0:
            out.append((None, y, 0))
            continue
        if len(pal) == 1:
            out.append((pal[0].get("Name"), y, dep))
            continue
        k = y >> 4
        if k not in cache:
            cache[k] = unpack_bits(bs.get("data") or [], max(4, (len(pal) - 1).bit_length()), 4096)
        idx = cache[k]
        j = ((y & 15) * 16 + (i // 16)) * 16 + (i % 16)
        out.append((pal[idx[j]].get("Name") if j < len(idx) and idx[j] < len(pal) else None, y, dep))
    return out


def band_columns(args):
    """Procesa unas filas de chunks de una región (en un proceso aparte): devuelve (paleta, bloques, alturas) de esas filas."""
    reg, r0, r1 = args
    pal, pidx = [""], {"": 0}
    W = 512
    blocks, hts, deps = array.array("H", [0]) * ((r1 - r0) * 16 * W), array.array("h", [0]) * ((r1 - r0) * 16 * W), array.array("B", [0]) * ((r1 - r0) * 16 * W)
    found = 0
    for cz in range(r0, r1):
        for cx in range(32):
            try:
                col = chunk_surface(read_chunk(reg, cx, cz) or {})
            except Exception:
                col = None
            if not col:
                continue
            found += 1
            for i, (bn, y, dp) in enumerate(col):
                if bn is None:
                    continue
                if bn not in pidx:
                    pidx[bn] = len(pal)
                    pal.append(bn)
                o = ((cz - r0) * 16 + i // 16) * W + cx * 16 + i % 16
                blocks[o], hts[o], deps[o] = pidx[bn], y, dp
    return pal, blocks, hts, deps, found


_pool = None


def band_pool():
    """Procesos para el mapa: el trabajo de leer chunks es de CPU y en Python puro, así que se reparte entre los núcleos."""
    global _pool
    if _pool is None:
        import concurrent.futures
        import multiprocessing
        n = max(1, min(4, (os.cpu_count() or 2) - 1))
        _pool = concurrent.futures.ProcessPoolExecutor(max_workers=n, mp_context=multiprocessing.get_context("fork"))
    return _pool


MAPCACHE = DATA / "maptiles"
MAPCACHE_MAX = 400 * 1024 * 1024


def map_cache_prune():
    try:
        files = sorted((f for f in MAPCACHE.rglob("*.gz") if f.is_file()), key=lambda f: f.stat().st_mtime)
        tot = sum(f.stat().st_size for f in files)
        while files and tot > MAPCACHE_MAX:
            f = files.pop(0)
            tot -= f.stat().st_size
            f.unlink(missing_ok=True)
    except OSError:
        pass


def region_tile(src, rel, cache_file):
    """Una región entera (512x512 bloques) como JSON comprimido; se guarda en data/maptiles para no repetir el trabajo."""
    if cache_file.is_file():
        return cache_file.read_bytes()
    reg = src.read(rel)
    bands = [(reg, r0, r0 + 4) for r0 in range(0, 32, 4)]
    try:
        parts = list(band_pool().map(band_columns, bands))
    except Exception as e:  # sin procesos (p. ej. entorno restringido): se hace aquí
        print("mapa: sin procesos en paralelo:", e, flush=True)
        parts = [band_columns(b) for b in bands]
    pal, pidx = [""], {"": 0}
    blocks, hts, deps, found = array.array("H"), array.array("h"), array.array("B"), 0
    for ppal, pb, ph, pd, f in parts:
        remap = []
        for n in ppal:
            if n not in pidx:
                pidx[n] = len(pal)
                pal.append(n)
            remap.append(pidx[n])
        blocks.extend(array.array("H", (remap[v] for v in pb)))
        hts.extend(ph)
        deps.extend(pd)
        found += f
    data = gzip.compress(json.dumps({"palette": pal, "chunks": found, "blocks": base64.b64encode(blocks.tobytes()).decode(),
                                     "heights": base64.b64encode(hts.tobytes()).decode(), "depth": base64.b64encode(deps.tobytes()).decode()}).encode(), 5)
    cache_file.parent.mkdir(parents=True, exist_ok=True)
    cache_file.write_bytes(data)
    map_cache_prune()
    return data


def map_cache_dir(b):
    return MAPCACHE / hashlib.sha1(f"v2|{b['id']}|{b['size']}|{b['mtime']}".encode()).hexdigest()[:16]


@app.get("/api/servers/<name>/backups/mapinfo")
def backup_mapinfo(name):
    """Lo que necesita el visor del mapa: regiones que existen, spawn y dónde estaba cada jugador."""
    b, src, pre = open_backup(name, request.args.get("f", ""))
    try:
        files = src.files()
        regs = region_files(files, pre)
        try:
            sp = level_info(src, pre)["spawn"] or [0, 64, 0]
            spawn = [int(sp[0]), int(sp[2])]
        except Exception:
            spawn = [0, 0]
        return jsonify(regions=sorted(regs), spawn=spawn, players=backup_players(src, pre, name, with_pos=True))
    finally:
        src.close()


@app.get("/api/servers/<name>/backups/maptile")
def backup_maptile(name):
    try:
        rx, rz = int(request.args["rx"]), int(request.args["rz"])
    except (KeyError, ValueError):
        abort(400)
    b, src, pre = open_backup(name, request.args.get("f", ""))
    try:
        rel = region_files(src.files(), pre).get((rx, rz))
        if not rel:
            abort(404, "esa región no existe en el backup")
        data = region_tile(src, rel, map_cache_dir(b) / f"{rx}.{rz}.json.gz")
    except ValueError as e:
        abort(400, str(e))
    finally:
        src.close()
    return Response(data, mimetype="application/json", headers={"Content-Encoding": "gzip", "Cache-Control": "private, max-age=3600"})


# ---- mapa 3D con BlueMap (opcional): el CLI de BlueMap renderiza el mundo del backup (extraído a data/bluemap) y se abre su visor
# Hace falta el bluemap-cli.jar (config.json: "bluemap_cli") y el Java que pida esa versión (la 5.x pide Java 25). BlueMap
# descarga el cliente de Minecraft para sacar las texturas, así que pide aceptar el EULA de Mojang la primera vez.
BM_DIR = DATA / "bluemap"
BM_JOB = {}
BM_DIMS = {"overworld": ("minecraft:overworld", "Overworld", "#7dabff", 0.1, 55), "nether": ("minecraft:the_nether", "Nether", "#290000", 0.6, -10000), "end": ("minecraft:the_end", "End", "#080010", 0.6, -10000)}


def bm_cli():
    return Path(CFG.get("bluemap_cli") or BM_DIR / "bluemap-cli.jar")


_bm_req = {}


def bm_java_required(cli):
    """Versión de Java que pide el jar (sale del formato de clase de BlueMapCLI.class: 69 = Java 25)."""
    try:
        mt = cli.stat().st_mtime
        if _bm_req.get(str(cli), (0, 0))[0] == mt:
            return _bm_req[str(cli)][1]
        with zipfile.ZipFile(cli) as z:
            major = struct.unpack(">H", z.read("de/bluecolored/bluemap/cli/BlueMapCLI.class")[6:8])[0]
        _bm_req[str(cli)] = (mt, major - 44)
        return major - 44
    except Exception:
        return None


def bm_java_found(java):
    exe = shutil.which(java)
    if not exe:
        return None
    try:
        out = subprocess.run([exe, "-version"], capture_output=True, text=True, timeout=10)
        m = re.search(r'version "(\d+)(?:\.(\d+))?', out.stderr + out.stdout)
        if not m:
            return None
        return int(m.group(2)) if m.group(1) == "1" and m.group(2) else int(m.group(1))  # "1.8.0" = Java 8
    except Exception:
        return None


def bm_status_info():
    cli, java = bm_cli(), CFG.get("bluemap_java", "java")
    have = cli.is_file()
    req, found = (bm_java_required(cli) if have else None), bm_java_found(java)
    msg = ""
    if not have:
        msg = f"no encuentro el jar de BlueMap CLI en {cli}"
    elif found is None:
        msg = f"no encuentro «{java}» (esa versión de BlueMap pide Java {req or '?'})"
    elif req and found < req:
        msg = f"esa versión de BlueMap pide Java {req} o superior y «{java}» es Java {found}"
    try:
        ver = (BM_DIR / "cli-version.txt").read_text().strip() if have else ""
    except OSError:
        ver = ""
    return {"ok": not msg, "cli": str(cli), "msg": msg, "have_cli": have, "version": ver, "java_required": req, "java_found": found}


BM_RELEASES = "https://github.com/BlueMap-Minecraft/BlueMap/releases"


@app.post("/api/bluemap/install")
def bluemap_install():
    """Descarga el bluemap-cli.jar de la última versión publicada en GitHub (al sitio de «bluemap_cli», por defecto data/bluemap)."""
    origin = request.headers.get("Origin", "")
    if origin and urllib.parse.urlparse(origin).netloc != request.host:
        return jsonify(error="petición rechazada (origen distinto)"), 403
    if not (request.get_json(silent=True) or {}).get("confirm"):
        return jsonify(error="falta la confirmación"), 400
    try:
        with urllib.request.urlopen(urllib.request.Request(BM_RELEASES + "/latest", headers={"User-Agent": "mcpanel"}), timeout=30) as r:
            tag = r.geturl().rstrip("/").rsplit("/", 1)[-1]  # .../releases/tag/v5.31
        if not re.fullmatch(r"v?[\w.\-]+", tag):
            return jsonify(error="no he podido saber cuál es la última versión de BlueMap"), 502
        url = f"{BM_RELEASES}/download/{tag}/bluemap-{tag.lstrip('v')}-cli.jar"
        with urllib.request.urlopen(urllib.request.Request(url, headers={"User-Agent": "mcpanel"}), timeout=180) as r:
            data = r.read(200 * 1024 * 1024)
    except Exception as e:
        return jsonify(error=f"no he podido descargar BlueMap CLI desde GitHub: {e}"), 502
    dest = bm_cli()
    try:
        dest.parent.mkdir(parents=True, exist_ok=True)
        tmp = dest.with_suffix(".part")
        tmp.write_bytes(data)
        with zipfile.ZipFile(tmp) as z:  # que sea de verdad el CLI y no una página de error
            z.getinfo("de/bluecolored/bluemap/cli/BlueMapCLI.class")
        tmp.replace(dest)
        BM_DIR.mkdir(parents=True, exist_ok=True)
        (BM_DIR / "cli-version.txt").write_text(tag)
    except Exception as e:
        return jsonify(error=f"el archivo descargado no es el CLI de BlueMap o no se puede guardar en {dest}: {e}"), 500
    return jsonify(installed=True, **bm_status_info())


# Modos: lo que más tarda es renderizar todo el mundo y las tres dimensiones, así que por defecto solo se hace un radio alrededor del spawn y
# de los jugadores, solo el overworld y solo la vista plana (sin la capa hires 3D, que es lo más lento).
BM_MODES = {
    "fast": {"label": "Rápido", "radius": 1500, "dims": ["overworld"], "flat_only": True},
    "normal": {"label": "Normal", "radius": 4000, "dims": ["overworld"], "flat_only": False},
    "full": {"label": "Completo", "radius": 0, "dims": ["overworld", "nether", "end"], "flat_only": False},
}
BM_REGION_DIRS = {"overworld": ("region/", "dimensions/minecraft/overworld/region/"), "nether": ("DIM-1/region/", "dimensions/minecraft/the_nether/region/"),
                  "end": ("DIM1/region/", "dimensions/minecraft/the_end/region/")}
BM_REGION_RE = re.compile(r"^(.*/)?r\.(-?\d+)\.(-?\d+)\.mca$")


def bm_threads():
    return int(CFG.get("bluemap_threads") or max(2, (os.cpu_count() or 4) - 2))


def bm_boxes(radius, centers):
    """Cajas (min-x, max-x, min-z, max-z) de `radius` bloques alrededor de cada punto; vacías si no hay límite."""
    if not radius:
        return []
    return [(int(x) - radius, int(x) + radius, int(z) - radius, int(z) + radius) for x, z in centers]


def bm_region_wanted(rx, rz, boxes):
    if not boxes:
        return True
    x0, z0 = rx * 512, rz * 512
    return any(b[0] <= x0 + 511 and b[1] >= x0 and b[2] <= z0 + 511 and b[3] >= z0 for b in boxes)


def bm_hocon_str(x):
    return json.dumps(str(x), ensure_ascii=False)


def bm_claim_markers(owners, dim, q):
    """Un marcador «shape» por rectángulo de chunks claimeados (se unen los chunks de una fila y las filas iguales seguidas)."""
    out, n = [], 0
    for o in owners or []:
        chunks = o["dims"].get(dim)
        if not chunks:
            continue
        rows = defaultdict(list)
        for x, z in sorted(set(map(tuple, chunks))):
            rows[z].append(x)
        runs = {}
        for z, xs in rows.items():
            a = xs[0]
            for i, x in enumerate(xs):
                if i + 1 == len(xs) or xs[i + 1] != x + 1:
                    runs.setdefault((a, x), []).append(z)
                    if i + 1 < len(xs):
                        a = xs[i + 1]
        rects = []
        for (xa, xb), zs in runs.items():
            zs.sort()
            za = zb = zs[0]
            for z in zs[1:] + [None]:
                if z is not None and z == zb + 1:
                    zb = z
                    continue
                rects.append((xa, xb, za, zb))
                if z is not None:
                    za = zb = z
        r, g, b = (int(o["color"][i:i + 2], 16) for i in (1, 3, 5))
        for xa, xb, za, zb in rects:
            if n >= 5000:
                return out
            x0, x1, z0, z1 = xa * 16, (xb + 1) * 16, za * 16, (zb + 1) * 16
            n += 1
            out.append(f'      "{o["uuid"][:8]}-{n}": {{ type: "shape", label: {q(o["name"])}, position: {{ x: {x0}, y: 64, z: {z0} }}, shape: [ {{ x: {x0}, z: {z0} }}, {{ x: {x1}, z: {z0} }}, {{ x: {x1}, z: {z1} }}, {{ x: {x0}, z: {z1} }} ], shape-y: 64, line-width: 0, '
                       f'line-color: {{ r: {r}, g: {g}, b: {b}, a: 0 }}, fill-color: {{ r: {r}, g: {g}, b: {b}, a: 0.3 }}, depth-test: false, listed: false, sorting: 0, min-distance: 0, max-distance: 10000000 }}')
    return out


def bm_write_config(root, port, dims, players, claims=None, mode="fast", boxes=None):
    cfg = root / "config"
    (cfg / "maps").mkdir(parents=True, exist_ok=True)
    (cfg / "storages").mkdir(exist_ok=True)
    (root / "logs").mkdir(exist_ok=True)
    (BM_DIR / "data").mkdir(parents=True, exist_ok=True)
    q = bm_hocon_str
    (cfg / "core.conf").write_text(f'accept-download: true\ndata: {q(BM_DIR / "data")}\nrender-thread-count: {bm_threads()}\nmetrics: false\nlog: {{ file: {q(root / "logs" / "core.log")}, append: false }}\n', encoding="utf-8")
    (cfg / "webapp.conf").write_text(f'enabled: true\nwebroot: {q(root / "web")}\nupdate-settings-file: true\nuse-cookies: false\n', encoding="utf-8")
    (cfg / "webserver.conf").write_text(f'enabled: true\nwebroot: {q(root / "web")}\nip: {q(CFG.get("bluemap_bind", "0.0.0.0"))}\nport: {port}\nsse-enabled: false\nlog: {{ file: {q(root / "logs" / "web.log")}, append: false }}\n', encoding="utf-8")
    (cfg / "storages" / "file.conf").write_text(f'storage-type: file\nroot: {q(root / "web" / "maps")}\ncompression: gzip\n', encoding="utf-8")
    for old in (cfg / "maps").glob("*.conf"):
        old.unlink()
    for i, (mid, (dim, label, sky, amb, caves)) in enumerate(dims.items()):
        marks = ",\n".join(f'      {q(p["uuid"])}: {{ type: "poi", position: {{ x: {p["pos"][0]}, y: {p["pos"][1]}, z: {p["pos"][2]} }}, label: {q(p["name"])}, sorting: 0, listed: true, icon: "assets/poi.svg", anchor: {{ x: 25, y: 45 }}, min-distance: 0, max-distance: 10000000 }}'
                           for p in players if p.get("pos") and len(p["pos"]) == 3 and (p.get("dimension") or "minecraft:overworld") == dim)
        sets_l = []
        if marks:
            sets_l.append(f'  players: {{ label: "Jugadores (última posición guardada)", toggleable: true, default-hidden: false, sorting: 0, markers: {{\n{marks}\n  }} }}')
        cm = bm_claim_markers(claims, dim, q)
        if cm:
            sets_l.append('  claims: { label: "Claims (OpenPAC)", toggleable: true, default-hidden: false, sorting: 1, markers: {\n' + "\n".join(cm) + '\n  } }')
        sets = "marker-sets: {\n" + "\n".join(sets_l) + "\n}\n" if sets_l else "marker-sets: {}\n"
        mask = "render-mask: [ { }, { subtract: true, min-y: 90, max-y: 127 } ]\n" if mid == "nether" else ""
        if boxes and mid == "overworld":  # solo se renderiza el radio pedido
            mask = "render-mask: [\n" + ",\n".join(f"  {{ min-x: {a}, max-x: {b}, min-z: {c}, max-z: {d} }}" for a, b, c, d in boxes) + "\n]\n"
        if BM_MODES[mode]["flat_only"]:  # sin la capa hires ni las vistas 3D: mucho más rápido y ocupa mucho menos
            mask += "enable-hires: false\nenable-perspective-view: false\nenable-free-flight-view: false\n"
        (cfg / "maps" / f"{mid}.conf").write_text(f'world: {q(root / "world")}\ndimension: {q(dim)}\nname: {q(label)}\nsorting: {i}\nsky-color: {q(sky)}\nvoid-color: "#000000"\nambient-light: {amb}\nremove-caves-below-y: {caves}\n{mask}storage: "file"\n{sets}', encoding="utf-8")


def bm_extract(src, pre, dest, st, dims, boxes):
    """Extrae solo lo que BlueMap lee: level.dat y las regiones (dentro del radio, si lo hay) de las dimensiones pedidas."""
    files = src.files()
    picks, have = [], set()
    for r in files:
        if not r.startswith(pre):
            continue
        rel = r[len(pre):]
        if rel == "level.dat":
            picks.append(r)
            continue
        m = BM_REGION_RE.match(rel)
        if not m:
            continue
        for dim, dirs in BM_REGION_DIRS.items():
            if dim in dims and (m.group(1) or "") in dirs:
                have.add(dim)
                if bm_region_wanted(int(m.group(2)), int(m.group(3)), boxes if dim == "overworld" else []):
                    picks.append(r)
    total = sum(files[r] for r in picks)
    if shutil.disk_usage(BM_DIR).free < total * 1.3 + 256 * 1024 * 1024:
        raise RuntimeError(f"no hay espacio para extraer el mundo ({total / 1e9:.1f} GB)")
    st.update(state="extracting", total=total, done=0, regions=len(picks) - 1, msg=f"Extrayendo {len(picks) - 1} regiones del backup...")
    dest = dest.resolve()
    for rel in picks:
        out = (dest / rel[len(pre):]).resolve()
        if not out.is_relative_to(dest):
            continue
        out.parent.mkdir(parents=True, exist_ok=True)
        with src.open(rel) as fi, open(out, "wb") as fo:
            while True:
                chunk = fi.read(1 << 20)
                if not chunk:
                    break
                fo.write(chunk)
                st["done"] += len(chunk)
    return have


def bm_free_port():
    base = int(CFG.get("bluemap_port", 8100))
    for p in range(base, base + 50):
        with socket.socket() as sk:
            if sk.connect_ex(("127.0.0.1", p)) != 0:
                return p
    raise RuntimeError("no hay un puerto libre para el visor de BlueMap")


def bm_tail(path, n=8):
    try:
        return "\n".join(Path(path).read_text(encoding="utf-8", errors="replace").splitlines()[-n:])
    except OSError:
        return ""


def bm_stop(job=None):
    job = job or BM_JOB.get("cur")
    if not job:
        return
    job["stopping"] = True
    for k in ("render", "web"):
        pr = job.get(k)
        if pr and pr.poll() is None:
            pr.terminate()
            try:
                pr.wait(8)
            except subprocess.TimeoutExpired:
                pr.kill()
    shutil.rmtree(job["root"] / "world", ignore_errors=True)  # el mundo extraído solo hace falta para renderizar
    job["state"] = "stopped"
    job["msg"] = "BlueMap cerrado"


def bm_run(job, name, bid, accept, mode="fast"):
    root, st = job["root"], job
    mc = BM_MODES[mode]
    try:
        b, src, pre = open_backup(name, bid)
        try:
            players = backup_players(src, pre, name, with_pos=True)
            try:  # centros del radio: el spawn y la última posición de cada jugador en el overworld
                sp = level_info(src, pre)["spawn"] or [0, 0, 0]
                centers = [(sp[0], sp[2])]
            except Exception:
                centers = [(0, 0)]
            centers += [(p["pos"][0], p["pos"][2]) for p in players if p.get("pos") and len(p["pos"]) == 3 and (p.get("dimension") or "minecraft:overworld") == "minecraft:overworld"]
            boxes = bm_boxes(mc["radius"], centers)
            try:
                claims = opac_claims(b, src, pre)  # los claims de OpenPAC salen como marcadores
            except Exception:
                claims = None
            done = (root / "done").is_file() and (root / "web" / "index.html").is_file()
            if not done:
                shutil.rmtree(root / "world", ignore_errors=True)
                root.mkdir(parents=True, exist_ok=True)
                have = bm_extract(src, pre, root / "world", st, mc["dims"], boxes)
        finally:
            src.close()
        dims = {"overworld": BM_DIMS["overworld"]}
        if done:  # ya renderizado antes: solo se abre el visor
            dims = {m.stem: BM_DIMS[m.stem] for m in (root / "config" / "maps").glob("*.conf") if m.stem in BM_DIMS} or dims
        else:
            dims = {d: BM_DIMS[d] for d in mc["dims"] if d in have} or dims
        port = bm_free_port()
        job["port"] = port
        bm_write_config(root, port, dims, players, claims, mode, boxes)
        java, cli = CFG.get("bluemap_java", "java"), str(bm_cli())
        env = {**os.environ}
        low = lambda: os.nice(10)  # el panel y el servidor de Minecraft primero
        if not done:
            st.update(state="rendering", msg=f"Renderizando ({mc['label']}, {bm_threads()} hilos; la primera vez descarga los recursos de Minecraft)...")
            job["render"] = subprocess.Popen([java, f"-Xmx{CFG.get('bluemap_xmx', '3G')}", "-jar", cli, "-c", str(root / "config"), "-r"],
                                             cwd=root, stdout=open(root / "logs" / "render.out", "w"), stderr=subprocess.STDOUT, preexec_fn=low, env=env)
            t0 = time.time()
            while not (root / "web" / "index.html").is_file():  # el render genera la web al empezar
                if job["render"].poll() is not None or time.time() - t0 > 300:
                    break
                time.sleep(1)
        if (root / "web" / "index.html").is_file():
            job["web"] = subprocess.Popen([java, "-Xmx256M", "-jar", cli, "-c", str(root / "config"), "-w"],
                                          cwd=root, stdout=open(root / "logs" / "web.out", "w"), stderr=subprocess.STDOUT, env=env)
            job["web_ok"] = True
        if not done:
            rc = job["render"].wait()
            if job.get("stopping"):
                return
            if rc != 0:
                raise RuntimeError(f"BlueMap terminó con error ({rc}):\n" + bm_tail(root / "logs" / "render.out"))
            (root / "done").write_text(str(int(time.time())))
            shutil.rmtree(root / "world", ignore_errors=True)
        if not job.get("web"):
            raise RuntimeError("BlueMap no generó la web:\n" + bm_tail(root / "logs" / "render.out"))
        st.update(state="ready", msg="Listo")
    except Exception as e:
        if not job.get("stopping"):
            st.update(state="error", msg=str(e))


atexit.register(lambda: bm_stop())  # al cerrar el panel no se queda ningún BlueMap huérfano


@app.post("/api/servers/<name>/backups/bluemap")
def backup_bluemap_start(name):
    server_dir(name)
    body = request.get_json(silent=True) or {}
    bid = str(body.get("f", ""))
    b = find_backup(name, bid)
    info = bm_status_info()
    if not info["ok"]:
        return jsonify(error=info["msg"]), 400
    if not body.get("accept"):
        return jsonify(error="hay que aceptar que BlueMap descargue el cliente de Minecraft (EULA de Mojang)"), 400
    mode = body.get("mode", "fast")
    if mode not in BM_MODES:
        abort(400)
    cur = BM_JOB.get("cur")
    key = f"{map_cache_dir(b).name}-{mode}"
    if cur and cur["key"] == key and cur["state"] in ("starting", "extracting", "rendering", "ready"):
        return jsonify(ok=True)
    if cur:
        bm_stop(cur)
    BM_DIR.mkdir(parents=True, exist_ok=True)
    job = {"key": key, "root": BM_DIR / key, "state": "starting", "msg": "Preparando...", "backup": bid, "mode": mode, "server": name, "started": int(time.time()), "done": 0, "total": 0}
    BM_JOB["cur"] = job
    threading.Thread(target=bm_run, args=(job, name, bid, True, mode), daemon=True).start()
    ttl = float(CFG.get("bluemap_max_minutes", 120)) * 60
    t = threading.Timer(ttl, lambda: bm_stop(job) if BM_JOB.get("cur") is job else None)
    t.daemon = True
    t.start()
    return jsonify(ok=True)


@app.get("/api/servers/<name>/backups/bluemap")
def backup_bluemap_status(name):
    server_dir(name)
    job = BM_JOB.get("cur")
    info = bm_status_info()
    if not job or job["server"] != name:
        return jsonify(state="idle", setup=info)
    out = {k: job.get(k) for k in ("state", "msg", "port", "backup", "done", "total", "started", "mode", "regions")}
    out["log"] = bm_tail(job["root"] / "logs" / "render.out", 6) if job["state"] in ("rendering", "error") else ""
    pcts = re.findall(r"(\d{1,3}(?:[.,]\d+)?)\s*%", bm_tail(job["root"] / "logs" / "render.out", 30)) if job["state"] == "rendering" else []
    out["progress"] = float(pcts[-1].replace(",", ".")) if pcts else None  # el último porcentaje que escribió BlueMap
    out["modes"] = {k: v["label"] for k, v in BM_MODES.items()}
    out["web_ready"] = bool(job.get("web_ok"))
    return jsonify(**out, setup=info)


@app.delete("/api/servers/<name>/backups/bluemap")
def backup_bluemap_stop(name):
    server_dir(name)
    bm_stop()
    return jsonify(ok=True)


# ---- revertir
def restore_job(name, bid, mode):
    st = RESTORES[name]
    tmp = None
    try:
        d = server_dir(name)
        b, src, pre = open_backup(name, bid)
        try:
            level = read_props(d).get("level-name", "world")
            files = src.files()
            subs = ("playerdata/", "players/", "stats/", "advancements/")
            picks = [r for r in files if r.startswith(pre) and (mode == "world" or r[len(pre):].startswith(subs))]
            if not picks:
                raise RuntimeError("el backup no tiene datos de jugadores que restaurar" if mode == "players" else "el backup está vacío")
            total = sum(files[r] for r in picks)
            free = shutil.disk_usage(d).free
            if free < total * 1.1 + 64 * 1024 * 1024:
                raise RuntimeError(f"no hay espacio: hacen falta {total / 1e9:.1f} GB libres y hay {free / 1e9:.1f} GB")
            stamp = time.strftime("%Y%m%d-%H%M%S")
            tmp = d / f".panel-restore-{stamp}"
            st.update(state="extracting", total=total, done=0, msg="Extrayendo el backup...")
            for rel in picks:
                out = (tmp / rel[len(pre):]).resolve()
                if not out.is_relative_to(tmp.resolve()):
                    continue
                out.parent.mkdir(parents=True, exist_ok=True)
                with src.open(rel) as fi, open(out, "wb") as fo:
                    while True:
                        chunk = fi.read(1 << 20)
                        if not chunk:
                            break
                        fo.write(chunk)
                        st["done"] += len(chunk)
            st.update(state="swapping", msg="Guardando el mundo actual en la papelera y poniendo el del backup...")
            trash = d / ".panel-trash" / "mundos" / f"{stamp}_{level}"
            world = d / level
            if mode == "world":
                if world.exists():
                    trash.mkdir(parents=True, exist_ok=True)
                    shutil.move(str(world), str(trash / level))
                shutil.move(str(tmp), str(world))
            else:
                world.mkdir(exist_ok=True)
                for top in sorted(tmp.iterdir()):
                    dest = world / top.name
                    if dest.exists():
                        trash.mkdir(parents=True, exist_ok=True)
                        shutil.move(str(dest), str(trash / top.name))
                    shutil.move(str(top), str(dest))
            tmp_left = tmp
            if tmp_left.exists():
                shutil.rmtree(tmp_left, ignore_errors=True)
            st.update(state="done", msg="Listo. " + (f"El mundo anterior está en .panel-trash/mundos/{stamp}_{level}" if mode == "world" else "Los datos de jugadores anteriores están en .panel-trash/mundos/"), trash=f".panel-trash/mundos/{stamp}_{level}")
        finally:
            src.close()
    except Exception as e:
        if tmp and tmp.exists():
            shutil.rmtree(tmp, ignore_errors=True)
        st.update(state="error", msg=str(e))
    st["finished"] = int(time.time())


@app.post("/api/servers/<name>/backups/restore")
def backup_restore(name):
    server_dir(name)
    body = request.get_json(silent=True) or {}
    bid, mode = str(body.get("f", "")), body.get("mode", "world")
    if mode not in ("world", "players"):
        abort(400)
    find_backup(name, bid)
    state, _ = unit_state(name)
    if state in BUSY_STATES:
        return jsonify(error="apaga el servidor antes de revertir: si está encendido volvería a escribir encima del mundo restaurado"), 409
    cur = RESTORES.get(name)
    if cur and cur.get("state") in ("starting", "extracting", "swapping"):
        return jsonify(error="ya hay una restauración en marcha"), 409
    RESTORES[name] = {"state": "starting", "msg": "Preparando...", "done": 0, "total": 0, "backup": bid, "mode": mode, "started": int(time.time())}
    threading.Thread(target=restore_job, args=(name, bid, mode), daemon=True).start()
    return jsonify(ok=True)


@app.get("/api/servers/<name>/backups/restore")
def backup_restore_status(name):
    server_dir(name)
    return jsonify(RESTORES.get(name) or {"state": "idle"})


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


# ---------------------------------------------------------------- modelos 3D de los bloques
# El navegador dibuja el icono en 3D (vista isométrica de la pantalla de inventario del juego) a partir del modelo del item:
# aquí se resuelve ese modelo (definición del item -> model json -> cadena de "parent", con las texturas ya resueltas)
# buscándolo en los jars de los mods, en "assets_jars" y, para vanilla, descargándolo (se guarda en data/icons/_a).
ASSET_REL_RE = re.compile(r"^[a-z0-9_./-]+$")
_jar_all, _model_cache = {}, {}
GUI_DEFAULT = {"rotation": [30, 225, 0], "translation": [0, 0, 0], "scale": [0.625, 0.625, 0.625]}


def jar_all_names(path):
    mt = path.stat().st_mtime
    c = _jar_all.get(str(path))
    if c and c[0] == mt:
        return c[1]
    with zipfile.ZipFile(path) as z:
        names = {n for n in z.namelist() if n.startswith("assets/")}
    _jar_all[str(path)] = (mt, names)
    return names


def mod_asset_bytes(server, ns, rel):
    """Un archivo de assets/<ns>/<rel> (modelo o textura): caché -> jars de mods y assets_jars -> descarga (solo vanilla)."""
    if not (ICON_RE.match(ns) and ASSET_REL_RE.match(rel) and ".." not in rel):
        return None
    f = ICONS / "_a" / ns / rel
    if f.is_file():
        return f.read_bytes()
    want = f"assets/{ns}/{rel}"
    jars = []
    mods_dir = ROOT / server / "mods"
    if mods_dir.is_dir():
        jars += sorted(mods_dir.glob("*.jar"))
    jars += [Path(x) for x in CFG.get("assets_jars", []) if Path(x).is_file()]
    for jar in jars:
        try:
            if want in jar_all_names(jar):
                with zipfile.ZipFile(jar) as z:
                    return z.read(want)
        except Exception:
            continue
    if ns != "minecraft":
        return None
    miss = ICONS / "_a" / ns / (rel + ".miss")
    if miss.is_file() and time.time() - miss.stat().st_mtime < 6 * 3600:
        return None
    v = assets_version(server)
    if not v:
        return None
    try:
        data = _get(f"{ASSETS_REPO}/{v}/assets/minecraft/{rel}")
    except urllib.error.HTTPError:
        miss.parent.mkdir(parents=True, exist_ok=True)
        miss.touch()
        return None
    except Exception:
        return None
    f.parent.mkdir(parents=True, exist_ok=True)
    f.write_bytes(data)
    return data


def asset_json(server, ns, rel):
    raw = mod_asset_bytes(server, ns, rel)
    if not raw:
        return None
    try:
        j = json.loads(raw.decode("utf-8-sig"))
        return j if isinstance(j, dict) else None
    except Exception:
        return None


def split_ref(ref, default="minecraft"):
    ref = str(ref)
    ns, _, path = ref.rpartition(":")
    return (ns or default), path


def pick_item_model(node, depth=0):
    """Del árbol de una definición de item (items/<id>.json, 1.21.4+) saca un modelo: el de por defecto de cada tipo."""
    if not isinstance(node, dict) or depth > 8:
        return None
    t = str(node.get("type", "")).replace("minecraft:", "")
    if t == "model":
        return node.get("model")
    if t == "special":
        return node.get("base")
    if t == "composite":
        for m in node.get("models") or []:
            r = pick_item_model(m, depth + 1)
            if r:
                return r
        return None
    cands = []
    if t == "condition":
        cands = [node.get("on_false"), node.get("on_true")]
    elif t == "select":
        cands = [node.get("fallback")] + [c.get("model") for c in node.get("cases") or [] if isinstance(c, dict)]
    elif t == "range_dispatch":
        cands = [node.get("fallback")] + [c.get("model") for c in node.get("entries") or [] if isinstance(c, dict)]
    else:
        cands = [node.get("fallback")]
    for c in cands:
        r = pick_item_model(c, depth + 1)
        if r:
            return r
    return None


def resolve_model(server, ref, depth=0):
    """Resuelve un modelo siguiendo "parent": {textures, elements, display, gui_light, builtin}. Lo del hijo manda sobre lo del padre."""
    ns, path = split_ref(ref)
    if depth > 12:
        return None
    if path in ("builtin/generated", "builtin/entity", "builtin/missing", "builtin/compass", "builtin/clock"):
        return {"textures": {}, "elements": None, "display": {}, "gui_light": None, "builtin": path.split("/")[1]}
    j = asset_json(server, ns, f"models/{path}.json")
    if j is None:
        return None
    par = j.get("parent")
    base = resolve_model(server, par, depth + 1) if par else {"textures": {}, "elements": None, "display": {}, "gui_light": None, "builtin": None}
    if base is None:
        return None
    out = {"textures": dict(base["textures"]), "elements": base["elements"], "display": dict(base["display"]),
           "gui_light": base["gui_light"], "builtin": base["builtin"]}
    if isinstance(j.get("textures"), dict):
        for k, v in j["textures"].items():
            if isinstance(v, dict):  # formato nuevo: {"sprite": "ns:ruta", "force_translucent": true}
                v = v.get("sprite")
            if isinstance(v, str):
                out["textures"][k] = v
    if isinstance(j.get("elements"), list):
        out["elements"] = j["elements"]
    if isinstance(j.get("display"), dict):
        for k, v in j["display"].items():
            if isinstance(v, dict):
                out["display"][k] = {**out["display"].get(k, {}), **v}
    if j.get("gui_light") in ("front", "side"):
        out["gui_light"] = j["gui_light"]
    if j.get("loader"):  # geometrías propias de un mod (obj, multipart...): no sabemos dibujarlas
        out["builtin"] = out["builtin"] or "loader"
    return out


def deref_texture(tex, textures):
    """"#side" -> "mod:block/side" siguiendo las variables; None si no se resuelve."""
    for _ in range(12):
        if not isinstance(tex, str):
            return None
        if tex.startswith("#"):
            tex = textures.get(tex[1:])
            continue
        ns, path = split_ref(tex)
        return f"{ns}:{path}"
    return None


def find_geo(server, ns, name):
    """Modelo GeckoLib (assets/<ns>/geo/**/<name>.geo.json) de un item, si lo tiene: GeckoLib los dibuja con su propio renderizador."""
    mods_dir = ROOT / server / "mods"
    jars = sorted(mods_dir.glob("*.jar")) if mods_dir.is_dir() else []
    jars += [Path(x) for x in CFG.get("assets_jars", []) if Path(x).is_file()]
    want, tail = f"assets/{ns}/geo/", f"/{name}.geo.json"
    for jar in jars:
        try:
            for n in jar_all_names(jar):
                if n.startswith(want) and n.endswith(tail):
                    return n[len("assets/" + ns + "/"):]
        except Exception:
            continue
    return None


def item_model(server, ns, name):
    """Descripción del modelo de un item para dibujarlo en 3D en el navegador (o {"kind": "flat"} si es plano o no se sabe)."""
    key = (server, ns, name)
    hit = _model_cache.get(key)
    if hit and time.time() - hit[0] < 300:
        return hit[1]
    ref = None
    d = asset_json(server, ns, f"items/{name}.json")
    if d:
        ref = pick_item_model(d.get("model"))
    if not ref:
        ref = f"{ns}:item/{name}" if mod_asset_bytes(server, ns, f"models/item/{name}.json") else f"{ns}:block/{name}"
    res = {"kind": "flat"}
    try:
        m = resolve_model(server, ref)
        if (not m or m["builtin"] in ("entity", "loader") or not m["elements"]) and find_geo(server, ns, name):
            res = {"kind": "geo"}  # modelo GeckoLib: su textura es un atlas desplegado, no un icono
        elif m and m["elements"] and not m["builtin"]:
            faces_tex, elements = set(), []
            for e in m["elements"][:64]:
                if not (isinstance(e, dict) and isinstance(e.get("from"), list) and isinstance(e.get("to"), list)):
                    continue
                faces = {}
                for fn, fd in (e.get("faces") or {}).items():
                    if fn not in ("north", "south", "east", "west", "up", "down") or not isinstance(fd, dict):
                        continue
                    tx = deref_texture(fd.get("texture"), m["textures"])
                    if not tx:
                        continue
                    faces_tex.add(tx)
                    faces[fn] = {"tex": tx, "uv": fd.get("uv"), "rot": fd.get("rotation", 0), "tint": fd.get("tintindex")}
                if faces:
                    elements.append({"from": e["from"], "to": e["to"], "rotation": e.get("rotation"), "shade": e.get("shade", True), "faces": faces})
            if elements:
                gui = {**GUI_DEFAULT, **(m["display"].get("gui") or {})}
                res = {"kind": "model", "elements": elements, "gui": gui, "light": m["gui_light"] or "side"}
    except Exception as e:
        print("modelo 3D:", ns, name, e, flush=True)
    _model_cache[key] = (time.time(), res)
    return res


@app.get("/api/model/<server>/<ns>/<name>.json")
def model_json(server, ns, name):
    server_dir(server)
    if not (ICON_RE.match(ns) and ICON_RE.match(name)):
        abort(400)
    return jsonify(item_model(server, ns, name))


@app.get("/api/tex/<server>/<ns>/<path:rel>.png")
def texture_png(server, ns, rel):
    server_dir(server)
    data = mod_asset_bytes(server, ns, f"textures/{rel}.png")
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
    # todo por orden alfabético (sin distinguir mayúsculas): mods, archivos de cada mod, «otros» y mods sin config
    cfgkey = lambda p: p.replace("config/", "", 1).lower()
    for m in found:
        m["configs"].sort(key=cfgkey)
    return jsonify(mods=sorted((m for m in found if m["configs"]), key=lambda m: (m["name"].lower(), m["id"])),
                   without=sorted((m["name"] for m in found if not m["configs"]), key=str.lower),
                   others=sorted(others, key=cfgkey))


# ================================================================ páginas / sistema / servidores
@app.get("/")
def index():
    return send_file(BASE_DIR / "static" / "index.html")


# Cada servidor y pestaña tiene su URL:  /<servidor>/<pestaña>/   (y /<servidor>/archivos/<ruta>/ dentro de Archivos).
# Todas sirven la misma página; el JavaScript lee la URL y muestra lo que toca.
TAB_SLUGS = ("consola", "logs", "crashes", "archivos", "propiedades", "mods", "jugadores", "backups", "discord", "cerrado")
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
        out.append({"name": n, "state": state, "stats": proc_stats(pid), "fake": n in _fakes, **(tps_now(n) or {})})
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
        if m:  # y el say también sale en el chat de Discord (si está activado)
            discord_chat_async(name, tag or "[Rcon]", m.group(1), f"consola · {request.remote_addr}")
        return jsonify(output=out)
    except Exception as e:
        return jsonify(error=str(e)), 500


# ================================================================ estadísticas del servidor (ping + RCON)
def server_host_port(name):
    p = read_props(ROOT / name)
    host = p.get("server-ip") or "127.0.0.1"
    if host in ("0.0.0.0", "::"):
        host = "127.0.0.1"
    return host, server_port(name)


def mc_ping(host, port, timeout=3):
    """Server List Ping (el de la lista de servidores): no usa RCON, así que no llena el log del servidor."""
    with socket.create_connection((host, port), timeout=timeout) as s:
        s.settimeout(timeout)
        s.sendall(_pkt(0, _varint(767) + _mcstr(host) + struct.pack(">H", port) + _varint(1)))
        s.sendall(_pkt(0))
        _read_varint(s)
        if _read_varint(s) != 0:
            raise ValueError("respuesta inesperada")
        data = _recvn(s, _read_varint(s))
    j = json.loads(data.decode("utf-8", "replace"))

    def flat(c):
        if isinstance(c, str):
            return c
        if isinstance(c, list):
            return "".join(flat(x) for x in c)
        if isinstance(c, dict):
            return str(c.get("text", "")) + flat(c.get("extra", []))
        return ""

    pl = j.get("players") or {}
    return {"version": (j.get("version") or {}).get("name"), "online": pl.get("online"), "max": pl.get("max"),
            "names": [x.get("name") for x in pl.get("sample", []) if isinstance(x, dict) and x.get("name")],
            "motd": re.sub("§.", "", flat(j.get("description"))).strip()}


class RconSession:
    """Una sola conexión RCON para varias órdenes (cada conexión queda anotada en el log del servidor)."""
    def __init__(self, name):
        p = read_props(server_dir(name))
        if p.get("enable-rcon", "false") != "true":
            raise RuntimeError("RCON desactivado")
        self.addr, self.pw = ("127.0.0.1", int(p.get("rcon.port", 25575))), p.get("rcon.password", "")
        self.s = None

    def __enter__(self):
        self.s = socket.create_connection(self.addr, timeout=5)
        self._send(1, 3, self.pw)
        if self._recv()[0] == -1:
            raise PermissionError("contraseña RCON incorrecta")
        return self

    def __exit__(self, *a):
        try:
            self.s.close()
        except Exception:
            pass

    def _send(self, rid, typ, payload):
        data = struct.pack("<ii", rid, typ) + payload.encode() + b"\0\0"
        self.s.sendall(struct.pack("<i", len(data)) + data)

    def _recv(self):
        (n,) = struct.unpack("<i", _recvn(self.s, 4))
        body = _recvn(self.s, n)
        rid, typ = struct.unpack("<ii", body[:8])
        return rid, body[8:-2].decode("utf-8", "replace")

    def run(self, cmd):
        self._send(2, 2, cmd)
        return self._recv()[1]


def clean_mc(t):
    return re.sub(r"§.|\x1b\[[0-9;]*m", "", t or "")


def parse_tps(txt):
    """Devuelve (tps, mspt) a partir de la salida de forge/neoforge tps, tps (Paper/Carpet) o tick query; None si no es ninguna."""
    t = clean_mc(txt)
    num = lambda m: float(m.group(1).replace(",", ".")) if m else None
    line = next((l for l in t.splitlines() if "Overall" in l), t)
    tps, mspt = num(re.search(r"Mean TPS:\s*(\d+(?:[.,]\d+)?)", line)), num(re.search(r"Mean tick time:\s*(\d+(?:[.,]\d+)?)", line))
    if tps is None:
        tps = num(re.search(r"TPS from last[^:]*:\s*\*?(\d+(?:[.,]\d+)?)", t)) or num(re.search(r"\bTPS:?\s*\*?(\d+(?:[.,]\d+)?)", t))
        mspt = mspt or num(re.search(r"MSPT:?\s*(\d+(?:[.,]\d+)?)", t))
    if tps is None:
        m = num(re.search(r"Average time per tick:\s*(\d+(?:[.,]\d+)?)\s*ms", t))
        if m is not None:
            target = num(re.search(r"Target tick rate:\s*(\d+(?:[.,]\d+)?)", t)) or 20.0
            tps, mspt = (target if m <= 0 else min(target, 1000.0 / m)), m
    if tps is None:
        return None
    return round(tps, 2), (round(mspt, 2) if mspt is not None else None)


_tps_live = {}  # servidor -> (momento, tps, mspt)


def tps_now(name):
    """Último TPS medido (si es reciente), para la lista de servidores y la cabecera del servidor."""
    c = _tps_live.get(name)
    return {"tps": c[1], "mspt": c[2]} if c and time.time() - c[0] < max(120, 3 * CFG.get("tps_interval", 30)) else None


def tps_worker():
    """Mide los TPS de los servidores encendidos cada `tps_interval` s (config.json, 30 por defecto; 0 = desactivado).
    Una sola conexión RCON por medida, y solo si el ping responde."""
    while True:
        iv = CFG.get("tps_interval", 30)
        try:
            for n in all_servers():
                if unit_state(n)[0] != "active":
                    _tps_live.pop(n, None)
                    continue
                if iv <= 0:
                    continue
                try:
                    mc_ping(*server_host_port(n), 2)
                    with RconSession(n) as sess:
                        r = fetch_tps(sess, n, dcfg(n)["tps_command"])
                    if r:
                        _tps_live[n] = (time.time(), r[0], r[1])
                except Exception:
                    pass
        except Exception as e:
            print("tps:", e, flush=True)
        time.sleep(max(10, iv))


TPS_CMDS = ["forge tps", "neoforge tps", "tps", "tick query"]
_tps_cmd, _tps_fail = {}, {}


def fetch_tps(sess, name, custom=""):
    cmds = [custom] if custom else ([_tps_cmd[name]] if name in _tps_cmd else []) + [c for c in TPS_CMDS if c != _tps_cmd.get(name)]
    if not custom and name not in _tps_cmd and time.time() - _tps_fail.get(name, 0) < 600:
        return None  # ya probé todas hace poco y ninguna existe (Fabric sin Carpet, p. ej.)
    for c in cmds:
        try:
            r = parse_tps(sess.run(c))
        except OSError:
            raise
        except Exception:
            continue
        if r:
            _tps_cmd[name] = c
            return r
    _tps_cmd.pop(name, None)
    _tps_fail[name] = time.time()
    return None


def collect_stats(name, want=(), tps_command=""):
    want = set(want)
    props = read_props(server_dir(name))
    try:
        mx = int(props.get("max-players") or 20)
    except ValueError:
        mx = 20
    state, pid = unit_state(name)
    st = {"key": "off", "state": state, "online": None, "max": mx, "names": [], "version": None, "motd": None,
          "tps": None, "mspt": None, "rss": None, "cpu": None, "uptime": None, "props": props, "rcon_error": None}
    if state not in BUSY_STATES:
        return st
    st["key"] = "stopping" if state == "deactivating" else "starting"  # deactivating = se está cerrando (cuenta atrás de mc-stop.sh y apagado)
    ps = proc_stats(pid)
    if ps:
        st.update(rss=ps["rss"], cpu=ps["cpu"], uptime=ps["uptime"])
    try:
        host, port = server_host_port(name)
        pg = mc_ping(host, port)
        st.update(key="stopping" if state == "deactivating" else "on", online=pg["online"], version=pg["version"], motd=pg["motd"], names=pg["names"])
        if isinstance(pg.get("max"), int):
            st["max"] = pg["max"]
    except Exception:
        return st
    if state == "deactivating":
        return st  # cerrándose: no se abre RCON (TPS y lista de nombres no hacen falta)
    need_names = "playerlist" in want and (st["online"] or 0) > len(st["names"])
    need_tps = bool(want & {"tps", "mspt"})
    if need_names or need_tps:
        try:
            with RconSession(name) as sess:
                if need_names:
                    m = re.search(r"players online:?\s*(.*)$", clean_mc(sess.run("list")), re.S)
                    if m:
                        st["names"] = [x.strip() for x in m.group(1).split(",") if x.strip()]
                if need_tps:
                    r = fetch_tps(sess, name, tps_command)
                    if r:
                        st["tps"], st["mspt"] = r
                        _tps_live[name] = (time.time(), r[0], r[1])
        except Exception as e:
            st["rcon_error"] = str(e)
    return st


_online_cache = {}


def get_online(name):
    """Jugadores conectados (para el autocompletado). Solo abre RCON si el ping no da los nombres."""
    c = _online_cache.get(name)
    if c and time.time() - c[0] < 10:
        return c[1]
    st = collect_stats(name, {"playerlist"})
    out = {"state": st["key"], "online": st["online"], "max": st["max"], "players": st["names"]}
    _online_cache[name] = (time.time(), out)
    return out


@app.get("/api/servers/<name>/online")
def online(name):
    server_dir(name)
    return jsonify(get_online(name))


# ================================================================ bot de Discord (un embed que se EDITA)
# Habla con la API REST de Discord (sin librerías extra): con token de bot + canal, o con un webhook.
# El mensaje se crea una vez y a partir de ahí se edita; su id se guarda en data/discord.json.
DISCORD_UA = "DiscordBot (https://github.com/mizancrafti/mcpanel, 1.0)"
WEBHOOK_RE = re.compile(r"^https://(?:(?:canary|ptb)\.)?discord(?:app)?\.com/api/(?:v\d+/)?webhooks/\d+/[\w-]+$")
DFIELDS = [  # id, etiqueta, activado, en línea
    ("status", "Estado", True, True), ("players", "Jugadores", True, True), ("tps", "TPS", True, True),
    ("ram", "RAM", True, True), ("cpu", "CPU", True, True),
    ("uptime", "Tiempo activo", True, True), ("version", "Versión", True, True), ("address", "IP", False, True),
    ("mspt", "MSPT", False, True), ("gamemode", "Modo de juego", False, True), ("difficulty", "Dificultad", False, True),
    ("world", "Mundo", False, True), ("motd", "MOTD", False, False), ("playerlist", "Conectados", True, False),
    ("lastjoin", "Última conexión", False, True), ("peak24", "Pico 24 h", False, True),
]
DIVIDER = "━━━━━━━━━━━━━━━━━━━━━━━━"
# Anchos (px) calibrados con Discord de las piezas de divisor más usadas: valen por defecto en todos los servidores, y lo que calibres
# tú (pestaña Status Discord → Calibrar con Discord) manda sobre ellos. Las claves llevan espacios duros (U+00A0), como las guarda la calibración.
DEFAULT_GLYPH_PX = {
    "\u00a0✩°｡⋆": 33.31, "·\u00a0": 6.45, "⋆｡°✩\u00a0": 36.27, "─": 8.24, "━": 7.88, "═": 9.77, "▬": 13.83, "✦\u00a0": 14.19,
}


def glyph_px(name):
    """Anchos calibrados de las piezas de divisor: los de serie y, encima, los que calibró este servidor."""
    return {**DEFAULT_GLYPH_PX, **dload().get(name, {}).get("glyph_px", {})}
DISCORD_DEFAULT = {
    "enabled": False, "mode": "bot", "channel_id": "", "interval": 60,
    "title": "{server}", "description": "", "color_on": "#3fb950", "color_off": "#f85149", "color_starting": "#d29922", "color_stopping": "#e67e22",
    "status_on": "🟢 Encendido", "status_off": "🔴 Apagado", "status_starting": "🟡 Iniciando...", "status_stopping": "🟠 Cerrando...",
    "closed_text": "# 🔴 SERVIDOR CERRADO", "closed_media": False, "playerlist_style": "columns", "playerlist_max": 40,
    "address_style": "block", "divider_scale": 100, "divider_px": {}, "uptime_style": "relative", "thumbnail_mode": "server", "thumbnail": "", "image": "", "footer": "MC Panel", "timestamp": True, "address": "", "offline_text": "—",
    "tps_command": "", "webhook_name": "", "webhook_avatar_mode": "server", "webhook_avatar": "",
    # chat: lo que el panel difunde con tellraw (say de la consola y avisos de la cuenta atrás) también sale en Discord
    "chat_relay": False, "chat_channel_id": "", "chat_format": "📢 **{tag}** {message}",
    # el webhook del chat tiene su propio nombre (distinto del del estado) y su avatar (por defecto, el icono del servidor)
    "chat_webhook_name": "{server} · chat", "chat_avatar_mode": "server", "chat_avatar": "",
}
_dlock = threading.RLock()
_dfile = lambda: DATA / "discord.json"


def dload():
    try:
        return json.loads(_dfile().read_text(encoding="utf-8"))
    except Exception:
        return {}


def dmutate(name, **changes):
    with _dlock:
        all_ = dload()
        all_.setdefault(name, {}).update(changes)
        tmp = _dfile().with_suffix(".tmp")
        tmp.write_text(json.dumps(all_, indent=2, ensure_ascii=False), encoding="utf-8")
        try:
            os.chmod(tmp, 0o600)  # guarda el token del bot
        except OSError:
            pass
        tmp.replace(_dfile())


def dsan(inp, base=None):
    """Valida y normaliza la configuración que llega de la interfaz."""
    out = dict(base or DISCORD_DEFAULT)
    inp = inp if isinstance(inp, dict) else {}
    for k, dv in DISCORD_DEFAULT.items():
        if k not in inp or k == "divider_px":
            continue
        v = inp[k]
        if isinstance(dv, bool):
            out[k] = bool(v)
        elif isinstance(dv, int):
            try:
                lo, hi = {"interval": (15, 3600), "divider_scale": (30, 300)}.get(k, (1, 100))
                out[k] = max(lo, min(hi, int(v)))
            except (TypeError, ValueError):
                pass
        else:
            out[k] = str(v)[:2000]
    if out["mode"] not in ("bot", "webhook"):
        out["mode"] = "bot"
    if out["webhook_avatar_mode"] not in ("server", "url", "none"):
        out["webhook_avatar_mode"] = "server"
    dp = inp.get("divider_px", out.get("divider_px"))  # anchos (px) de cada carácter de los divisores, medidos por la pestaña
    out["divider_px"] = {}
    if isinstance(dp, dict):
        for ch, v in list(dp.items())[:80]:
            try:
                if 1 <= len(str(ch)) <= 16 and 1 <= float(v) <= 400:
                    out["divider_px"][str(ch)] = round(float(v), 2)
            except (TypeError, ValueError):
                pass
    if out["uptime_style"] not in ("relative", "date", "text"):
        out["uptime_style"] = "relative"
    if out["address_style"] not in ("block", "inline", "text"):
        out["address_style"] = "block"
    if out["thumbnail_mode"] not in ("server", "url", "none"):
        out["thumbnail_mode"] = "server"
    if out["playerlist_style"] not in ("columns", "lines", "inline"):
        out["playerlist_style"] = "columns"
    out["channel_id"] = re.sub(r"\D", "", out["channel_id"])[:25]
    out["chat_channel_id"] = re.sub(r"\D", "", out["chat_channel_id"])[:25]
    out["chat_format"] = out["chat_format"].strip() or DISCORD_DEFAULT["chat_format"]
    if out["chat_avatar_mode"] not in ("server", "url", "none"):
        out["chat_avatar_mode"] = "server"
    for k in ("color_on", "color_off", "color_starting", "color_stopping"):
        if not re.match(r"^#[0-9a-fA-F]{6}$", out[k]):
            out[k] = DISCORD_DEFAULT[k]
    for k in ("thumbnail", "image", "webhook_avatar"):
        if out[k] and not re.match(r"^https?://", out[k]):
            out[k] = ""
    known = {f[0]: f for f in DFIELDS}
    given, seen = (inp.get("fields") if isinstance(inp.get("fields"), list) else (base or {}).get("fields")) or [], set()
    fields = []
    for f in given:
        if not isinstance(f, dict):
            continue
        fid = str(f.get("id", ""))
        if fid in seen or not (fid in known or re.match(r"^(custom|divider)\d+$", fid)) or len(fields) >= 25:
            continue
        seen.add(fid)
        e = {"id": fid, "on": bool(f.get("on")), "label": str(f.get("label", ""))[:256], "inline": bool(f.get("inline")), "off": bool(f.get("off"))}
        if fid.startswith("custom"):
            e["value"] = str(f.get("value", ""))[:1024]
        elif fid.startswith("divider"):
            e["value"] = str(f.get("value", ""))[:200] or DIVIDER
            e["auto"] = bool(f.get("auto", True))  # ancho automático (por defecto)
        fields.append(e)
    for fid, label, on, inline in DFIELDS:
        if fid not in seen:
            fields.append({"id": fid, "on": on, "label": label, "inline": inline, "off": False})
    out["fields"] = fields[:25]
    return out


def dcfg(name):
    cfg = dsan(dload().get(name, {}).get("cfg", {}), {**DISCORD_DEFAULT, "fields": None})
    cfg["divider_px"].update(glyph_px(name))  # calibrado con Discord > medido en el navegador
    return cfg


def fmt_bytes(b):
    return f"{b / 1073741824:.1f} GB" if b >= 1073741824 else f"{round(b / 1048576)} MB"


def fmt_dur(s):
    return (f"{s // 86400}d {s % 86400 // 3600}h" if s >= 86400 else f"{s // 3600}h {s % 3600 // 60}m" if s >= 3600 else f"{s // 60}m")


def server_icon(name):
    """Bytes de server-icon.png del servidor (o None)."""
    f = ROOT / name / "server-icon.png"
    try:
        if f.is_file() and f.stat().st_size < 8 * 1024 * 1024:
            return f.read_bytes()
    except OSError:
        pass
    return None


DC_VARS = [  # (nombre, descripción) de los marcadores {x} que se pueden usar en los textos
    ("server", "Nombre del servidor (carpeta)"), ("status", "Estado con su texto: «🟢 Encendido», «🔴 Apagado»…"),
    ("players", "Jugadores conectados ahora"), ("max", "Máximo de jugadores"),
    ("playerlist", "Nombres de los conectados separados por comas (en texto plano)"),
    ("tps", "TPS (N/D si el servidor no tiene comando de TPS)"), ("mspt", "Milisegundos por tick"),
    ("cpu", "Uso de CPU del servidor"), ("ram", "RAM que usa el servidor"), ("uptime", "Tiempo encendido en texto (p. ej. 3h 20m); el campo «Tiempo activo» usa el estilo que elijas"),
    ("version", "Versión de Minecraft"), ("address", "IP / dirección configurada en «IP a mostrar»"),
    ("motd", "MOTD del servidor"), ("gamemode", "Modo de juego (server.properties)"),
    ("difficulty", "Dificultad (server.properties)"), ("world", "Nombre del mundo (level-name)"),
    ("interval", "Cada cuántos segundos se actualiza (número)"),
    ("updated", "Hora de la última actualización, en la hora de quien lo mira (no sale en título ni pie)"),
    ("updated_rel", "Última actualización en relativo: «hace 2 minutos», se va refrescando solo (no sale en título ni pie)"),
    ("next_update", "Hora de la próxima actualización, en la hora de quien lo mira (no sale en título ni pie)"),
    ("next_update_rel", "Próxima actualización en relativo: «dentro de 40 segundos» (no sale en título ni pie)"),
    ("started", "Cuándo se encendió el servidor: fecha y hora, en la zona de quien lo mira (no sale en título ni pie)"),
    ("started_rel", "Cuándo se encendió en relativo: «hace 3 horas», se va refrescando solo (no sale en título ni pie)"),
    ("last_join", "Nombre del último jugador que se conectó (sale de los logs del servidor)"),
    ("last_join_rel", "Cuándo se conectó el último jugador en relativo: «hace 2 horas», se refresca solo (no sale en título ni pie)"),
    ("last_join_time", "Cuándo se conectó el último jugador: fecha y hora, en la zona de quien lo mira (no sale en título ni pie)"),
    ("last_join_text", "Cuándo se conectó el último jugador en texto normal («15/12 18:40», hora del servidor; vale para título y pie)"),
    ("peak24", "Pico de jugadores conectados a la vez en las últimas 24 horas (número)"),
    ("peak24_time", "A qué hora fue ese pico, en la hora de quien lo mira (no sale en título ni pie)"),
    ("peak24_rel", "Cuándo fue el pico en relativo: «hace 5 horas» (no sale en título ni pie)"),
    ("peak24_text", "A qué hora fue el pico en texto normal, hora del servidor (vale para título y pie)"),
    ("updated_text", "Hora de la última actualización en texto normal, hora del servidor (vale para título y pie)"),
    ("next_update_text", "Hora de la próxima actualización en texto normal, hora del servidor (vale para título y pie)"),
]


def esc_md(t):
    return re.sub(r"([_*~`|>\\])", r"\\\1", t)


def fmt_players(names, style, mx, inline=False):
    """Lista de conectados con un tamaño acotado: en columnas (bloque de código), una por línea o separada por comas."""
    names = sorted(names, key=str.lower)
    if not names:
        return "Nadie conectado"
    total = len(names)

    def build(n):
        shown = names[:n]
        extra = total - len(shown)
        if style == "lines":
            txt = "\n".join("• " + esc_md(x) for x in shown)
        elif style == "inline":
            txt = ", ".join(esc_md(x) for x in shown)
        else:  # columns: un bloque de código (no interpreta los _ de los nombres) con hasta 3 columnas
            w = max(len(x) for x in shown) + 2
            cols = max(1, min(3, (17 if inline else 48) // w))  # un campo en línea es un tercio del embed (~17 caracteres de código); a ancho completo caben ~48
            rows = ["".join(x.ljust(w) for x in shown[i:i + cols]).rstrip() for i in range(0, len(shown), cols)]
            txt = "```\n" + "\n".join(rows) + "\n```"
        return txt + (f"\n… y {extra} más" if extra > 0 else "")

    n = min(total, mx)
    txt = build(n)
    while len(txt) > 1024 and n > 1:
        n -= 1
        txt = build(n)
    return txt[:1024]


# Discord no dice cuánto mide un embed: se estima por el texto más ancho (px aproximados a 14 px) y se ajusta con «divider_scale».
# Son valores de reserva: la pestaña manda los reales medidos en el navegador (cfg["divider_px"]), que usa la misma tipografía que Discord.
CHAR_PX = {" ": 3.6, "·": 3.8, "•": 5.0, "─": 10.4, "━": 7.5, "═": 10.4, "▬": 12.0, "✦": 11.0, "-": 5.0, "=": 8.2, "~": 8.2, "_": 7.4, ".": 3.8, "+": 8.2, "*": 5.5}
EMBED_PX = 488  # ancho útil de un embed en escritorio: 520 - 4 (borde) - 12 y 16 (márgenes), según el CSS de Discord
THUMB_COL = {"server": 80, "url": 96}  # la miniatura ocupa una columna a la derecha en TODA la altura del embed: 64 px del icono + 16 de hueco (80 + 16 si es una URL)


def char_px(c):
    return CHAR_PX.get(c, 7.4 if c.isalnum() else 9.0)


def stretch_parts(line):
    """(prefijo, unidad, sufijo) para estirar un divisor, o None. «━━━━» -> ('', '━', ''); «⋆｡°✩ ━━━━ ✩°｡⋆» estira solo la tirada de ━."""
    u = repeat_unit(line)
    if u:
        return "", u, ""
    runs = list(re.finditer(r"(.)\1{2,}", line))
    if runs:
        m = max(runs, key=lambda m: m.end() - m.start())
        return line[:m.start()], m.group(1), line[m.end():]
    return None


def repeat_unit(v):
    """Unidad que se repite en un divisor («━» en «━━━━», «· » en «· · · ·»); None si es un dibujo que no se puede estirar."""
    v = v or ""
    for n in range(1, len(v) // 2 + 1):
        if (v[:n] * (len(v) // n + 1))[:len(v)] == v:
            return v[:n]
    return v[:1] if v.strip() and len(set(v.replace(" ", ""))) == 1 else None


def embed_px(e, px=char_px):
    """Ancho estimado del contenido en px. Los campos en línea ocupan SIEMPRE un tercio: el más ancho manda (3 x su ancho)."""
    def w(s, per):
        lines = [l for l in str(s).split("\n") if not l.startswith("```")]
        return max((len(l) for l in lines), default=0) * per
    best = max(w(e.get("title", ""), 9.0), w(e.get("description", ""), 7.4))
    inline_w = 0
    for f in e["fields"]:
        if f.get("_div"):
            continue
        if f["name"] == "\u200b":  # divisor fijo: mide lo que mide su línea
            best = max(best, sum(px(c) for c in f["value"]))
            continue
        fw = max(w(f["name"], 7.8), w(f["value"], 7.4))
        if f["inline"]:
            inline_w = max(inline_w, fw)
        else:
            best = max(best, fw)
    return max(best, 3 * inline_w + 16) if inline_w else best


def clean_motd(t):
    """MOTD legible: server.properties guarda los § como \\u00A7 y los saltos de línea como \\n literales."""
    t = re.sub(r"\\u([0-9a-fA-F]{4})", lambda m: chr(int(m.group(1), 16)), t or "")
    t = re.sub("§.", "", t.replace("\\n", "\n").replace("\\r", ""))
    return "\n".join(x.strip() for x in t.split("\n")).strip()


# ---- actividad de jugadores: quién se conectó el último y el pico de conectados en 24 h, sacados de los logs del servidor
# («X joined the game» / «X left the game» en latest.log y en logs/AAAA-MM-DD-N.log.gz). Así sale exacto aunque el panel no estuviera
# mirando, y sobrevive a reinicios del panel. Cada log es una sesión del servidor y empieza con 0 conectados.
LOG_EVT = re.compile(r"^\[(?:\d{1,2}[A-Za-z]{3}\d{4} )?(\d{2}):(\d{2}):(\d{2})(?:\.\d+)?\].*?: (\S+) (joined|left) the game\s*$")
LOG_ARCHIVE = re.compile(r"^(\d{4})-(\d{2})-(\d{2})-\d+\.log(?:\.gz)?$")
_logev_cache, _act_cache = {}, {}


def log_events(path):
    """[(segundos del día, nombre, 'joined'|'left'), ...] de un log, en orden (con caché mientras no cambie el archivo)."""
    try:
        stt = path.stat()
    except OSError:
        return []
    key = (str(path), stt.st_mtime_ns, stt.st_size)
    if key in _logev_cache:
        return _logev_cache[key]
    ev = []
    try:
        with (gzip.open(path, "rt", encoding="utf-8", errors="replace") if path.name.endswith(".gz") else open(path, encoding="utf-8", errors="replace")) as fh:
            for line in fh:
                if " the game" not in line:
                    continue
                m = LOG_EVT.match(line)
                if m:
                    ev.append((int(m.group(1)) * 3600 + int(m.group(2)) * 60 + int(m.group(3)), m.group(4), m.group(5)))
    except (OSError, EOFError, gzip.BadGzipFile):
        pass
    if len(_logev_cache) > 200:
        _logev_cache.clear()
    _logev_cache[key] = ev
    return ev


def date_events(ev, end_day):
    """Pone fecha a los eventos (el log solo trae la hora): se camina hacia atrás desde el día del último y cada vez que la hora sube, es el día anterior."""
    out, day, prev = [], end_day, None
    for secs, who, kind in reversed(ev):
        if prev is not None and secs > prev:
            day = day - datetime.timedelta(days=1)
        prev = secs
        out.append((time.mktime(day.timetuple()) + secs, who, kind))
    out.reverse()
    return out


def player_activity(name, online_now=None, now=None):
    """{'last_join': {'name', 'ts'} | None, 'peak': n, 'peak_ts': ts | None} (pico en las últimas 24 h)."""
    now = now or time.time()
    hit = _act_cache.get(name)
    if hit and now - hit[0] < 20 and hit[2] == online_now:
        return hit[1]
    logs = ROOT / name / "logs"
    sessions = []  # (eventos con fecha, sigue en marcha)
    latest = logs / "latest.log"
    if latest.is_file():
        sessions.append((date_events(log_events(latest), datetime.date.fromtimestamp(latest.stat().st_mtime)), True))
    arch = []
    try:
        for f in logs.iterdir():
            m = LOG_ARCHIVE.match(f.name)
            if m:
                arch.append((tuple(int(x) for x in m.groups()), f.name, f))
    except OSError:
        pass
    arch.sort(reverse=True)  # lo más reciente primero
    ws = now - 86400
    last, peak, peak_ts = None, 0, None
    for i, (d, _, f) in enumerate(arch[:60]):
        evd = date_events(log_events(f), datetime.date(*d))
        if evd:
            sessions.append((evd, False))
    for evd, running in sessions:
        for ts, who, kind in evd:
            if kind == "joined" and (last is None or ts > last["ts"]):
                last = {"name": who, "ts": int(ts)}
        online, c_before, seen_after = set(), 0, False
        for ts, who, kind in evd:
            if ts < ws:
                (online.add if kind == "joined" else online.discard)(who)
                c_before = len(online)
                continue
            if not seen_after:  # primer evento dentro de la ventana: lo que había conectado al empezar las 24 h
                seen_after = True
                if c_before > peak:
                    peak, peak_ts = c_before, int(ws)
            (online.add if kind == "joined" else online.discard)(who)
            if len(online) > peak:
                peak, peak_ts = len(online), int(ts)
        if running and not seen_after and c_before > peak:  # sesión en marcha sin movimientos en las últimas 24 h: seguían conectados
            peak, peak_ts = c_before, int(ws)
    if online_now is not None and online_now >= peak and online_now > 0:
        peak, peak_ts = online_now, int(now)
    out = {"last_join": last, "peak": peak, "peak_ts": peak_ts}
    _act_cache[name] = (now, out, online_now)
    return out


def build_embed(name, cfg, st, icon=False, now=None):
    now = now or time.time()
    nxt = now + cfg["interval"]
    off = cfg["offline_text"] or "—"
    on = st["key"] in ("on", "stopping")  # mientras se cierra aún hay datos del servidor
    closed = st["key"] == "off"
    p = st["props"]
    started = int(now - st["uptime"]) if st["uptime"] is not None else 0  # cuándo arrancó el proceso: Discord pinta la hora y el «hace X» solo
    v = {
        "status": cfg["status_" + st["key"]],
        "players": f"{st['online']} / {st['max']}" if st["online"] is not None else off,
        "playerlist": fmt_players(st["names"], cfg["playerlist_style"], cfg["playerlist_max"], next((f["inline"] for f in cfg["fields"] if f["id"] == "playerlist"), False)) if on and st["online"] is not None else off,
        "tps": f"{st['tps']:.2f}" if st["tps"] is not None else ("N/D" if on else off),
        "mspt": f"{st['mspt']:.1f} ms" if st["mspt"] is not None else ("N/D" if on else off),
        "cpu": f"{st['cpu']}%" if st["cpu"] is not None else off,
        "ram": fmt_bytes(st["rss"]) if st["rss"] else off,
        "uptime": ({"relative": f"<t:{started}:R>", "date": f"<t:{started}:f>"}.get(cfg["uptime_style"]) or fmt_dur(st["uptime"])) if st["uptime"] is not None else off,
        "version": st["version"] or off,
        "address": ({"block": "```\n" + cfg["address"] + "\n```", "inline": "`" + cfg["address"] + "`"}.get(cfg["address_style"], cfg["address"]) if cfg["address"] else off),
        "gamemode": p.get("gamemode", "survival"), "difficulty": p.get("difficulty", "easy"),
        "world": p.get("level-name", "world"),
        "motd": (clean_motd(st["motd"]) or clean_motd(p.get("motd", "")) or off)[:1000],
    }
    act = player_activity(name, st["online"] if on else None, now)
    lj, pk, pkts = act["last_join"], act["peak"], act["peak_ts"]
    dmy = lambda t: time.strftime("%d/%m %H:%M", time.localtime(t))
    v["lastjoin"] = f"{lj['name']} · <t:{lj['ts']}:R>" if lj else off
    v["peak24"] = f"{pk} · <t:{pkts}:t>" if pk and pkts else str(pk)
    hms = lambda t: time.strftime("%H:%M:%S", time.localtime(t))
    plain = (", ".join(sorted(st["names"], key=str.lower))[:1000] or "Nadie conectado") if on and st["online"] is not None else off
    ctx = {"server": name, "status": v["status"], "players": st["online"] if st["online"] is not None else "0",
           "max": st["max"], "tps": v["tps"], "mspt": v["mspt"], "uptime": fmt_dur(st["uptime"]) if st["uptime"] is not None else off, "ram": v["ram"], "cpu": v["cpu"],
           "version": v["version"], "address": cfg["address"] or off, "motd": v["motd"], "playerlist": plain,
           "gamemode": v["gamemode"], "difficulty": v["difficulty"], "world": v["world"], "interval": cfg["interval"],
           "updated": f"<t:{int(now)}:T>", "updated_rel": f"<t:{int(now)}:R>",
           "next_update": f"<t:{int(nxt)}:T>", "next_update_rel": f"<t:{int(nxt)}:R>",
           "updated_text": hms(now), "next_update_text": hms(nxt),
           "started": f"<t:{started}:f>" if started else off, "started_rel": f"<t:{started}:R>" if started else off,
           "last_join": lj["name"] if lj else off, "last_join_rel": f"<t:{lj['ts']}:R>" if lj else off, "last_join_time": f"<t:{lj['ts']}:f>" if lj else off,
           "last_join_text": dmy(lj["ts"]) if lj else off,
           "peak24": pk, "peak24_rel": f"<t:{pkts}:R>" if pkts else off, "peak24_time": f"<t:{pkts}:t>" if pkts else off,
           "peak24_text": time.strftime("%H:%M", time.localtime(pkts)) if pkts else off}
    fill = lambda t: re.sub(r"\{(\w+)\}", lambda m: str(ctx.get(m.group(1), m.group(0))), t or "")
    fields = []
    for f in cfg["fields"]:
        if not f["on"] or (closed and not f.get("off")):  # con el servidor cerrado solo salen los campos marcados
            continue
        if f["id"].startswith("divider"):  # Discord no tiene divisor: un campo sin título con una línea de caracteres
            line, parts = (f.get("value") or DIVIDER)[:200], None
            if f.get("auto", True):
                parts = stretch_parts(line)
            fields.append({"name": "\u200b", "value": line.replace(" ", "\u00a0"), "inline": False, **({"_div": parts} if parts else {})})
            continue
        val = fill(f.get("value", "")) if f["id"].startswith("custom") else v.get(f["id"], "")
        if f["label"].strip() and str(val).strip():
            fields.append({"name": f["label"][:256], "value": str(val)[:1024], "inline": f["inline"]})
    e = {"title": fill(cfg["title"])[:256] or name, "color": int(cfg["color_" + st["key"]][1:], 16), "fields": fields}
    desc = fill(cfg["closed_text"] if closed else cfg["description"])
    if desc.strip():
        e["description"] = desc[:4000]
    media = (not closed) or cfg["closed_media"]
    if media and cfg["thumbnail_mode"] == "server" and icon:
        e["thumbnail"] = {"url": "attachment://server-icon.png"}  # se sube como archivo adjunto
    elif media and cfg["thumbnail_mode"] == "url" and cfg["thumbnail"]:
        e["thumbnail"] = {"url": cfg["thumbnail"]}
    if media and cfg["image"]:
        e["image"] = {"url": cfg["image"]}
    if cfg["footer"].strip():
        e["footer"] = {"text": fill(cfg["footer"])[:2048]}
    if cfg["timestamp"]:
        e["timestamp"] = time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime(now))
    if any(f.get("_div") for f in fields):  # divisores con ancho automático: se estiran hasta el ancho del resto del embed
        cpx = cfg["divider_px"]

        def px(t):  # ancho de una pieza: calibrado con Discord (pieza entera) > medido por carácter > valores de reserva
            t = t.replace(" ", "\u00a0")
            if t in cpx:
                return cpx[t]
            return sum(cpx.get(c) or cpx.get(" " if c == "\u00a0" else c) or char_px(" " if c == "\u00a0" else c) for c in t)
        cap = EMBED_PX - (THUMB_COL.get(cfg["thumbnail_mode"], 96) if "thumbnail" in e else 0)
        target = (cap if "image" in e else min(cap, max(220.0, embed_px(e, px)))) * cfg["divider_scale"] / 100 - 6  # 6 px de holgura
        for f in fields:
            parts = f.pop("_div", None)
            if parts:
                pre, unit, suf = parts
                n = max(2, min(150, int((target - px(pre) - px(suf)) / px(unit))))  # hacia abajo: mejor un pelín corto que partirse en dos líneas
                f["value"] = (pre + unit * n + suf).replace(" ", "\u00a0")[:1024]  # sin espacios normales: no hay dónde partir la línea (el estilo con adornos se rompía en 3)
    return e


def discord_req(method, url, token, body=None, files=None):
    headers = {"Content-Type": "application/json", "User-Agent": DISCORD_UA}
    if token:
        headers["Authorization"] = "Bot " + token
    data = json.dumps(body).encode() if body is not None else None
    if files:  # multipart: payload_json + archivos adjuntos (files = [(nombre, bytes, tipo)])
        bd = "----mcpanel" + os.urandom(8).hex()
        parts = [f'--{bd}\r\nContent-Disposition: form-data; name="payload_json"\r\nContent-Type: application/json\r\n\r\n'.encode(), data, b"\r\n"]
        for i, (fn, raw, mime) in enumerate(files):
            parts += [f'--{bd}\r\nContent-Disposition: form-data; name="files[{i}]"; filename="{fn}"\r\nContent-Type: {mime}\r\n\r\n'.encode(), raw, b"\r\n"]
        parts.append(f"--{bd}--\r\n".encode())
        data, headers["Content-Type"] = b"".join(parts), f"multipart/form-data; boundary={bd}"
    for attempt in range(2):
        try:
            with urllib.request.urlopen(urllib.request.Request(url, data=data, headers=headers, method=method), timeout=10) as r:
                raw = r.read()
                return r.status, (json.loads(raw) if raw else {})
        except urllib.error.HTTPError as e:
            try:
                j = json.loads(e.read())
            except Exception:
                j = {}
            if e.code == 429 and attempt == 0:  # límite de peticiones: esperar lo que diga Discord
                time.sleep(min(float(j.get("retry_after", 1)), 10))
                continue
            return e.code, j


def discord_push(name, force_new=False, cfg=None):
    """Crea el mensaje (la primera vez) o lo edita. Devuelve (ok, texto)."""
    cfg = cfg or dcfg(name)
    rec = dload().get(name, {})
    token, hook, mid = rec.get("token", ""), rec.get("webhook_url", ""), rec.get("message_id")
    try:
        if cfg["mode"] == "webhook":
            if not WEBHOOK_RE.match(hook or ""):
                raise RuntimeError("falta la URL del webhook (o no es válida)")
            base, tok = hook, None
        else:
            if not token or not cfg["channel_id"]:
                raise RuntimeError("falta el token del bot o el ID del canal")
            base, tok = f"https://discord.com/api/v10/channels/{cfg['channel_id']}/messages", None
            tok = token
        warn = ""
        if cfg["mode"] == "webhook" and cfg["webhook_avatar_mode"] == "server" and server_icon(name):
            # el avatar de un mensaje de webhook solo puede ser una URL: se pone el icono como avatar del propio webhook
            raw = server_icon(name)
            wh = hashlib.md5(raw).hexdigest()
            if rec.get("webhook_icon_hash") != wh:
                code, j = discord_req("PATCH", hook, None, {"avatar": "data:image/png;base64," + base64.b64encode(raw).decode()})
                if code == 200:
                    dmutate(name, webhook_icon_hash=wh)
                    force_new = force_new or bool(mid)  # el autor de un mensaje no cambia al editarlo: se recrea para que use el avatar nuevo
                else:
                    warn = f" (aviso: no se pudo poner el icono como avatar del webhook: {j.get('message') or 'HTTP ' + str(code)})"
        wanted = {f["id"] for f in cfg["fields"] if f["on"]}
        st = collect_stats(name, wanted, cfg["tps_command"])
        icon = server_icon(name) if cfg["thumbnail_mode"] == "server" and (st["key"] != "off" or cfg["closed_media"]) else None
        ihash = hashlib.md5(icon).hexdigest() if icon else None
        payload = {"embeds": [build_embed(name, cfg, st, bool(icon))], "allowed_mentions": {"parse": []}}
        files = [("server-icon.png", icon, "image/png")] if icon else None
        if files:
            payload["attachments"] = [{"id": 0, "filename": "server-icon.png"}]
        elif rec.get("icon_hash"):
            payload["attachments"] = []  # ya no se usa el icono (p. ej. servidor cerrado): se quita el adjunto del mensaje
        edit_url = (f"{base}/messages/{mid}" if cfg["mode"] == "webhook" else f"{base}/{mid}") if mid else None
        if mid and force_new:
            discord_req("DELETE", edit_url, tok)
            mid = None
        code, j = (None, {})
        if mid:
            if ihash and rec.get("icon_hash") == ihash:  # el icono no ha cambiado: se conserva el adjunto que ya tiene
                payload.pop("attachments", None)
                code, j = discord_req("PATCH", edit_url, tok, payload)
            else:
                code, j = discord_req("PATCH", edit_url, tok, payload, files)
            if code == 404:  # el mensaje se borró a mano: se crea otro
                mid = None
        if not mid:
            if cfg["mode"] == "webhook":
                payload.update({k: v for k, v in (("username", cfg["webhook_name"]), ("avatar_url", cfg["webhook_avatar"] if cfg["webhook_avatar_mode"] == "url" else "")) if v})
            code, j = discord_req("POST", base + ("?wait=true" if cfg["mode"] == "webhook" else ""), tok, payload, files)
            if code in (200, 201) and j.get("id"):
                mid = j["id"]
        if code not in (200, 201):
            msg = j.get("message") or f"HTTP {code}"
            if code == 403 or code == 401:
                msg += " (revisa el token y que el bot esté en el servidor con permiso de ver el canal, enviar mensajes e insertar enlaces)"
            raise RuntimeError(msg)
        dmutate(name, message_id=mid, icon_hash=ihash, last_error=None, last_ok=int(time.time()))
        return True, "Mensaje actualizado" + warn
    except Exception as e:
        dmutate(name, last_error=str(e), last_try=int(time.time()))
        return False, str(e)


def discord_worker():
    last = {}  # servidor -> (momento, (estado, jugadores))
    while True:
        try:
            for n in all_servers():
                cfg = dcfg(n)
                if not cfg["enabled"]:
                    last.pop(n, None)
                    continue
                state, _ = unit_state(n)
                sig = (state, None)
                if state in BUSY_STATES:
                    try:
                        host, port = server_host_port(n)
                        sig = (state, mc_ping(host, port, 2)["online"])
                    except Exception:
                        pass
                now, prev = time.time(), last.get(n)
                # cada `interval` s, o antes (mín. 10 s) si cambia el estado o entra/sale alguien
                if prev is None or now - prev[0] >= cfg["interval"] or (sig != prev[1] and now - prev[0] >= 10):
                    discord_push(n)
                    last[n] = (time.time(), sig)
        except Exception as e:
            print("discord:", e, flush=True)
        time.sleep(5)


@app.get("/api/servers/<name>/discord")
def discord_get(name):
    server_dir(name)
    rec = dload().get(name, {})
    return jsonify(cfg=dcfg(name), glyph_px=glyph_px(name), calibrating=bool(rec.get("calib")), token_set=bool(rec.get("token")), webhook_set=bool(rec.get("webhook_url")),
                   chat_webhook_set=bool(rec.get("chat_webhook_url")),
                   message_id=rec.get("message_id"), last_error=rec.get("last_error"), last_ok=rec.get("last_ok"),
                   placeholders=[{"name": n, "desc": d} for n, d in DC_VARS])


@app.put("/api/servers/<name>/discord")
def discord_put(name):
    server_dir(name)
    body = request.json or {}
    ch = {"cfg": dsan(body.get("cfg"), dcfg(name))}
    if body.get("clear_token"):
        ch["token"] = ""
    if str(body.get("token", "")).strip():
        ch["token"] = str(body["token"]).strip()
    hook = str(body.get("webhook_url", "")).strip()
    if hook:
        if not WEBHOOK_RE.match(hook):
            return jsonify(error="la URL del webhook no es válida"), 400
        ch["webhook_url"] = hook
    if body.get("clear_webhook"):
        ch["webhook_url"] = ""
    chook = str(body.get("chat_webhook_url", "")).strip()
    if chook:
        if not WEBHOOK_RE.match(chook):
            return jsonify(error="la URL del webhook del chat no es válida"), 400
        ch["chat_webhook_url"] = chook
    if body.get("clear_chat_webhook"):
        ch["chat_webhook_url"] = ""
    dmutate(name, **ch)
    return jsonify(ok=True)


@app.post("/api/servers/<name>/discord/chat-test")
def discord_chat_test(name):
    """Manda un mensaje de prueba al canal de chat con los ajustes guardados."""
    server_dir(name)
    origin = request.headers.get("Origin", "")
    who = f"{request.remote_addr} · {request.headers.get('User-Agent', '?')[:120]} · Referer {request.headers.get('Referer', '-')}"
    if origin and urllib.parse.urlparse(origin).netloc != request.host:  # otra página intentando usar el panel
        chat_audit(name, "test", "", "RECHAZADO: petición desde otro origen", False, f"Origin {origin}", who)
        return jsonify(error="petición rechazada (origen distinto)"), 403
    if not (request.get_json(silent=True) or {}).get("confirm"):
        chat_audit(name, "test", "", "RECHAZADO: sin confirmación", False, "falta confirm", who)
        return jsonify(error="falta la confirmación del botón"), 400
    last = CHAT_TEST_LAST.get(name, 0)
    if time.time() - last < 5:
        return jsonify(error="espera unos segundos entre pruebas"), 429
    CHAT_TEST_LAST[name] = time.time()
    ok, msg = discord_chat_send(name, CFG.get("say_tag", "[server]"), "Mensaje de prueba del panel", force=True, source="test", origin=who)
    return (jsonify(ok=True, message=msg) if ok else (jsonify(error=msg), 502))


CHAT_TEST_LAST = {}


@app.get("/api/servers/<name>/discord/chat-log")
def discord_chat_log(name):
    """Últimos envíos al chat de Discord de este servidor (de dónde salieron: consola, botón de prueba o la cuenta atrás)."""
    server_dir(name)
    out = []
    try:
        for ln in CHAT_LOG.read_text(encoding="utf-8").splitlines()[-200:]:
            r = json.loads(ln)
            if r.get("server") == name:
                out.append(r)
    except (OSError, ValueError):
        pass
    return jsonify(entries=out[-25:][::-1])


_prev_cache = {}


@app.post("/api/servers/<name>/discord/preview")
def discord_preview(name):
    """Vista previa con la configuración sin guardar. Las estadísticas se cachean 15 s."""
    server_dir(name)
    cfg = dsan((request.json or {}).get("cfg"), dcfg(name))
    cfg["divider_px"].update(glyph_px(name))
    c = _prev_cache.get(name)
    if c and time.time() - c[0] < 15:
        st = c[1]
    else:
        st = collect_stats(name, {"playerlist", "tps", "mspt"}, cfg["tps_command"])
        _prev_cache[name] = (time.time(), st)
    force = (request.json or {}).get("as")
    if force in ("off", "starting", "stopping"):  # ver cómo quedaría con el servidor cerrado / iniciando / cerrándose
        st = {**st, "key": force, "online": None, "names": [], "tps": None, "mspt": None, "rss": None, "cpu": None,
              "uptime": None, "version": None, "motd": None}
    has_icon = cfg["thumbnail_mode"] == "server" and server_icon(name) is not None and (st["key"] != "off" or cfg["closed_media"])
    e = build_embed(name, cfg, st, has_icon)
    if has_icon:
        e["thumbnail"] = {"url": f"/api/servers/{name}/fs/download?path=server-icon.png"}
    return jsonify(embed=e, rcon_error=st.get("rcon_error"), has_icon=server_icon(name) is not None, view=st["key"])


# ---- calibración de los divisores con el propio Discord
# Cada símbolo mide distinto según la tipografía de quien mira: lo único fiable es mirarlo en Discord. El bot manda un mensaje
# de prueba con líneas de longitud creciente de cada pieza; la persona elige la última que NO se parte y de ahí sale el ancho real.
CAL_FACTORS = (0.75, 0.85, 0.93, 1.0, 1.07, 1.16, 1.28, 1.45)


def discord_target(name, cfg):
    rec = dload().get(name, {})
    if cfg["mode"] == "webhook":
        hook = rec.get("webhook_url", "")
        if not WEBHOOK_RE.match(hook or ""):
            raise RuntimeError("falta la URL del webhook (o no es válida)")
        return hook, None, lambda mid: f"{hook}/messages/{mid}", "?wait=true"
    if not rec.get("token") or not cfg["channel_id"]:
        raise RuntimeError("falta el token del bot o el ID del canal")
    base = f"https://discord.com/api/v10/channels/{cfg['channel_id']}/messages"
    return base, rec["token"], lambda mid: f"{base}/{mid}", ""


def chat_target(name, cfg):
    """(url, token) para mandar un mensaje de chat: bot -> canal de chat (o el del estado); webhook -> el del chat (o el del estado)."""
    rec = dload().get(name, {})
    if cfg["mode"] == "webhook":
        hook = rec.get("chat_webhook_url") or rec.get("webhook_url", "")
        if not WEBHOOK_RE.match(hook or ""):
            raise RuntimeError("falta la URL del webhook (o no es válida)")
        return hook, None
    ch = cfg["chat_channel_id"] or cfg["channel_id"]
    if not rec.get("token") or not ch:
        raise RuntimeError("falta el token del bot o el ID del canal de chat")
    return f"https://discord.com/api/v10/channels/{ch}/messages", rec["token"]


def chat_text(cfg, name, tag, message):
    """Aplica el formato del chat: {tag}, {message}, {server}; quita los códigos de color §."""
    clean = lambda t: re.sub("§.", "", str(t))
    txt = cfg["chat_format"].replace("{tag}", clean(tag)).replace("{message}", clean(message)).replace("{server}", name)
    return txt[:2000]


CHAT_LOG = DATA / "discord-chat.log"
_chat_log_lock = threading.Lock()


def chat_audit(name, source, tag, message, ok, detail, origin=""):
    """Una línea por mensaje enviado al chat de Discord (qué, cuándo y quién lo pidió): data/discord-chat.log."""
    rec = {"t": int(time.time()), "server": name, "source": source, "ok": ok, "detail": str(detail)[:200], "msg": f"{tag} {message}"[:200], "origin": origin[:300]}
    try:
        with _chat_log_lock:
            lines = CHAT_LOG.read_text(encoding="utf-8").splitlines() if CHAT_LOG.is_file() else []
            lines = (lines + [json.dumps(rec, ensure_ascii=False)])[-400:]
            CHAT_LOG.write_text("\n".join(lines) + "\n", encoding="utf-8")
    except OSError:
        pass


def chat_sync_avatar(name, cfg, hook):
    """Avatar «icono del servidor»: el de un mensaje de webhook solo puede ser una URL, así que se pone como avatar del propio webhook."""
    if not (cfg["mode"] == "webhook" and cfg["chat_avatar_mode"] == "server"):
        return
    raw = server_icon(name)
    if not raw:
        return
    h = hashlib.md5(raw).hexdigest()
    if dload().get(name, {}).get("chat_icon_hash") == h:
        return
    code, _ = discord_req("PATCH", hook, None, {"avatar": "data:image/png;base64," + base64.b64encode(raw).decode()})
    if code == 200:
        dmutate(name, chat_icon_hash=h)


def chat_username(cfg, name):
    return (cfg["chat_webhook_name"].replace("{server}", name).strip() or f"{name} · chat")[:80]


def discord_chat_send(name, tag, message, force=False, source="say", origin=""):
    """Manda al canal de chat de Discord un say / aviso del panel. Devuelve (ok, texto)."""
    cfg = dcfg(name)
    if not (cfg["chat_relay"] or force):
        return True, "desactivado"
    try:
        url, tok = chat_target(name, cfg)
        body = {"content": chat_text(cfg, name, tag, message), "allowed_mentions": {"parse": []}}
        if cfg["mode"] == "webhook":
            body["username"] = chat_username(cfg, name)
            if cfg["chat_avatar_mode"] == "url" and cfg["chat_avatar"]:
                body["avatar_url"] = cfg["chat_avatar"]
            try:
                chat_sync_avatar(name, cfg, url)
            except Exception as e:
                print(f"discord chat avatar ({name}): {e}", flush=True)
        code, j = discord_req("POST", url, tok, body)
        ok, detail = (True, "enviado") if code in (200, 204) else (False, j.get("message") or f"HTTP {code}")
    except Exception as e:
        ok, detail = False, str(e)
    chat_audit(name, source, tag, message, ok, detail, origin)
    return ok, detail


def discord_chat_async(name, tag, message, origin=""):
    """Sin esperar a Discord: el say de la consola no debe tardar más por esto."""
    def run():
        ok, msg = discord_chat_send(name, tag, message, origin=origin)
        if not ok:
            print(f"discord chat ({name}): {msg}", flush=True)
    threading.Thread(target=run, daemon=True).start()


def cal_delete(name, cfg):
    calib = dload().get(name, {}).get("calib") or {}
    if calib.get("message_id"):
        try:
            base, tok, murl, _ = discord_target(name, cfg)
            discord_req("DELETE", murl(calib["message_id"]), tok)
        except Exception:
            pass
    dmutate(name, calib=None)


@app.post("/api/servers/<name>/discord/calibrate")
def discord_calibrate(name):
    server_dir(name)
    cfg = dsan((request.json or {}).get("cfg"), dcfg(name))
    cfg["divider_px"].update(glyph_px(name))
    done = glyph_px(name)
    pieces = []
    for f in cfg["fields"]:
        if f["id"].startswith("divider") and f["on"] and f.get("auto", True):
            parts = stretch_parts((f.get("value") or DIVIDER)[:200])
            for pc in (parts or ()):
                pc = pc.replace(" ", "\u00a0")
                if pc.strip("\u00a0") and pc not in pieces:
                    pieces.append(pc)
    if not pieces:
        return jsonify(error="no hay divisores con ancho automático que calibrar"), 400
    pieces = sorted(pieces, key=lambda p: p in done)[:3]  # primero los que aún no están calibrados; 3 por ronda (límite de campos)
    try:
        base, tok, murl, query = discord_target(name, cfg)
    except RuntimeError as e:
        return jsonify(error=str(e)), 400
    cal_delete(name, cfg)  # si había una prueba anterior sin resolver, se borra
    icon = server_icon(name) if cfg["thumbnail_mode"] == "server" else None
    thumb = bool(icon) or (cfg["thumbnail_mode"] == "url" and cfg["thumbnail"])
    col = EMBED_PX - (THUMB_COL.get(cfg["thumbnail_mode"], 96) if thumb else 0)
    cpx = cfg["divider_px"]
    ks, fields = {}, []
    for pi, pc in enumerate(pieces):
        w0 = cpx.get(pc) or sum(cpx.get(c) or cpx.get(" " if c == "\u00a0" else c) or char_px(" " if c == "\u00a0" else c) for c in pc)
        kl = sorted({max(1, int(col / (w0 * fa))) for fa in CAL_FACTORS})
        ks[pc] = kl
        for ki, k in zip("ABCDEFGH", kl):
            fields.append({"name": f"{pi + 1}{ki}", "value": (pc * k)[:1024], "inline": False})
    legend = "\n".join(f"**{i + 1}** = {p!r}".replace("'", "`").replace("\\xa0", " ") for i, p in enumerate(pieces))
    embed = {"title": "Calibración de divisores (mensaje temporal)", "color": 0x5865F2, "fields": fields,
             "description": "Cada campo de abajo tiene una línea de símbolos. Mira cuál es la **última** (la más larga) que cabe en **una sola línea**, "
                            "sin partirse en dos, y elígela en el panel. Después este mensaje se borra solo.\n" + legend}
    payload = {"embeds": [embed], "allowed_mentions": {"parse": []}}
    files = None
    if icon:
        embed["thumbnail"] = {"url": "attachment://server-icon.png"}
        payload["attachments"] = [{"id": 0, "filename": "server-icon.png"}]
        files = [("server-icon.png", icon, "image/png")]
    elif thumb:
        embed["thumbnail"] = {"url": cfg["thumbnail"]}
    code, j = discord_req("POST", base + query, tok, payload, files)
    if code not in (200, 201) or not j.get("id"):
        return jsonify(error=j.get("message") or f"Discord respondió {code}"), 502
    dmutate(name, calib={"message_id": j["id"], "ks": ks, "col": col})
    return jsonify(pieces=[{"key": p, "label": p.replace("\u00a0", "␣"), "letters": list("ABCDEFGH"[:len(ks[p])])} for p in pieces])


@app.post("/api/servers/<name>/discord/calibrate/apply")
def discord_calibrate_apply(name):
    server_dir(name)
    rec = dload().get(name, {})
    calib = rec.get("calib")
    if not calib:
        return jsonify(error="no hay ninguna calibración en curso"), 400
    saved, notes = dict(rec.get("glyph_px", {})), []
    for pc, idx in ((request.json or {}).get("choices") or {}).items():
        kl = calib["ks"].get(pc)
        if not kl:
            continue
        idx, col = int(idx), calib["col"]
        if idx < 0:  # ni la más corta cabe: el símbolo es más ancho de lo previsto
            w = col / (kl[0] * 0.8)
            notes.append(f"«{pc}»: ninguna línea cabía; vuelve a calibrar para afinar")
        elif idx >= len(kl) - 1:  # cabían todas: el símbolo es más estrecho de lo previsto
            w = col / kl[-1]
            notes.append(f"«{pc}»: cabían todas; vuelve a calibrar para afinar")
        else:  # cabe K_idx pero no K_idx+1: el ancho está entre col/K_next y col/K_fit (se queda al 75 % hacia el lado seguro)
            w = col / (kl[idx] + 0.25 * (kl[idx + 1] - kl[idx]))
        saved[pc] = round(w, 2)
    dmutate(name, glyph_px=saved)
    cal_delete(name, dcfg(name))
    return jsonify(ok=True, saved=saved, notes=notes)


@app.delete("/api/servers/<name>/discord/calibrate")
def discord_calibrate_cancel(name):
    server_dir(name)
    cal_delete(name, dcfg(name))
    return jsonify(ok=True)


@app.post("/api/servers/<name>/discord/send")
def discord_send(name):
    server_dir(name)
    ok, msg = discord_push(name, force_new=bool((request.json or {}).get("new")))
    return (jsonify(ok=True, message=msg) if ok else (jsonify(error=msg), 502))


# ================================================================ versión y actualizaciones desde la web
# La versión instalada es el commit de Git del que se instaló (install.sh escribe VERSION). El panel la compara con la rama
# de GitHub y, si hay cambios, enseña sus notas (mensajes de commit). El botón «Actualizar» lanza /usr/local/bin/mcpanel-update
# (como root, vía sudoers), que descarga el último commit y ejecuta update.sh.
UPDATE_REPO = CFG.get("update_repo", "mizancrafti/mcpanel")
UPDATE_BRANCH = CFG.get("update_branch", "main")
UPDATER = Path("/usr/local/bin/mcpanel-update")
SHA_RE = re.compile(r"^[0-9a-f]{40}$")


def local_version():
    try:
        v = (BASE_DIR / "VERSION").read_text().strip().lower()
        if SHA_RE.match(v):
            return v
    except OSError:
        pass
    try:  # instalación hecha desde un clon (sin VERSION): leer .git a mano, sin ejecutar git
        g = BASE_DIR / ".git"
        head = (g / "HEAD").read_text().strip()
        if SHA_RE.match(head):
            return head
        ref = head.split(" ", 1)[1]
        if (g / ref).is_file():
            return (g / ref).read_text().strip()
        for line in (g / "packed-refs").read_text().splitlines():
            if line.endswith(" " + ref):
                return line.split()[0]
    except (OSError, IndexError):
        pass
    return None


def gh_api(path):
    req = urllib.request.Request("https://api.github.com" + path, headers={"User-Agent": "mcpanel-update-check", "Accept": "application/vnd.github+json"})
    try:
        with urllib.request.urlopen(req, timeout=8) as r:
            return r.status, json.loads(r.read())
    except urllib.error.HTTPError as e:
        return e.code, {}


def split_msg(msg):
    title, _, body = (msg or "").partition("\n")
    return title.strip(), body.strip()


_upd_cache = {"t": 0, "v": None, "data": None}


@app.get("/api/version")
def version():
    return jsonify(version=local_version(), updater=UPDATER.exists() and CFG.get("allow_panel_update", True))


@app.get("/api/update/check")
def update_check():
    cur = local_version()
    if not CFG.get("update_check", True):
        return jsonify(current=cur, available=False, disabled=True)
    c = _upd_cache
    if not request.args.get("force") and c["data"] and c["v"] == cur and time.time() - c["t"] < 600:
        return jsonify(c["data"])
    data = {"current": cur, "available": False, "updater": UPDATER.exists() and CFG.get("allow_panel_update", True)}
    try:
        code, latest = gh_api(f"/repos/{UPDATE_REPO}/commits/{UPDATE_BRANCH}")
        if code != 200:
            raise RuntimeError(f"GitHub respondió {code}")
        data["latest"] = latest["sha"]
        if not cur:
            data["reason"] = "No sé qué versión tienes instalada: actualiza una vez con sudo ./update.sh y a partir de ahí te aviso."
        elif cur == latest["sha"]:
            pass
        else:
            code, cmp_ = gh_api(f"/repos/{UPDATE_REPO}/compare/{cur}...{latest['sha']}")
            if code == 404:
                data["reason"] = "Tu versión no está en GitHub (¿cambios sin subir?): no puedo comparar."
            elif code == 200 and cmp_.get("status") in ("ahead", "diverged"):
                notes = []
                for cm in reversed(cmp_.get("commits", [])[-20:]):
                    t, b = split_msg(cm["commit"]["message"])
                    notes.append({"sha": cm["sha"][:7], "title": t, "body": b, "date": cm["commit"]["author"]["date"]})
                data.update(available=True, behind=cmp_.get("ahead_by", len(notes)), notes=notes)
    except Exception as e:
        data["error"] = str(e)
    if "error" not in data:
        c.update(t=time.time(), v=cur, data=data)
    return jsonify(data)


@app.post("/api/update/apply")
def update_apply():
    if not CFG.get("allow_panel_update", True):
        return jsonify(error="la actualización desde el panel está desactivada (allow_panel_update)"), 403
    if not UPDATER.exists():
        return jsonify(error="falta el actualizador: ejecuta una vez sudo ./update.sh desde tu clon (lo instala)"), 400
    try:
        r = subprocess.run(["sudo", "-n", str(UPDATER)], capture_output=True, text=True, timeout=20)
    except Exception as e:
        return jsonify(error=str(e)), 500
    if r.returncode != 0:
        return jsonify(error=(r.stderr or r.stdout or "no se pudo lanzar el actualizador").strip()[-400:]), 500
    return jsonify(ok=True)


@app.get("/api/update/status")
def update_status():
    try:
        log = (BASE_DIR / "data" / "update.log").read_text(encoding="utf-8", errors="replace")[-3000:]
    except OSError:
        log = ""
    return jsonify(version=local_version(), log=log)


# ================================================================ logs (SSE)
def sse(obj):
    return "data: " + json.dumps(obj) + "\n\n"


MONTHS_ES = ["ene", "feb", "mar", "abr", "may", "jun", "jul", "ago", "sept", "oct", "nov", "dic"]
MONTHS_EN = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"]
_LOGLINE = re.compile(r"^\[([^\]]+)\] (\[Server thread/INFO\](?: \[[^\]]*\])?):")


def log_style(name):
    """Mira el final de latest.log y devuelve (muestra de hora, cabecera) de una línea del hilo del servidor,
    para que lo que anota el panel (say, avisos) tenga EXACTAMENTE el mismo formato que Minecraft."""
    try:
        with open(ROOT / name / "logs" / "latest.log", "rb") as fh:
            fh.seek(0, 2)
            fh.seek(max(0, fh.tell() - 65536))
            lines = fh.read().decode("utf-8", "replace").splitlines()
    except OSError:
        return None, "[Server thread/INFO]"
    best = None
    for l in reversed(lines):
        m = _LOGLINE.match(l)
        if m:
            if "MinecraftServer" in m.group(2):
                return m.group(1), m.group(2)
            best = best or m
    return (best.group(1), best.group(2)) if best else (None, "[Server thread/INFO]")


def fmt_now(sample):
    """Hora actual con el mismo formato que la muestra del log (p. ej. 05dic2026 16:34:21.826, 2026-12-05 16:34:21 o 16:34:21)."""
    t = time.time()
    lt, ms = time.localtime(t), int(t % 1 * 1000)
    hms = time.strftime("%H:%M:%S", lt)
    sample = sample or ""
    m = re.match(r"^\d{2}([A-Za-z.]{3,5})\d{4} \d{2}:\d{2}:\d{2}(\.\d+)?$", sample)
    if m:
        es = m.group(1).lower().rstrip(".") in [x.lower() for x in MONTHS_ES] + ["sep"]
        mon = (MONTHS_ES if es else MONTHS_EN)[lt.tm_mon - 1]
        return f"{lt.tm_mday:02d}{mon}{lt.tm_year} {hms}" + (f".{ms:03d}" if m.group(2) else "")
    m = re.match(r"^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}(\.\d+)?$", sample)
    if m:
        return time.strftime("%Y-%m-%d ", lt) + hms + (f".{ms:03d}" if m.group(1) else "")
    return hms + (f".{ms:03d}" if re.match(r"^\d{2}:\d{2}:\d{2}\.\d+$", sample) else "")


def panel_log(name, who, text):
    """Anota en logs/panel.log lo que se difunde con tellraw (Minecraft solo registra el chat y el say, no el tellraw),
    con el mismo formato que las líneas de latest.log (hora, hilo, logger)."""
    try:
        d = ROOT / name / "logs"
        d.mkdir(exist_ok=True)
        f = d / "panel.log"
        if f.exists() and f.stat().st_size > 1_000_000:   # rotación sencilla
            f.replace(d / "panel-old.log")
        text = re.sub("§.", "", text).replace("\n", " ")
        sample, header = log_style(name)
        with open(f, "a", encoding="utf-8") as fh:
            fh.write(f"[{fmt_now(sample)}] {header}: {text}\n")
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
    threading.Thread(target=discord_worker, daemon=True).start()
    threading.Thread(target=tps_worker, daemon=True).start()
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
