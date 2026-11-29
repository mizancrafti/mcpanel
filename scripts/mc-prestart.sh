#!/bin/bash
# Antes de arrancar el servidor real: pide al panel que cierre el cartel de "servidor cerrado",
# espera a que el puerto esté de verdad libre y, si no lo está, dice en el journal QUIÉN lo ocupa.
# Uso (ExecStartPre=):  mc-prestart.sh <carpeta> [url-del-panel]
#   p. ej.  ExecStartPre=/usr/local/bin/mc-prestart.sh survival
# Variables opcionales: MC_ROOT (/srv/minecraft).

DIR="${1:?falta la carpeta del servidor}"
PANEL="${2:-http://127.0.0.1:8080}"
ROOT="${MC_ROOT:-/srv/minecraft}"
PROPS="$ROOT/$DIR/server.properties"

PORT="$(grep -m1 '^server-port=' "$PROPS" 2>/dev/null | cut -d= -f2)"
PORT="${PORT:-25565}"

echo "[mc-prestart] pidiendo al panel ($PANEL) que libere el puerto $PORT"
if out="$(curl -fsS -m 5 -X POST "$PANEL/api/servers/$DIR/fake/release" 2>&1)"; then
    echo "[mc-prestart] panel: $out"
else
    echo "[mc-prestart] el panel no respondió ($out); sigo por si el puerto ya estaba libre"
fi

for _ in $(seq 1 20); do                       # hasta 10 s
    holder="$(ss -H -ltnp "sport = :$PORT" 2>/dev/null)"
    if [ -z "$holder" ]; then
        echo "[mc-prestart] puerto $PORT libre"
        exit 0
    fi
    sleep 0.5
done

echo "[mc-prestart] ERROR: el puerto $PORT sigue ocupado, el servidor no puede arrancar. Lo tiene:"
echo "$holder"
echo "[mc-prestart] (si pone python/mcpanel es el cartel; si pone java, ya hay otro servidor corriendo)"
echo "[mc-prestart] diagnóstico del panel: $(curl -fsS -m 3 "$PANEL/api/servers/$DIR/fake/diag" 2>&1)"
exit 1
