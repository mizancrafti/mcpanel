#!/bin/bash
# Instalador de MC Panel (Linux con systemd). Se puede volver a ejecutar para actualizar:
# no pisa config.json ni data/.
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

usage() { sed -n '2,/^set -euo/p' "$0" | sed '$d' | sed 's/^# \{0,1\}//'; }
die() { echo "ERROR: $*" >&2; exit 1; }
say() { echo "==> $*"; }

while [ $# -gt 0 ]; do
    case "$1" in
        --user) RUN_USER="${2:?}"; shift 2 ;;
        --root) MC_ROOT="${2:?}"; shift 2 ;;
        --servers) SERVERS="${2:?}"; shift 2 ;;
        --dir) DIR="${2:?}"; shift 2 ;;
        --port) PORT="${2:?}"; shift 2 ;;
        --no-start) START=0; shift ;;
        --destdir) DESTDIR="${2:?}"; shift 2 ;;
        -h|--help) usage; exit 0 ;;
        *) die "opción desconocida: $1 (usa --help)" ;;
    esac
done
case "$PORT" in ''|*[!0-9]*) die "--port debe ser un número" ;; esac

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
D="$DESTDIR"   # prefijo para todas las rutas del sistema (vacío en una instalación normal)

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
IFS=',' read -r -a SERVER_LIST <<< "$SERVERS"
[ -n "$SERVERS" ] && say "servidores: ${SERVER_LIST[*]}" || echo "AVISO: no he detectado servidores en $MC_ROOT; se instalará el panel sin permisos de systemd (usa --servers)"

# ---------------------------------------------------------------- panel
say "copiando el panel a $D$DIR"
install -d "$D$DIR"
# Copia solo si difiere (compatibles con git pull + install.sh)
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
    say "config.json ya existe: no se toca"
fi
if [ -z "$DESTDIR" ]; then
    say "creando el entorno de Python (venv) e instalando dependencias"
    python3 -m venv "$DIR/venv"
    "$DIR/venv/bin/pip" install -q --upgrade pip >/dev/null 2>&1 || true
    "$DIR/venv/bin/pip" install -q -r "$DIR/requirements.txt"
    chown -R "$RUN_USER": "$DIR"
fi

# scripts de apagado/arranque de los servidores
say "instalando mc-rcon, mc-stop.sh y mc-prestart.sh en $D/usr/local/bin"
install -d "$D/usr/local/bin"
install -m 755 "$HERE"/scripts/mc-rcon "$HERE"/scripts/mc-stop.sh "$HERE"/scripts/mc-prestart.sh "$D/usr/local/bin/"

# ---------------------------------------------------------------- systemd
say "creando mcpanel.service"
install -d "$D/etc/systemd/system"
sed -e "s|@USER@|$RUN_USER|g" -e "s|@DIR@|$DIR|g" "$HERE/deploy/mcpanel.service.in" > "$D/etc/systemd/system/mcpanel.service"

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
        sleep 2
        systemctl is-active --quiet mcpanel && say "mcpanel está en marcha" || echo "AVISO: mcpanel no arrancó; mira: journalctl -u mcpanel -n 30"
    else
        systemctl enable mcpanel
    fi
fi

IP="$(hostname -I 2>/dev/null | awk '{print $1}')"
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
