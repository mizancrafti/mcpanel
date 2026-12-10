#!/bin/bash
# Instalador de MC Panel (Linux con systemd).
# Si ya hay una instalación (también una hecha a mano), la ACTUALIZA reutilizando su usuario, carpeta, puerto,
# root y servidores, sin pisar config.json (solo añade las opciones nuevas) ni data/. Antes hace una copia de
# seguridad. Para actualizar es más cómodo:  sudo ./update.sh   (y  sudo ./update.sh --rollback  para volver atrás).
#
#   sudo ./install.sh --user minecraft --root /srv/minecraft --servers survival,creative
#
# Opciones:
#   --user USUARIO     usuario que ejecuta el panel y los servidores      (por defecto: minecraft)
#   --root CARPETA     carpeta que contiene las carpetas de los servidores (por defecto: /srv/minecraft)
#   --servers a,b,c    carpetas de servidor a gestionar (por defecto: las que se detecten en --root)
#   --dir CARPETA      dónde instalar el panel                            (por defecto: /opt/mcpanel)
#   --port PUERTO      puerto web del panel                               (por defecto: 8080)
#   --no-start         instalar pero no arrancar el servicio
#   --destdir CARPETA  solo generar los archivos dentro de esa carpeta (pruebas; no toca el sistema)
#   -h, --help         esta ayuda
set -euo pipefail

HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
DIR=/opt/mcpanel; RUN_USER=minecraft; MC_ROOT=/srv/minecraft; PORT=8080; SERVERS=""; DESTDIR=""; START=1
USER_SET=0; ROOT_SET=0; DIR_SET=0; PORT_SET=0   # 1 = el valor lo has puesto tú con una opción (manda sobre lo detectado)

usage() { sed -n '2,/^set -euo/p' "$0" | sed '$d' | sed 's/^# \{0,1\}//'; }
die() { echo "ERROR: $*" >&2; exit 1; }
say() { echo "==> $*"; }

while [ $# -gt 0 ]; do
    case "$1" in
        --user) RUN_USER="${2:?}"; USER_SET=1; shift 2 ;;
        --root) MC_ROOT="${2:?}"; ROOT_SET=1; shift 2 ;;
        --servers) SERVERS="${2:?}"; shift 2 ;;
        --dir) DIR="${2:?}"; DIR_SET=1; shift 2 ;;
        --port) PORT="${2:?}"; PORT_SET=1; shift 2 ;;
        --no-start) START=0; shift ;;
        --destdir) DESTDIR="${2:?}"; shift 2 ;;
        -h|--help) usage; exit 0 ;;
        *) die "opción desconocida: $1 (usa --help)" ;;
    esac
done
D="$DESTDIR"   # prefijo para todas las rutas del sistema (vacío en una instalación normal)

# ---------------------------------------------------------------- ¿ya hay una instalación? Se reutilizan sus valores
UNIT_FILE="$D/etc/systemd/system/mcpanel.service"
if [ -f "$UNIT_FILE" ]; then
    v="$(sed -n 's/^User=//p' "$UNIT_FILE" | head -1)"
    if [ "$USER_SET" -eq 0 ] && [ -n "$v" ]; then RUN_USER="$v"; fi
    v="$(sed -n 's/^WorkingDirectory=//p' "$UNIT_FILE" | head -1)"
    if [ "$DIR_SET" -eq 0 ] && [ -n "$v" ]; then DIR="$v"; fi
fi
UPDATE=0
if [ -f "$D$DIR/app.py" ]; then UPDATE=1; fi
if [ -f "$D$DIR/config.json" ] && command -v python3 >/dev/null; then
    cfg="$(python3 - "$D$DIR/config.json" <<'EOF'
import json, sys
c = json.load(open(sys.argv[1], encoding="utf-8")); print(c.get("root", ""), c.get("port", ""), sep="\t")
EOF
)" || cfg=""
    IFS=$'\t' read -r cfg_root cfg_port <<< "$cfg" || true
    if [ "$ROOT_SET" -eq 0 ] && [ -n "${cfg_root:-}" ]; then MC_ROOT="$cfg_root"; fi
    if [ "$PORT_SET" -eq 0 ] && [ -n "${cfg_port:-}" ]; then PORT="$cfg_port"; fi
fi
case "$PORT" in ''|*[!0-9]*) die "el puerto debe ser un número (valor: '$PORT')" ;; esac
if [ "$UPDATE" -eq 1 ]; then
    say "instalación existente en $DIR (usuario $RUN_USER, root $MC_ROOT, puerto $PORT): se actualiza"
fi

# ---------------------------------------------------------------- comprobaciones
if [ -z "$DESTDIR" ]; then
    [ "$(id -u)" -eq 0 ] || die "ejecútalo con sudo"
    command -v systemctl >/dev/null || die "este programa necesita systemd (no encuentro systemctl)"
    id "$RUN_USER" >/dev/null 2>&1 || die "el usuario '$RUN_USER' no existe: créalo o usa --user con el que ejecuta tus servidores"
    [ -d "$MC_ROOT" ] || die "la carpeta --root ($MC_ROOT) no existe"
    command -v python3 >/dev/null || die "falta python3 (Arch: pacman -S python | Debian/Ubuntu: apt install python3 python3-venv | Fedora: dnf install python3)"
    python3 -c "import venv, ensurepip" 2>/dev/null || die "falta el módulo venv de Python (Debian/Ubuntu: apt install python3-venv)"
    command -v curl >/dev/null || die "falta curl (lo usa el pre-arranque de los servidores)"
    command -v ss >/dev/null || echo "AVISO: falta 'ss' (paquete iproute2); sin él, mc-prestart.sh no podrá comprobar que el puerto está libre"
fi
SYSTEMCTL="$(command -v systemctl || true)"; SYSTEMCTL="${SYSTEMCTL:-/usr/bin/systemctl}"

# servidores a gestionar
if [ -z "$SERVERS" ]; then
    for d in "$MC_ROOT"/*/; do
        [ -d "$d" ] || continue
        for f in server.properties eula.txt run.sh libraries world; do
            if [ -e "$d$f" ]; then SERVERS="$SERVERS $(basename "$d")"; break; fi
        done
    done
    SERVERS="$(echo "$SERVERS" | xargs | tr ' ' ',')"
fi
SUDOERS_FILE="$D/etc/sudoers.d/mcpanel"
if [ -f "$SUDOERS_FILE" ]; then   # no perder servicios que ya tenías autorizados
    prev="$(grep -o 'systemctl [a-z]* [A-Za-z0-9_.@-]*\.service' "$SUDOERS_FILE" | awk '{print $3}' | sed 's/\.service$//' | sort -u | tr '\n' ',')"
    merged="$(printf '%s\n' $(echo "$SERVERS,$prev" | tr ',' ' ') | sort -u | tr '\n' ',' | sed 's/,$//')"
    if [ "$merged" != "$SERVERS" ]; then say "conservo los servicios que ya tenías en el sudoers: ${merged}"; SERVERS="$merged"; fi
fi
IFS=',' read -r -a SERVER_LIST <<< "$SERVERS"
[ -n "$SERVERS" ] && say "servidores: ${SERVER_LIST[*]}" || echo "AVISO: no he detectado servidores en $MC_ROOT; se instalará el panel sin permisos de systemd (usa --servers)"

# ---------------------------------------------------------------- panel
if [ "$UPDATE" -eq 1 ]; then
    BK="$D$DIR.bak-$(date +%Y%m%d-%H%M%S)"
    install -d "$BK"
    for f in app.py requirements.txt config.json static scripts; do
        if [ -e "$D$DIR/$f" ]; then cp -a "$D$DIR/$f" "$BK/"; fi
    done
    say "copia de seguridad de la versión anterior en $BK"
    ls -dt "$D$DIR".bak-* 2>/dev/null | tail -n +6 | xargs -r rm -rf    # se guardan las 5 últimas
fi
say "copiando el panel a $D$DIR"
install -d "$D$DIR"
# Copia solo si difiere (evita error "mismo fichero" al actualizar)
copy_if_diff() { [ -e "$2" ] && cmp -s "$1" "$2" || cp -f "$1" "$2"; }
copy_if_diff "$HERE/app.py" "$D$DIR/app.py"
copy_if_diff "$HERE/requirements.txt" "$D$DIR/requirements.txt"
copy_if_diff "$HERE/config.example.json" "$D$DIR/config.example.json"
# static y scripts: sincroniza borrando lo que ya no existe en origen
rsync -a --delete "$HERE/static/" "$D$DIR/static/"
rsync -a --delete "$HERE/scripts/" "$D$DIR/scripts/"
if [ ! -f "$D$DIR/config.json" ]; then
    cp "$HERE/config.example.json" "$D$DIR/config.json"
    python3 - "$D$DIR/config.json" "$MC_ROOT" "$PORT" <<'EOF'
import json, sys
p, root, port = sys.argv[1], sys.argv[2], int(sys.argv[3])
c = json.load(open(p, encoding="utf-8")); c["root"] = root; c["port"] = port
json.dump(c, open(p, "w", encoding="utf-8"), indent=2, ensure_ascii=False); open(p, "a").write("\n")
EOF
    say "config.json creado (edítalo para cambiar redes permitidas, textos del cartel, etc.)"
else
    ROOT_ARG=""; PORT_ARG=""   # solo si los has indicado con --root / --port
    if [ "$ROOT_SET" -eq 1 ]; then ROOT_ARG="$MC_ROOT"; fi
    if [ "$PORT_SET" -eq 1 ]; then PORT_ARG="$PORT"; fi
    added="$(python3 - "$D$DIR/config.json" "$HERE/config.example.json" "$ROOT_ARG" "$PORT_ARG" <<'EOF'
import json, sys
cur_p, ex_p, root_o, port_o = sys.argv[1], sys.argv[2], sys.argv[3], sys.argv[4]
cur = json.load(open(cur_p, encoding="utf-8")); ex = json.load(open(ex_p, encoding="utf-8"))
added = []
def merge(c, e, prefix=""):
    for k, v in e.items():
        if k not in c:
            c[k] = v; added.append(prefix + k)
        elif isinstance(v, dict) and isinstance(c[k], dict):
            merge(c[k], v, prefix + k + ".")
merge(cur, ex)
if root_o and cur.get("root") != root_o:
    cur["root"] = root_o; added.append("root=" + root_o)
if port_o and cur.get("port") != int(port_o):
    cur["port"] = int(port_o); added.append("port=" + port_o)
if added:
    json.dump(cur, open(cur_p, "w", encoding="utf-8"), indent=2, ensure_ascii=False); open(cur_p, "a").write("\n")
print(", ".join(added))
EOF
)"
    if [ -n "$added" ]; then say "config.json: añadido/cambiado ($added); el resto de tus valores no se toca"
    else say "config.json ya está al día: no se toca"; fi
fi
if [ -z "$DESTDIR" ]; then
    say "creando el entorno de Python (venv) e instalando dependencias"
    python3 -m venv "$DIR/venv"
    "$DIR/venv/bin/pip" install -q --upgrade pip >/dev/null 2>&1 || true
    "$DIR/venv/bin/pip" install -q -r "$DIR/requirements.txt"
    chown -R "$RUN_USER": "$DIR"
fi

# scripts de apagado/arranque de los servidores
say "instalando mc-rcon, mc-stop.sh, mc-prestart.sh, mc-log y mc-discord en $D/usr/local/bin"
install -d "$D/usr/local/bin"
for f in mc-rcon mc-stop.sh mc-prestart.sh; do
    if [ -f "$D/usr/local/bin/$f" ] && ! cmp -s "$HERE/scripts/$f" "$D/usr/local/bin/$f"; then
        cp -a "$D/usr/local/bin/$f" "$D/usr/local/bin/$f.bak"; say "  $f cambia: la versión anterior queda en $f.bak"
    fi
done
install -m 755 "$HERE"/scripts/mc-rcon "$HERE"/scripts/mc-stop.sh "$HERE"/scripts/mc-prestart.sh "$HERE"/scripts/mc-log "$HERE"/scripts/mc-discord "$D/usr/local/bin/"

say "instalando el actualizador (botón «Actualizar» del panel) y la versión instalada"
sed -e "s|@DIR@|$DIR|g" -e "s|@REPO@|${MCPANEL_REPO:-mizancrafti/mcpanel}|g" -e "s|@BRANCH@|${MCPANEL_BRANCH:-main}|g" \
    "$HERE/scripts/mcpanel-update" > "$D/usr/local/bin/mcpanel-update"
chmod 755 "$D/usr/local/bin/mcpanel-update"
upd_tmp="$(mktemp)"
printf '# Generado por MC Panel: el botón «Actualizar» del panel solo puede lanzar este script\n%s ALL=(root) NOPASSWD: /usr/local/bin/mcpanel-update\n' "$RUN_USER" > "$upd_tmp"
if [ -z "$DESTDIR" ] && command -v visudo >/dev/null; then
    visudo -cf "$upd_tmp" >/dev/null || { rm -f "$upd_tmp"; die "el sudoers del actualizador no es válido"; }
fi
install -d "$D/etc/sudoers.d"
install -m 440 "$upd_tmp" "$D/etc/sudoers.d/mcpanel-update"; rm -f "$upd_tmp"
# versión instalada = commit del clon desde el que se instala (el panel la compara con GitHub)
if ver="$(git -c safe.directory="$HERE" -C "$HERE" rev-parse HEAD 2>/dev/null)" && [ -n "$ver" ]; then
    printf '%s\n' "$ver" > "$D$DIR/VERSION"
fi

# ---------------------------------------------------------------- systemd
install -d "$D/etc/systemd/system"
if [ ! -f "$UNIT_FILE" ] || [ "$USER_SET" -eq 1 ] || [ "$DIR_SET" -eq 1 ]; then
    say "creando mcpanel.service"
    sed -e "s|@USER@|$RUN_USER|g" -e "s|@DIR@|$DIR|g" "$HERE/deploy/mcpanel.service.in" > "$UNIT_FILE"
else
    say "mcpanel.service ya existe: no se toca"
fi

if [ -n "$SERVERS" ]; then
    say "permitiendo a '$RUN_USER' encender/apagar/reiniciar/matar solo esos servicios (sudoers)"
    rules=""
    for s in "${SERVER_LIST[@]}"; do
        for a in start stop restart; do rules="$rules${rules:+, }$SYSTEMCTL $a $s.service"; done
        rules="$rules, $SYSTEMCTL kill --signal=SIGKILL $s.service"
    done
    tmp="$(mktemp)"
    printf '# Generado por MC Panel: el panel solo puede controlar estos servicios\n%s ALL=(root) NOPASSWD: %s\n' "$RUN_USER" "$rules" > "$tmp"
    if [ -z "$DESTDIR" ] && command -v visudo >/dev/null; then
        visudo -cf "$tmp" >/dev/null || { rm -f "$tmp"; die "el sudoers generado no es válido"; }
    fi
    install -d "$D/etc/sudoers.d"
    install -m 440 "$tmp" "$D/etc/sudoers.d/mcpanel"; rm -f "$tmp"

    say "añadiendo el pre-arranque (libera el puerto del cartel de «servidor cerrado»)"
    for s in "${SERVER_LIST[@]}"; do
        dd="$D/etc/systemd/system/$s.service.d"
        install -d "$dd"
        printf '[Service]\nExecStartPre=/usr/local/bin/mc-prestart.sh %s http://127.0.0.1:%s\n' "$s" "$PORT" > "$dd/mcpanel.conf"
        # versiones antiguas de este mismo proyecto: evitar que el pre-arranque corra dos veces
        for old in fake-release.conf mc-panel.conf; do
            if [ -f "$dd/$old" ] && grep -q "mc-prestart.sh\|fake/release" "$dd/$old"; then rm -f "$dd/$old"; fi
        done
    done
fi

if [ -z "$DESTDIR" ]; then
    systemctl daemon-reload
    if [ "$START" -eq 1 ]; then
        systemctl enable mcpanel
        systemctl restart mcpanel   # también al actualizar: así carga el código nuevo
        ok=0
        for _ in $(seq 1 12); do
            if curl -fsS -m 2 "http://127.0.0.1:$PORT/api/system" >/dev/null 2>&1; then ok=1; break; fi
            sleep 1
        done
        if [ "$ok" -eq 1 ]; then say "el panel responde en el puerto $PORT"
        else echo "AVISO: el panel no responde en http://127.0.0.1:$PORT; mira: journalctl -u mcpanel -n 30  (para volver atrás: sudo ./update.sh --rollback)"; fi
    else
        systemctl enable mcpanel
    fi
fi

IP="$(hostname -I 2>/dev/null | awk '{print $1}')"
if [ "$UPDATE" -eq 1 ]; then
    cat <<EOF

================ ACTUALIZADO ================
Panel:  http://${IP:-IP-DEL-SERVIDOR}:$PORT     (recarga el navegador con Ctrl+F5)
Copia de seguridad de lo anterior:  $BK
Si algo va mal:  sudo ./update.sh --rollback
(Los pasos de ExecStop / RCON siguen en el README si todavía no los has hecho.)
EOF
    exit 0
fi
cat <<EOF

================ LISTO ================
Panel:  http://${IP:-IP-DEL-SERVIDOR}:$PORT      (sin login: limita quién llega con "allowed_networks" en $DIR/config.json)

Pasos manuales que quedan (el instalador NO toca tus servicios, salvo el pre-arranque):
 1) Cuenta atrás al apagar: en la unidad de cada servidor pon
        ExecStop=/usr/local/bin/mc-stop.sh <carpeta> <Nombre>
        TimeoutStopSec=180
    y comprueba el RCON sin parar nada:   sudo -u $RUN_USER /usr/local/bin/mc-stop.sh --test <carpeta> <Nombre>
 2) RCON: en el panel, pestaña Propiedades -> «Activar RCON», Guardar y reiniciar el servidor.
 3) Si tu servicio no se llama <carpeta>.service, indícalo en "units" de $DIR/config.json
    y añade ese servicio al sudoers.
EOF
