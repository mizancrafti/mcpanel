#!/bin/bash
# Apagado con cuenta atrás para un servidor de Minecraft gestionado por systemd (para ExecStop=).
# Uso:  mc-stop.sh <carpeta> [nombre]      (el nombre es opcional y solo sale en el journal; los avisos ya llevan [server])
#   p. ej.  ExecStop=/usr/local/bin/mc-stop.sh survival Survival
# Comprobación SIN parar el servidor:   sudo -u minecraft /usr/local/bin/mc-stop.sh --test survival Survival
# Necesita mc-rcon (cliente RCON incluido, solo usa Python estándar) instalado junto a este script o en /usr/local/bin.
# El puerto y la contraseña RCON se leen de server.properties: no hay que escribirlos en la unidad.
# Si el chat de Discord está activado en el panel, los avisos también salen allí (necesita mc-discord, junto a este script o en /usr/local/bin).
# Variables opcionales (se pueden poner en la unidad con Environment=):
#   MC_ROOT (/srv/minecraft), MC_UNIT (<carpeta>.service), MC_TAG ([server]), MC_RCON (ruta de mc-rcon),
#   MC_MSG_30 / MC_MSG_10 / MC_MSG_5 / MC_MSG_CLOSE: textos de los avisos (admiten códigos de color §).
#   MC_SKIP_EMPTY=0: hacer siempre la cuenta atrás (por defecto se omite si no hay nadie conectado).

TEST=0
if [ "$1" = "--test" ]; then TEST=1; shift; fi

DIR="${1:?falta la carpeta del servidor}"
NAME="${2:-$1}"
ROOT="${MC_ROOT:-/srv/minecraft}"
UNIT="${MC_UNIT:-$DIR.service}"
TAG="${MC_TAG:-[server]}"
S="${MC_SLEEP_SCALE:-1}"            # 0 solo para pruebas (sin esperas)
PROPS="$ROOT/$DIR/server.properties"

prop() { grep -m1 "^$1=" "$PROPS" 2>/dev/null | cut -d= -f2-; }

HOST=127.0.0.1
PORT="$(prop rcon.port)"; PORT="${PORT:-25575}"
PASS="$(prop rcon.password)"

# cliente RCON propio (no usa el "mcrcon" del sistema, que puede ser otro programa)
HERE="$(dirname "$(readlink -f "$0")")"
RCON="${MC_RCON:-}"
if [ -z "$RCON" ]; then
    for c in "$HERE/mc-rcon" /usr/local/bin/mc-rcon; do [ -x "$c" ] && { RCON="$c"; break; }; done
fi
# RC_TO = segundos máximos de espera de esa orden (5 por defecto: un aviso no debe dejar el cierre colgado 10 s por orden).
# Si RCON tarda 3 s o más, lo dice en el journal: es la pista para saber por qué el cierre va lento.
rc() {
    local t0=$SECONDS rcode d
    MCRCON_TIMEOUT="${RC_TO:-5}" "$RCON" -H "$HOST" -P "$PORT" -p "$PASS" "$@" > /dev/null; rcode=$?
    d=$((SECONDS - t0))
    [ "$d" -ge 3 ] && echo "[mc-stop] ATENCIÓN: RCON tardó ${d} s con: $*"
    [ "$rcode" -ne 0 ] && { echo "[mc-stop] mc-rcon falló con: $*"; return 1; }
    return 0
}
stamp() { echo "[mc-stop] +${SECONDS}s $*"; }   # segundos desde que empezó el cierre
SECONDS=0

# Minecraft no deja el tellraw en latest.log: lo que se avisa se anota en logs/panel.log (se ve en el panel).
# mc-log copia el formato EXACTO de las líneas de latest.log, así que los avisos salen en la consola igual que un «say».
LOGTOOL=""
for c in "$HERE/mc-log" /usr/local/bin/mc-log; do [ -x "$c" ] && { LOGTOOL="$c"; break; }; done
plog() {
    [ -d "$ROOT/$DIR/logs" ] || return 0
    if [ -n "$LOGTOOL" ] && "$LOGTOOL" "$ROOT/$DIR" "$1" 2>/dev/null; then return 0; fi
    printf '[%s] [Server thread/INFO]: %s\n' "$(date +%H:%M:%S)" "$(printf '%s' "$1" | sed 's/§.//g')" >> "$ROOT/$DIR/logs/panel.log" 2>/dev/null || true   # sin mc-log: formato sencillo
}

# Discord: si el chat de Discord está activado en el panel, cada aviso también sale allí (mc-discord lee los ajustes del panel).
# Va en segundo plano y con límite de tiempo para que Discord nunca retrase el cierre.
DTOOL=""
for c in "$HERE/mc-discord" /usr/local/bin/mc-discord; do [ -x "$c" ] && { DTOOL="$c"; break; }; done
dlog() {
    [ -n "$DTOOL" ] || return 0
    ( timeout 8 "$DTOOL" "$DIR" "$TAG" "$1" >/dev/null 2>&1 & ) 2>/dev/null
}

if [ "$TEST" = 1 ]; then
    echo "== mc-stop.sh --test (no para el servidor) =="
    echo "usuario ......... $(id -un)"
    echo "carpeta ......... $ROOT/$DIR   (unidad: $UNIT)"
    echo "server.properties $([ -r "$PROPS" ] && echo 'legible' || echo "NO SE PUEDE LEER: $PROPS")"
    echo "enable-rcon ..... '$(prop enable-rcon)'   (debe ser true)"
    echo "rcon.port ....... $PORT"
    echo "rcon.password ... $([ -n "$PASS" ] && echo "definida (${#PASS} caracteres)" || echo 'VACÍA')"
    echo "mc-rcon ........ ${RCON:-NO ENCONTRADO (instálalo junto a mc-stop.sh o en /usr/local/bin)}"
    echo "mc-log ......... ${LOGTOOL:-NO ENCONTRADO (los avisos saldrán en la consola con otro formato que un say)}"
    echo "mc-discord ..... ${DTOOL:-NO ENCONTRADO (los avisos no saldrán en el chat de Discord)}"
    echo "python3 ......... $(command -v python3 || echo 'NO ENCONTRADO') $(python3 --version 2>&1)"
    echo "MainPID de $UNIT: $(systemctl show -p MainPID --value "$UNIT" 2>&1)"
    echo "--- probando RCON con la orden 'list' (no escribe nada en el chat):"
    t0="$(date +%s%N)"; out="$("${RCON:-/nonexistent}" -H "$HOST" -P "$PORT" -p "$PASS" "list" 2>&1)"; code=$?
    echo "$out"
    echo "RCON respondió en $(( ($(date +%s%N) - t0) / 1000000 )) ms (normal: menos de 100 ms; si son segundos, ahí se va el tiempo del cierre)"
    [ $code -eq 0 ] && echo "RESULTADO: RCON funciona." || echo "RESULTADO: RCON FALLA (código $code)."
    exit 0
fi

if [ -z "$RCON" ]; then
    echo "[mc-stop] no encuentro mc-rcon (debe estar junto a mc-stop.sh o en /usr/local/bin); systemd parará el servidor sin aviso"
    exit 0
fi

if [ "$(prop enable-rcon)" != "true" ] || [ -z "$PASS" ]; then
    echo "[mc-stop] RCON desactivado o sin contraseña en $PROPS; systemd parará el servidor sin aviso"
    exit 0
fi
stamp "cuenta atrás de $NAME iniciada (RCON $HOST:$PORT)"

# Igual que el panel: "say" por RCON saldría como [Rcon], así que se usa tellraw con nuestra etiqueta.
say() {
    local msg="${1//\\/\\\\}"       # escapar \ y " para el JSON
    msg="${msg//\"/\\\"}"
    rc "tellraw @a {\"text\":\"$TAG $msg\"}" && { plog "$TAG $1"; dlog "$1"; }
}

MSG_30="${MC_MSG_30:-§cReiniciando en 30 segundos...}"
MSG_10="${MC_MSG_10:-§cReiniciando en 10 segundos...}"
MSG_5="${MC_MSG_5:-§cReiniciando en 5 segundos...}"
MSG_CLOSE="${MC_MSG_CLOSE:-§aCerrando servidor...}"

# Sin jugadores conectados no hay a quién avisar: se omite la cuenta atrás y se cierra enseguida.
# Si RCON no contesta o no se entiende la respuesta, se hace la cuenta atrás de siempre. MC_SKIP_EMPTY=0 la mantiene siempre.
empty() {
    [ "${MC_SKIP_EMPTY:-1}" = "1" ] || return 1
    local out n
    out="$(MCRCON_TIMEOUT=4 "$RCON" -H "$HOST" -P "$PORT" -p "$PASS" "list" 2>/dev/null)" || return 1
    n="$(printf '%s' "$out" | sed -n 's/.*There are \([0-9][0-9]*\).*/\1/p' | head -n1)"
    [ "$n" = "0" ]
}

if empty; then
    stamp "no hay jugadores conectados: se omite la cuenta atrás"
    plog "$TAG Sin jugadores conectados: cerrando sin cuenta atrás..."
    dlog "Sin jugadores conectados: cerrando sin cuenta atrás..."
else
    say "$MSG_30"
    sleep $((20 * S))
    say "$MSG_10"
    sleep $((5 * S))
    say "$MSG_5"
    sleep $((5 * S))
    say "$MSG_CLOSE"
    stamp "cuenta atrás terminada: enviando save-all"
fi
RC_TO=60 rc "save-all"   # guardar el mundo puede tardar
stamp "save-all terminado: enviando stop"
rc "stop"
stamp "stop enviado: esperando a que el servidor termine"

# esperar a que el proceso principal termine de verdad (guardado del mundo), hasta 90 s
PID="$(systemctl show -p MainPID --value "$UNIT" 2>/dev/null)"
if [ "${PID:-0}" -gt 0 ] 2>/dev/null; then
    for i in $(seq 1 90); do
        kill -0 "$PID" 2>/dev/null || { stamp "el servidor terminó tras ${i} s de espera: cierre completo en ${SECONDS} s"; exit 0; }
        sleep 1
    done
    stamp "el servidor sigue vivo tras 90 s de espera; systemd lo parará (cierre de ${SECONDS} s)"
fi
exit 0
