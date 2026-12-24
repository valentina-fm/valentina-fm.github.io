# Valentina FM

Radio en directo por internet, las 24 horas. Funciona con Node.js y ffmpeg, sin más dependencias ni servicios de pago.

## Encenderla

- **Windows 10 u 11:** doble clic en `Instalar en Windows.bat` y después en el ícono `Valentina FM` del escritorio. Se abre VLC y lo que suene en él sale al aire. La guía completa está en [LEEME.txt](LEEME.txt).
- **Linux:** instala Node.js 18 o posterior y ffmpeg, y ejecuta `./encender.sh`.

| Dirección | Para qué |
|---|---|
| `http://localhost:8000` | Web y señal (`/senal.mp3`) |
| `http://localhost:8001` | Panel, solo desde el mismo PC |
| `localhost:8002` | Entrada para apps de transmisión (Icecast 2), con contraseña |

Se pueden cambiar con las variables `PUERTO`, `PUERTO_PANEL`, `PUERTO_APP` y `MAX_OYENTES` (500).

## Transmitir desde una app

BUTT, Mixxx y otras apps que hablen Icecast 2 pueden salir al aire por la radio. El panel muestra los datos de conexión. Mientras la app transmite, su audio sustituye a la música; al detenerla, la música vuelve sola.

## Publicar la web en GitHub Pages

GitHub aloja la página, pero la señal sale siempre del PC de la radio.

1. En el repositorio: Settings > Pages > Deploy from a branch, rama principal y carpeta `/docs`.
2. Escribe en `docs/config.js` la dirección **https** pública de la señal.

En Windows, `Conectar a internet.bat` da una dirección https fija y gratuita con Tailscale Funnel.

Sin esa dirección, la página mostrará "Fuera del aire". Expón solo el puerto 8000, nunca el 8001 ni el 8002.

## Carpetas

- `servidor.js`: emisión, web y panel
- `docs/`: página pública
- `web/`: panel
- `audios/`: música de este PC; no se sube a GitHub, salvo las melodías de prueba
