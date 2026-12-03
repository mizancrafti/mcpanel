#!/bin/bash
# Actualiza una instalación existente de MC Panel (también una hecha a mano o con una versión anterior).
#
#   sudo ./update.sh                actualiza: detecta usuario, carpeta, puerto y servidores de la instalación actual
#   sudo ./update.sh --rollback     vuelve a la copia de seguridad más reciente (cada actualización hace una)
#   sudo ./update.sh --dir /ruta    si el panel no está en /opt/mcpanel
#
# Lo hace install.sh: copia de seguridad, código nuevo, dependencias, opciones nuevas en config.json (tus valores
# no se tocan), scripts de /usr/local/bin (los anteriores quedan en .bak), sudoers (conserva tus servicios y añade
# 'kill'), pre-arranque de cada servidor y reinicio del panel comprobando que responde.
# Cualquier otra opción de install.sh (p. ej. --no-start) se le pasa tal cual.
set -euo pipefail

HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
DIR=/opt/mcpanel; DESTDIR=""; ROLLBACK=0; PASS=()
die() { echo "ERROR: $*" >&2; exit 1; }
say() { echo "==> $*"; }

while [ $# -gt 0 ]; do
    case "$1" in
        --rollback) ROLLBACK=1; shift ;;
        --dir) DIR="${2:?}"; PASS+=("$1" "$2"); shift 2 ;;
        --destdir) DESTDIR="${2:?}"; PASS+=("$1" "$2"); shift 2 ;;
        -h|--help) sed -n '2,/^set -euo/p' "$0" | sed '$d' | sed 's/^# \{0,1\}//'; exit 0 ;;
        *) PASS+=("$1"); shift ;;
    esac
done
D="$DESTDIR"

if [ -z "$DESTDIR" ] && [ "$(id -u)" -ne 0 ]; then die "ejecútalo con sudo"; fi
[ -f "$D$DIR/app.py" ] || die "no encuentro una instalación de MC Panel en $DIR (si es nueva usa ./install.sh; si está en otra carpeta, usa --dir)"

if [ "$ROLLBACK" -eq 1 ]; then
    BK="$(ls -d "$D$DIR".bak-* 2>/dev/null | sort | tail -1 || true)"
    [ -n "$BK" ] || die "no hay copias de seguridad de $DIR"
    say "restaurando la copia $BK"
    rm -rf "$D$DIR/static" "$D$DIR/scripts"
    cp -a "$BK"/. "$D$DIR"/
    for f in mc-rcon mc-stop.sh mc-prestart.sh; do   # scripts de /usr/local/bin que se guardaron como .bak
        if [ -f "$D/usr/local/bin/$f.bak" ]; then mv -f "$D/usr/local/bin/$f.bak" "$D/usr/local/bin/$f"; say "  $f restaurado"; fi
    done
    if [ -z "$DESTDIR" ]; then
        systemctl restart mcpanel
        port="$(python3 -c "import json,sys; print(json.load(open(sys.argv[1], encoding='utf-8')).get('port', 8080))" "$DIR/config.json" 2>/dev/null || echo 8080)"
        ok=0
        for _ in $(seq 1 12); do
            if curl -fsS -m 2 "http://127.0.0.1:$port/api/system" >/dev/null 2>&1; then ok=1; break; fi
            sleep 1
        done
        if [ "$ok" -eq 1 ]; then say "el panel responde con la versión anterior"
        else echo "AVISO: el panel no responde en el puerto $port; mira: journalctl -u mcpanel -n 30"; fi
    fi
    say "hecho. Para volver a la versión nueva: sudo ./update.sh"
    exit 0
fi

exec "$HERE/install.sh" ${PASS[@]+"${PASS[@]}"}
