# MC Panel

Panel web ligero para gestionar servidores de Minecraft en un Linux con **systemd**. Un solo servicio de Python (el mapa de backups y BlueMap lanzan procesos auxiliares solo mientras se usan), sin base de datos y sin framework de frontend.

> Sin login: está pensado para usarse en tu LAN o por una VPN (Tailscale, WireGuard). Mira [Seguridad](#seguridad).

> **Hecho con IA:** este proyecto se ha desarrollado con ayuda de inteligencia artificial (Claude, de Anthropic), bajo la dirección y las pruebas de su autor. Revisa el código antes de usarlo en un servidor importante.

## Qué hace

- **Control** de cada servidor (encender, reiniciar, apagar y, como último recurso, **matar**) usando su servicio de systemd, con CPU/RAM del proceso y métricas del equipo. *Matar* envía SIGKILL a todos los procesos del servicio, sin guardar el mundo, y pide confirmación; si tu servicio tiene `Restart=always` u `on-failure`, systemd puede volver a arrancarlo.
- **Actualizaciones desde la web**: la versión instalada (commit) sale arriba a la derecha; al entrar, el panel mira en GitHub si hay commits nuevos y, si los hay, enseña un popup con sus notas (los mensajes de commit) y un botón **Actualizar ahora**, que descarga el último commit en `/var/cache/mcpanel-src` y ejecuta `update.sh` (instalación, scripts, sudoers y reinicio del panel; los servidores de Minecraft no se tocan). Lo hace `/usr/local/bin/mcpanel-update`, que `install.sh`/`update.sh` instalan junto a una regla de sudoers que permite **solo ese script** al usuario del panel; el registro queda en `data/update.log`. Como el panel no tiene login, cualquiera que llegue a él puede pulsar el botón (solo instala lo que haya en tu rama de GitHub): limita quién llega con `allowed_networks` o pon `allow_panel_update` a `false`. La primera vez hay que actualizar a mano con `sudo ./update.sh` desde tu clon, que instala el actualizador y guarda la versión.
- **Tiempo activo como marca de tiempo**: el campo «Tiempo activo» sale por defecto como marca de Discord («hace 3 horas»), que se refresca sola en el cliente sin que el bot edite el mensaje y sale en la hora de quien mira. También se puede mostrar la fecha y hora de encendido o la duración en texto (`3h 20m`). Variables nuevas: `{started}` y `{started_rel}`.
- **Divisores que se adaptan al embed**: un divisor con «ancho automático» repite su dibujo (`━`, `· `…) hasta ocupar el ancho del resto del embed. Discord no revela el ancho real, así que se estima: el texto más ancho (título, descripción, campos; los campos en línea valen siempre un tercio), restando la columna de la miniatura, que ocupa todo el alto del embed. El ancho de cada símbolo lo mide la pestaña en tu navegador con la tipografía de Discord, y se afina con un porcentaje de ajuste. Los dibujos con adornos (`⋆｡°✩ ━━━━ ✩°｡⋆`) estiran solo su tirada central.
- **Calibrar los divisores con Discord**: cada símbolo mide distinto según la tipografía de quien mira (los de dibujo como `━` caen en tipos de reserva del sistema), así que la única medida fiable es la de Discord. El botón de la pestaña manda un mensaje de prueba con líneas de longitud creciente de cada pieza del divisor; eliges la última que no se parte y el panel calcula el ancho real, lo guarda y borra la prueba. La columna de texto se calcula con el CSS de Discord (488 px, menos 80 con el icono del servidor como miniatura), y los espacios de los divisores son espacios no separables para que la línea no se rompa en ellos. Los símbolos que traen todas las fuentes (`-`, `_`, `=`, `—`) se ven igual en todos los dispositivos; los de dibujo pueden variar en el móvil de otra persona. Vienen con las calibraciones de serie de las piezas más usadas (`━`, `─`, `═`, `▬`, `✦ `, `⋆｡°✩ `, ` ✩°｡⋆` y `· `), medidas con Discord, así que un servidor nuevo ya sale ajustado sin calibrar; lo que calibres tú manda sobre ellas.
- **Avatar del webhook = icono del servidor**: en modo webhook el avatar se pone solo con el `server-icon.png` (opción «Icono del servidor (automático)»). Discord solo admite una URL como avatar de un mensaje, así que el panel cambia el avatar del propio webhook y, la primera vez que cambia, recrea el mensaje (el autor de un mensaje no se puede cambiar al editarlo).
- **Consola sin ruido de RCON**: las líneas `Thread RCON Client ... started / shutting down` que deja cada conexión RCON del panel (TPS, jugadores, comandos) se ocultan con la casilla «ocultar RCON» (activada por defecto, se recuerda). Las líneas no se pierden: al desmarcarla vuelven a verse.
- **Iconos 3D en los inventarios**: los bloques salen como en el inventario del juego (vista isométrica, con sombreado de caras), no como la textura plana. Se dibujan en el navegador a partir del **modelo** del item (`models/…`, `items/…`, siguiendo la cadena de `parent` y la transformación `gui` del propio modelo), así que valen escaleras, losas, vallas, yunques… y los bloques de **mods** (el panel busca el modelo y las texturas en los jars de `mods/` y en `assets_jars`; lo de vanilla se descarga y queda en `data/icons/_a`). Hierba y hojas llevan su tinte. Los items planos (herramientas, comida…) y los que usan un renderizador propio (cofres, camas, cabezas…) siguen con su icono 2D, igual que en el juego, y los modelos con geometría propia de un mod (OBJ…) también. Los items de **GeckoLib** (los que tienen `geo/.../<item>.geo.json`) no se pueden dibujar en 3D y se muestran con su nombre, porque su textura es un atlas desplegado y no sirve de icono.
- **say y cuenta atrás también en Discord** (opcional, apagado por defecto; si ya usas un mod que pasa el chat del juego a Discord y retransmite esto, no lo actives o saldría duplicado): el `say` de la consola y los avisos de la cuenta atrás al apagar/reiniciar se difunden con `tellraw`, y los mods que pasan el chat del juego a Discord (p. ej. *Discord & Chat Images*) no los ven. Con «Enviar el say y la cuenta atrás al chat de Discord» (pestaña *Status Discord* → *Chat*, que va la primera y solo enseña sus ajustes cuando está activado) el panel los manda él mismo al canal de chat que elijas (con el mismo bot o webhook del estado, o con un webhook propio) y con el formato que quieras (`{tag}`, `{message}`, `{server}`). Lo de la cuenta atrás lo manda `mc-stop.sh` con `mc-discord` (lo instala `install.sh`), que lee los ajustes del panel en `/opt/mcpanel/data/discord.json` —si tu panel está en otra carpeta, pon `Environment=MCPANEL_DIR=...` o `Environment=MCPANEL_DATA=.../data` en la unidad del servidor de Minecraft— y va en segundo plano para no retrasar el cierre; el usuario del servidor tiene que poder leer ese archivo (con `install.sh --user` es el mismo que el del panel). Si el mod ya reenvía el `say` a ese mismo canal, saldría duplicado: usa otro canal o desactiva uno de los dos. Hay un botón para mandar un mensaje de prueba. En modo webhook el chat tiene su **propio nombre** (por defecto `{server} · chat`, distinto del del estado) y su avatar, por defecto el `server-icon.png` (se pone como avatar del webhook la primera vez que envía; si no pones un webhook propio para el chat se usa el del estado, y entonces el avatar del webhook es el mismo para los dos). Todo lo que se manda al chat se anota en `data/discord-chat.log` con su origen (consola, botón o cuenta atrás), y la pestaña lo muestra en «Últimos envíos al chat»; el botón de prueba pide confirmación, solo acepta peticiones del propio panel y no se puede repetir en menos de 5 s.
- **Backups (mod Simple Backups)**: pestaña *Backups* (`/<servidor>/backups/`) con cuántos backups hay, lo que pesa cada uno y el total, y lo que queda libre en el disco. Busca en `simplebackups/` (y `backups/`, `backup/`; se cambia con `"backup_dirs"` en `config.json`), tanto zips como carpetas con un mundo y tar(.gz). **Previsualizar** lee el backup sin extraerlo: datos de `level.dat` (nombre, versión, modo, dificultad, día, spawn, semilla), jugadores con su inventario, armadura, hotbar y ender chest (con los iconos 3D) y un **mapa del mundo** visto desde arriba (formato 1.18+) que se arrastra y se amplía con la rueda, con la **última posición de cada jugador** y el spawn. El terreno se dibuja con el estilo del mapa de **Xaero's** (colores de hierba, hojas y agua apagados, agua más oscura cuanto más profunda —usa el mapa de alturas `OCEAN_FLOOR`—, pendientes con las curvas de nivel marcadas y un ligero grano), calibrado con capturas del juego. Las regiones de 512×512 se cargan según las miras (o todas a la vez con «Renderizar todo»; «Ver todo» encuadra el mundo explorado), se reparten entre varios núcleos y se guardan en `data/maptiles` (máx. 400 MB), así que la segunda vez es instantáneo. **Revertir** solo con el servidor apagado: extrae a una carpeta temporal, comprueba que hay espacio, mueve el mundo actual a `.panel-trash/mundos/` y pone el del backup; también se puede restaurar **solo los jugadores** (inventarios, estadísticas y logros) sin tocar el mundo. No borra backups ni lanza uno nuevo: de eso se encarga el mod.
- **Mapa con BlueMap (opcional)**: en la previsualización de un backup, el botón «Mapa con BlueMap» extrae una copia de lo necesario del mundo a `data/bluemap`, la renderiza con el **CLI de BlueMap** y abre su visor en un puerto propio (8100 por defecto; ábrelo en tu red o por Tailscale igual que el panel, y mira [Seguridad](#seguridad): no tiene login). Pone en el mapa la última posición de cada jugador y los claims de OpenPAC (marcadores de colores con el nombre de su dueño, unidos en rectángulos, en la capa «Claims (OpenPAC)»). Cuando termina borra la copia extraída y conserva solo los tiles, así que volver a abrirlo es instantáneo. **Modos** (selector junto al botón; cada uno guarda su propio resultado): *Rápido* (por defecto: solo el overworld, 1500 bloques alrededor del spawn y de cada jugador, solo la vista plana y sin la capa 3D «hires», que es lo más lento), *Normal* (4000 bloques, con la capa 3D) y *Completo* (todo el mundo y las 3 dimensiones). Solo se extraen `level.dat` y las regiones que hacen falta (nada de entidades, POI ni datos de jugadores). El render usa `núcleos − 2` hilos y 3 GB de memoria, corre con prioridad baja (el visor no) y el panel enseña el porcentaje que escribe BlueMap. Solo hay un mapa a la vez y se cierra solo a los 120 minutos. **Requisitos**: el `bluemap-cli.jar` —el botón **«Descargar BlueMap CLI»** baja el último de <https://github.com/BlueMap-Minecraft/BlueMap/releases> a `data/bluemap/bluemap-cli.jar`— y el Java que pida esa versión (la 5.x pide Java 25: el panel lo lee del propio jar y avisa si tu `java` es más viejo). BlueMap descarga el cliente de Minecraft para sacar las texturas, así que la primera vez pide aceptar el EULA de Mojang. Las claves de `config.json` están en [Configuración](#configuración-configjson).
- **Slots de Curios API**: en la ficha de un jugador (y en la previsualización de un backup) salen los slots de Curios (anillos, collar, espalda, charm... los que tenga cada jugador), con los huecos vacíos y los cosméticos si tienen algo. Se leen de `curios:inventory` del archivo del jugador, esté en `ForgeCaps` o en `neoforge:attachments` según la versión.
- **Mochilas de Sophisticated Backpacks**: la ficha del jugador lista todas las que lleva (inventario, ender chest, Curios…) y, al hacer clic en una —ahí mismo en el inventario, el ender chest, un slot de Curios o dentro de otra mochila—, se abre una ventana con su contenido y sus mejoras; las anidadas se abren dentro, con «← atrás», «cerrar» y Esc. El mod guarda el contenido en el mundo (`<mundo>/data/sophisticatedbackpacks.dat`), no en el jugador, y el panel lo lee de ahí: se ve lo del último guardado del mundo o, en la previsualización de un backup, lo que había **en ese backup** (la ficha del jugador del backup también lista sus mochilas). Los items sin icono (como la propia mochila) muestran su nombre en lugar de un hueco vacío. Solo lectura.
- **Claims de Open Parties and Claims (OpenPAC) en el mapa de backups**: si el backup trae `data/openpartiesandclaims/`, el mapa dibuja los chunks claimeados con el color y el nombre de cada dueño (el color y el nombre del claim los toma de `player-configs/<uuid>.toml` y, si no hay color propio, del `default-player-config` y, si es 0, el color **automático que calcula OpenPAC** a partir del UUID —el mismo que ves en el juego—; los claims del servidor y los caducados usan su config o el rojo `#aa0000` por defecto). Solo se dibuja el borde exterior de cada zona claimeada, no entre chunks vecinos del mismo dueño, con una leyenda clicable y el dueño al pasar el ratón. Se leen de `player-claims/<uuid>.nbt` (formato tomado del código de OpenPAC). Solo el overworld; los colores de sub-configs (claims con configuración propia) usan el color principal del jugador. Leer el color y el nombre propios del `.toml` necesita Python 3.11 o superior (con una versión anterior los claims salen con el color automático y sin nombre propio).
- **Sin jugadores, sin cuenta atrás**: si `list` dice que no hay nadie conectado, `mc-stop.sh` se salta los 30 s de avisos y va directo a guardar y parar. Si RCON no responde o no se entiende la respuesta, hace la cuenta atrás de siempre. `MC_SKIP_EMPTY=0` la mantiene siempre.
- **Los avisos del cierre salen como un `say`**: `mc-stop.sh` anota la cuenta atrás en `logs/panel.log` con `mc-log`, que copia el formato exacto de las líneas de `latest.log` (hora, hilo y logger), igual que el panel con un `say` de la consola.
- **Si el cierre o el reinicio tardan mucho**: `mc-stop.sh` escribe en el journal cuánto lleva cada fase (`+0s cuenta atrás…`, `+30s enviando save-all`, `el servidor terminó tras N s…`) y avisa con «ATENCIÓN: RCON tardó N s» si RCON responde lento. Míralo con `journalctl -u <unidad> -o short-precise --since "10 min ago" | grep mc-stop` y compruébalo sin parar el servidor con `sudo -u minecraft /usr/local/bin/mc-stop.sh --test <carpeta>` (dice cuántos ms tarda RCON; lo normal es menos de 100). La cuenta atrás en sí dura 30 s (20 + 5 + 5, `MC_SLEEP_SCALE` la cambia); cada orden RCON espera como mucho 5 s (60 s el `save-all`).
- **Borrar los datos de un jugador**: en la pestaña *Jugadores*, al final de su ficha. Quita inventario, ender chest, posición, vida y nivel (y, si quieres, estadísticas y logros); solo si no está conectado. Los archivos no se eliminan: se mueven a `<servidor>/.panel-trash/jugadores/<fecha>_<uuid>/` (para recuperarlos, devuélvelos a `<mundo>/playerdata/` con el servidor apagado).
- **TPS en el panel**: junto a cada servidor encendido en la lista y en su cabecera (verde ≥ 18, amarillo ≥ 15, rojo por debajo), medidos en segundo plano con una sola conexión RCON cada 30 s.
- **Una URL por servidor y pestaña**: `http://IP:8080/survival/consola/`, `/survival/archivos/config/`… se pueden guardar en marcadores. Entrar solo en `/survival/` redirige a su consola.
- **Consola** con logs en vivo y envío de comandos por RCON (con las flechas ↑ ↓ recorres los comandos anteriores, como en una terminal; se guardan en el navegador, por servidor). El `say` se envía como `[server]` en vez de `[Rcon]` y se anota en `logs/panel.log` con el **mismo formato que las líneas de `latest.log`** (hora, hilo y logger copiados del propio log del servidor). **Autocompletado**: `Tab` completa, ↑ ↓ eligen entre las sugerencias y `Esc` las cierra; conoce los comandos de Minecraft, sus subcomandos, los selectores (`@a`, `@p`…), los jugadores conectados (con la línea vacía los sugiere todos), los **teams** (`team join/modify/remove/empty/list` completan sus nombres, que salen del `scoreboard.dat` y de los que crees o borres desde la propia consola) y tu historial. Los comandos de una sola vez no se guardan en el historial: mensajes (`say`, `msg`, `tellraw`, `title`, motivos de `kick`/`ban`…), cualquier cosa con JSON/NBT o texto entre comillas, y crear o configurar `team`, `bossbar` y objetivos del `scoreboard`. El cursor vuelve solo a la barra de comandos (al abrir la consola, al enviar, al hacer clic en el log sin seleccionar texto y al empezar a escribir). Como Minecraft no escribe el `tellraw` en `latest.log`, esos avisos (y los de la cuenta atrás al apagar) se anotan en `logs/panel.log`: salen en la consola en vivo y en la pestaña *Logs*.
- **Discord**: un embed con el estado del servidor (encendido/apagado, jugadores y su lista, TPS, MSPT, RAM, CPU, tiempo activo, versión…) que el bot **edita siempre en el mismo mensaje** en vez de mandar uno nuevo. Funciona con un bot (token + ID del canal) o con un webhook. Todo se personaliza desde la pestaña *Status Discord* (con «Conexión → Activado» apagado solo se ve lo del chat y el propio interruptor): título y descripción con marcadores (`{players}`, `{tps}`…), colores y textos por estado, miniatura (por defecto, el `server-icon.png` del servidor, subido como adjunto), imagen, pie, campos (activar, renombrar, ordenar, en línea), campos propios y divisores (una línea de caracteres con varios estilos). Con el servidor **cerrado** el embed se queda con un texto grande («# SERVIDOR CERRADO», editable) y solo los campos marcados «visible cerrado». Mientras el servidor se cierra (la cuenta atrás de avisos y el apagado) el embed pasa a «🟠 Cerrando...», con su propio color y texto, igual que «🟡 Iniciando...» al arrancar. La lista de conectados se puede mostrar en columnas, una por línea o con comas, con un máximo de nombres. Hay una lista de variables para los textos (`{players}`, `{tps}`, `{updated_rel}`, `{next_update_rel}`…), con la **última conexión** (`{last_join}` quién, `{last_join_rel}`, `{last_join_time}` y `{last_join_text}` cuándo) y el **pico de jugadores de las últimas 24 h** (`{peak24}` y, de cuándo fue, `{peak24_rel}`, `{peak24_time}` y `{peak24_text}`); salen de los logs del servidor (`latest.log` y los `.log.gz`), así que son exactos aunque el panel no estuviera mirando, y también hay dos campos opcionales, «Última conexión» y «Pico 24 h» y vista previa en estado actual, cerrado o iniciando, con vista previa en vivo. Se actualiza cada N segundos y al momento si el servidor cambia de estado o entra/sale alguien. El token se guarda en `data/discord.json` (permisos 600) y no se devuelve a la interfaz. El TPS sale de `forge tps`, `neoforge tps`, `tps` (Paper/Carpet) o `tick query`, lo que exista; los jugadores y la versión salen del ping de la lista de servidores, sin RCON.
- **Logs** (también los `.gz` antiguos) con búsqueda y filtro por nivel, y **crash reports**.
- **Archivos** del servidor: navegar, editar, descargar, subir (con progreso y arrastrar y soltar) y borrar, siempre dentro de la carpeta del servidor.
- **Propiedades** (`server.properties`) con formulario generado a partir del propio archivo, y un editor de **MOTD** que dibuja la lista de servidores con la fuente real de Minecraft y permite centrar el texto.
- **Mods / Config**: detecta los mods (Fabric, Quilt, NeoForge, Forge) y les asocia sus configs, tanto `config/archivo` como `config/<mod>/…` y `<mundo>/serverconfig`. Los `.json`, `.jsonc`, `.json5`, `.toml` y `.properties` se editan como formulario, con los comentarios del archivo como descripción de cada ajuste; al guardar solo se tocan los valores cambiados y el aviso recuerda que hay que reiniciar el servidor (o hacer `/reload`, si el mod lo admite).
- **Jugadores**: inventario, armadura, ender chest, slots de Curios y mochilas (solo lectura) leyendo `playerdata`. El jugador que tienes abierto queda marcado en la lista (barra de color y negrita) y su nombre y UUID encabezan la ficha; en la previsualización de un backup pasa lo mismo con el jugador elegido.
- **Servidor «cerrado»**: cuando un servidor está apagado, el panel responde en su puerto con un MOTD y un mensaje de expulsión propios (`Offline`, icono rojo en la lista de servidores). Se libera solo al encender el servidor real. Si varias carpetas comparten puerto solo se abre un cartel, y se liberan todos al arrancar cualquiera de ellas; las carpetas que no son servidores (zips, backups) se ignoran.

## Requisitos

- Linux con **systemd** (probado en Arch; debería valer en Debian/Ubuntu/Fedora).
- Python 3.9 o superior (probado con 3.12) con `venv`, `curl`, `sudo` y (recomendado) `ss` (paquete `iproute2`).
- Cada servidor es una carpeta dentro de una carpeta común (por defecto `/srv/minecraft/<servidor>`) y se ejecuta como un servicio de systemd (`<servidor>.service`).
- RCON activado en el servidor (el panel lo activa con un botón).
- Opcional, solo para el mapa de BlueMap: Java (la versión que pida el CLI de BlueMap; la 5.x pide Java 25).

No hace falta instalar `mcrcon`: el repositorio incluye su propio cliente RCON (`scripts/mc-rcon`).

## Instalación

```bash
git clone https://github.com/mizancrafti/mcpanel.git
cd mcpanel
sudo ./install.sh --user minecraft --root /srv/minecraft
```

`--user` es el usuario con el que corren tus servidores. Si no indicas `--servers`, detecta las carpetas de `--root` que parecen un servidor. Para ver todas las opciones: `./install.sh --help`.

El instalador:

1. copia el panel a `/opt/mcpanel` y crea su entorno de Python;
2. crea `config.json` (si no existe) y el servicio `mcpanel.service`;
3. permite a ese usuario ejecutar **solo** `start`, `stop`, `restart` y `kill` de tus servicios (`/etc/sudoers.d/mcpanel`, validado con `visudo`);
4. añade a cada servicio un pre-arranque que libera el puerto del cartel de «cerrado».
5. instala en `/usr/local/bin` los scripts `mc-rcon`, `mc-stop.sh`, `mc-prestart.sh`, `mc-log` y `mc-discord`.

No modifica tus servicios en nada más. Para **actualizar**, haz `git pull` y vuelve a ejecutar `install.sh`: no pisa `config.json` ni `data/`.

### Pasos manuales

1. **Cuenta atrás al apagar** (opcional). En la unidad de cada servidor:

   ```ini
   [Service]
   ExecStop=/usr/local/bin/mc-stop.sh survival Survival
   TimeoutStopSec=180
   ```

   Avisa en el chat a los 30, 10 y 5 segundos, ejecuta `save-all` y `stop`, y espera a que el proceso termine. Los avisos salen en el juego como `[server] Reiniciando en 10 segundos...` (la etiqueta se cambia con `Environment=MC_TAG=...`). Los textos se cambian con `Environment=MC_MSG_30=...` (también `MC_MSG_10`, `MC_MSG_5`, `MC_MSG_CLOSE`); el nombre del segundo argumento solo aparece en el journal.
   Comprueba la conexión RCON sin parar nada: `sudo -u minecraft /usr/local/bin/mc-stop.sh --test survival Survival`.
2. **RCON**: en el panel, pestaña *Propiedades* → **Activar RCON** → Guardar y reiniciar el servidor.
3. Si un servicio no se llama `<carpeta>.service`, indícalo en `units` (ver abajo) y añádelo al sudoers.

### Instalación manual (sin `install.sh`)

```bash
python3 -m venv venv && venv/bin/pip install -r requirements.txt
cp config.example.json config.json      # edita "root" y lo que quieras
MCPANEL_CONFIG=config.json venv/bin/python app.py
```

Para encender y apagar desde el panel hace falta además el sudoers; mira lo que genera `install.sh`.

## Configuración (`config.json`)

| Clave | Para qué sirve | Por defecto |
|---|---|---|
| `root` | Carpeta que contiene las carpetas de los servidores | `/srv/minecraft` |
| `unit_template` | Nombre del servicio de systemd a partir de la carpeta | `{name}.service` |
| `units` | Excepciones, p. ej. `{"mundo1": "survival.service"}` | `{}` |
| `host`, `port` | Dónde escucha. Siempre escucha también en `127.0.0.1` | `0.0.0.0`, `8080` |
| `allowed_networks` | Redes que pueden usar el panel (lista vacía o sin la clave = cualquiera) | redes privadas + Tailscale, en el `config.json` que crea el instalador |
| `max_upload_mb` | Tamaño máximo de una subida | `1024` |
| `tps_interval` | Cada cuántos segundos mide los TPS para mostrarlos en el panel (0 = no medir). Necesita RCON y un comando de TPS | `30` |
| `update_check` | Al abrir el panel (y cada 30 min) comprueba en GitHub si hay una versión nueva y la ofrece en un popup con sus notas | `true` |
| `allow_panel_update` | Permite el botón «Actualizar ahora» del popup (lanza `/usr/local/bin/mcpanel-update` con sudo) | `true` |
| `update_repo` / `update_branch` | Repositorio y rama con los que se compara | `mizancrafti/mcpanel` / `main` |
| `say_tag` | Prefijo de los `say` de la consola, enviados con `tellraw` y anotados en `logs/panel.log` (vacío = `say` normal) | `[server]` |
| `assets_jars` | Jars extra con texturas y fuentes, p. ej. el jar del cliente de Minecraft | `[]` |
| `assets_version` | Versión(es) de Minecraft (texto o lista) de las que bajar texturas y modelos si el log del servidor no dice la suya; se prueban antes de `26.1`, `1.21.11` y `1.21.4` | vacío |
| `backup_dirs` | Carpetas (dentro de la del servidor) donde buscar backups | `["simplebackups", "backups", "backup"]` |
| `bluemap_cli` | Ruta del `bluemap-cli.jar` | `data/bluemap/bluemap-cli.jar` |
| `bluemap_java` | Ejecutable de Java con el que se lanza BlueMap | `java` |
| `bluemap_xmx` | Memoria máxima del render de BlueMap | `3G` |
| `bluemap_threads` | Hilos de render de BlueMap | núcleos − 2 (mínimo 2) |
| `bluemap_port` | Primer puerto del visor de BlueMap (usa el primero libre desde ahí) | `8100` |
| `bluemap_bind` | IP en la que escucha el visor de BlueMap | `0.0.0.0` |
| `bluemap_max_minutes` | A los cuántos minutos se cierra solo el mapa de BlueMap | `120` |
| `fake_defaults` | Textos por defecto del cartel (`motd`, `kick`, `status`) | genéricos |

Variable de entorno `MCPANEL_CONFIG`: ruta alternativa al archivo de configuración.

## Seguridad

- **No hay autenticación.** Quien llegue al puerto puede ejecutar comandos en tus servidores y editar o borrar sus archivos. Por eso `allowed_networks` limita por defecto a redes privadas y Tailscale: no lo abras a internet.
- Las operaciones de archivos quedan limitadas a la carpeta de cada servidor.
- El panel solo puede controlar con systemd los servicios que `install.sh` pone en el sudoers. *Matar* usa señales directas: funciona sin sudo si el panel corre con el mismo usuario que el servidor (y solo sobre los procesos de ese servicio).
- La contraseña de RCON se lee del `server.properties`; no la guardes en la unidad de systemd. RCON escucha en todas las interfaces por defecto: bloquea su puerto en el cortafuegos si no lo necesitas fuera.
- El visor de BlueMap abre **otro puerto** (8100 por defecto), también sin autenticación: con `bluemap_bind` puedes limitarlo a una IP (p. ej. `127.0.0.1` o la de Tailscale). Se cierra solo a los 120 minutos.
- «Descargar BlueMap CLI» baja un `.jar` de GitHub que luego ejecuta Java con el usuario del panel, y cualquiera que llegue al panel puede pulsarlo (igual que «Actualizar ahora»).
- `data/discord.json` guarda el token del bot y las URL de los webhooks (permisos 600): quien los tenga puede escribir en tu Discord. `data/discord-chat.log` guarda lo enviado al chat.
- Si lo necesitas en internet, ponlo detrás de un proxy inverso con autenticación (o de una VPN).

## Problemas frecuentes

| Síntoma | Qué mirar |
|---|---|
| El servidor no arranca por «puerto en uso» | `journalctl -u <servicio>`: el pre-arranque dice quién lo ocupa. La pestaña *Servidor cerrado* tiene un diagnóstico |
| Los botones no hacen nada | `sudo -l -U <usuario>` y `journalctl -u mcpanel -f` |
| La consola dice «RCON desactivado» | Pestaña *Propiedades* → *Activar RCON*, guardar y reiniciar |
| No avisa al apagar | `sudo -u <usuario> mc-stop.sh --test <carpeta> <Nombre>` |
| No sale en `latest.log` lo que se avisa con `[server]` | Es normal: Minecraft no registra el `tellraw`. Mira `logs/panel.log` (pestaña *Logs* o consola en vivo) |
| *Matar* y el servidor vuelve a arrancar | Tu unidad tiene `Restart=always`/`on-failure`: es systemd quien lo relanza |
| Tras actualizar algo va mal | `sudo ./update.sh --rollback` vuelve a la versión anterior |
| El cartel no sale y el diagnóstico dice «no encuentra la unidad» | El servicio no se llama `<carpeta>.service`: indícalo en `units` |
| Una carpeta aparece como servidor sin serlo | Solo cuentan las que tienen `server.properties`, `eula.txt`, `run.sh`, `libraries` o `world` |
| BlueMap falla al renderizar | El panel enseña las últimas líneas de su log (el completo está en `data/bluemap/<mapa>/logs/`). Comprueba que `java -version` sea al menos el Java que pide el jar (la 5.x pide 25) |
| No aparece un backup en la pestaña *Backups* | Se buscan en `simplebackups/`, `backups/` y `backup/` dentro de la carpeta del servidor; otras rutas, en `backup_dirs` |
| El mapa de un backup sale vacío | Solo se leen mundos 1.18 o más nuevos y el overworld: comprueba que el backup trae `region/` |
| Salió en Discord un mensaje de prueba que no esperabas | Pestaña *Status Discord* → «Últimos envíos al chat»: dice de dónde salió (consola, botón o cuenta atrás) |

## Estructura

```
app.py              backend (Flask + waitress)
static/             interfaz: index.html, style.css y JavaScript sin dependencias ni paso de compilación, partido por pestaña
                    (core.js = estado y rutas, mctext.js, formats.js, console.js, files.js, players.js, backups.js, discord.js, icon3d.js;
                    main.js arranca y tiene que cargarse el último: el orden está en los `<script>` de index.html)
scripts/            mc-rcon (cliente RCON), mc-stop.sh (cuenta atrás), mc-prestart.sh (libera el puerto),
                    mc-log (anota los avisos en logs/panel.log), mc-discord (manda la cuenta atrás al chat de Discord)
deploy/             plantilla del servicio de systemd
install.sh          instalador
update.sh           actualizador (con --rollback para volver atrás)
config.example.json configuración de ejemplo
```

Se crean al instalar (no están en el repositorio): `config.json` (tu configuración) y `data/` (textos del cartel, ajustes de Discord y su registro del chat, y cachés de texturas, de mapas de backups y de BlueMap).

## Créditos

Los iconos de la interfaz son SVG propios basados en [Feather](https://feathericons.com) (licencia MIT).

## Aviso legal

Proyecto no oficial, no afiliado a Mojang ni a Microsoft. «Minecraft» es marca de Mojang AB. Las texturas de los items y las fuentes que se usan en las vistas previas **no se incluyen** en este repositorio: se descargan en tu equipo la primera vez que se necesitan (del repositorio público `InventivetalentDev/minecraft-assets`, o de un jar de tu propio juego si lo indicas en `assets_jars`) y se guardan en `data/`. Lo mismo con BlueMap: el botón «Descargar BlueMap CLI» baja el jar de su repositorio de GitHub y BlueMap descarga por su cuenta el cliente de Minecraft de Mojang (previa aceptación de su EULA en el panel); nada de eso va en este repositorio.

## Cómo se ha hecho

El código se ha escrito de forma iterativa conversando con un asistente de IA (Claude, de Anthropic): el autor define qué quiere, prueba los resultados en su propio servidor y pide los cambios. No es un producto profesional ni ha pasado una auditoría de seguridad.

## Licencia

MIT. Mira [LICENSE](LICENSE).
