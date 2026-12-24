'use strict';
// Emisora 24/7 sin dependencias: Node + ffmpeg.
//   Puerto 8000: web pública y señal (/senal.mp3)
//   Puerto 8001: panel de control, accesible solo desde este equipo
//   Puerto 8002: entrada para apps de transmisión (Icecast 2), con contraseña
const http = require('http');
const net = require('net');
const os = require('os');
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const { spawn, spawnSync, execFile } = require('child_process');

const PUERTO = Number(process.env.PUERTO) || 8000;
const PUERTO_PANEL = Number(process.env.PUERTO_PANEL) || PUERTO + 1;
const PUERTO_APP = Number(process.env.PUERTO_APP) || PUERTO + 2;
const DATOS = process.env.RADIO_DATOS || __dirname;
const AUDIOS = path.join(DATOS, 'audios');
const PAPELERA = path.join(AUDIOS, '.papelera');
const AJUSTES = path.join(DATOS, 'radio.json');
const PANEL = path.join(__dirname, 'web');
const PAGINA = path.join(__dirname, 'docs'); // la misma carpeta que publica GitHub Pages

const CARPETAS = ['musica', 'cunas'];
const EXTENSIONES = ['.mp3', '.m4a', '.aac', '.ogg', '.opus', '.flac', '.wav'];
const MAX_OYENTES = Number(process.env.MAX_OYENTES) || 500;
const MAX_SUBIDA = 1024 * 1024 * 1024;

const WINDOWS = process.platform === 'win32';

// El diario va a un archivo: en Windows, seleccionar texto en la ventana congela a quien escribe en ella.
const DIARIO = path.join(DATOS, 'radio.log');
let bytesDiario = 0;
function log(...a) {
  const linea = `${new Date().toLocaleString('es')} ${a.join(' ')}\n`;
  try {
    if (!bytesDiario && fs.existsSync(DIARIO)) bytesDiario = fs.statSync(DIARIO).size;
    if (bytesDiario > 1e6) { fs.copyFileSync(DIARIO, DIARIO + '.anterior'); fs.truncateSync(DIARIO); bytesDiario = 0; }
    fs.appendFileSync(DIARIO, linea); bytesDiario += Buffer.byteLength(linea);
  } catch {} // sin diario la radio sigue igual
}

// En Windows cada proceso abriría su propia ventana; en Linux, grupo aparte para que Ctrl+C no lo mate antes de tiempo.
const PROCESO = { windowsHide: true, detached: !WINDOWS };

// Busca un programa en el sistema, en la carpeta radio/ffmpeg y donde lo deja el instalador de Windows.
function buscarPrograma(nombre) {
  const exe = WINDOWS ? nombre + '.exe' : nombre;
  const funciona = (r) => spawnSync(r, ['-version'], { stdio: 'ignore', windowsHide: true }).status === 0;
  if (funciona(nombre)) return nombre;
  const buscarEn = (dir, nivel) => {
    let hijos;
    try { hijos = fs.readdirSync(dir, { withFileTypes: true }); } catch { return null; }
    const directo = hijos.find((h) => !h.isDirectory() && h.name.toLowerCase() === exe);
    if (directo && funciona(path.join(dir, directo.name))) return path.join(dir, directo.name);
    if (nivel) for (const h of hijos) if (h.isDirectory()) { const r = buscarEn(path.join(dir, h.name), nivel - 1); if (r) return r; }
    return null;
  };
  const lugares = [path.join(__dirname, 'ffmpeg')];
  if (WINDOWS && process.env.LOCALAPPDATA) {
    const winget = path.join(process.env.LOCALAPPDATA, 'Microsoft', 'WinGet');
    lugares.push(path.join(winget, 'Links'));
    try { for (const d of fs.readdirSync(path.join(winget, 'Packages'))) if (d.startsWith('Gyan.FFmpeg')) lugares.push(path.join(winget, 'Packages', d)); } catch {}
  }
  for (const l of lugares) { const r = buscarEn(l, 3); if (r) return r; }
  return null;
}
let FFMPEG = 'ffmpeg';
let FFPROBE = 'ffprobe';

// Windows bloquea unos instantes los archivos que otro programa acaba de usar (antivirus, ffmpeg).
async function mover(de, a) {
  for (let i = 0; ; i++) {
    try { return fs.renameSync(de, a); } catch (e) {
      if (!['EBUSY', 'EPERM', 'EACCES'].includes(e.code)) throw e;
      if (i >= 20) throw new Error('El archivo está en uso. Espera un momento y prueba otra vez.');
      await new Promise((ok) => setTimeout(ok, 150));
    }
  }
}

// ---------- Ajustes ----------
const PREDETERMINADOS = {
  nombre: 'Valentina FM',
  lema: 'Música y compañía a toda hora',
  cunaCada: 3,
  avisos: 30,
};

// Contraseña al azar, sin letras que se confundan, para escribirla fácil también en un celular.
const CLAVE = /^[a-z0-9]{4}(-[a-z0-9]{4}){2}$/;
function crearClave() {
  const letras = 'abcdefghjkmnpqrstuvwxyz23456789';
  return Array.from({ length: 3 }, () => Array.from({ length: 4 }, () => letras[crypto.randomInt(letras.length)]).join('')).join('-');
}

function validarAjustes(a) {
  const texto = (v, max) => String(v ?? '').replace(/\s+/g, ' ').trim().slice(0, max);
  const nombre = texto(a?.nombre, 60);
  if (!nombre) throw new Error('Escribe el nombre de la radio.');
  const cunaCada = Number(a.cunaCada);
  if (!Number.isInteger(cunaCada) || cunaCada < 0 || cunaCada > 50) throw new Error('Las cuñas deben sonar cada 0 a 50 canciones.');
  const avisos = Number(a.avisos ?? PREDETERMINADOS.avisos);
  if (![0, 30, 60].includes(avisos)) throw new Error('Los avisos de hora y clima van cada media hora, cada hora o apagados.');
  return { nombre, lema: texto(a.lema, 120), cunaCada, avisos };
}

function guardarAjustes(a) {
  const texto = JSON.stringify(a, null, 2);
  try {
    fs.writeFileSync(AJUSTES + '.tmp', texto);
    fs.renameSync(AJUSTES + '.tmp', AJUSTES);
  } catch { fs.writeFileSync(AJUSTES, texto); }
}

function cargarAjustes() {
  const nuevos = () => { const a = { ...PREDETERMINADOS, clave: crearClave() }; guardarAjustes(a); return a; };
  if (!fs.existsSync(AJUSTES)) return nuevos();
  try {
    const leido = JSON.parse(fs.readFileSync(AJUSTES, 'utf8'));
    const a = validarAjustes(leido);
    if (CLAVE.test(leido.clave)) return { ...a, clave: leido.clave };
    a.clave = crearClave(); guardarAjustes(a);
    return a;
  } catch (e) {
    const copia = `${AJUSTES}.danado-${Date.now()}`;
    fs.copyFileSync(AJUSTES, copia);
    log(`radio.json no se puede leer (${e.message}). Uso los valores de fábrica; copia en ${copia}`);
    return nuevos();
  }
}

// ---------- Selección: música seguida, a cualquier hora ----------
function listar(carpeta) {
  try {
    return fs.readdirSync(path.join(AUDIOS, carpeta), { withFileTypes: true })
      .filter((f) => f.isFile() && !f.name.startsWith('.') && EXTENSIONES.includes(path.extname(f.name).toLowerCase()))
      .map((f) => ({ carpeta, nombre: f.name, ruta: path.join(AUDIOS, carpeta, f.name) }));
  } catch { return []; }
}

const ultimaVez = new Map(); // ruta -> orden en que sonó
const fallidos = new Map(); // ruta -> momento del fallo
let turno = 0;
let cancionesDesdeCuna = 0;

function elegirDe(lista) {
  const aptos = lista.filter((p) => !(Date.now() - (fallidos.get(p.ruta) ?? -Infinity) < 10 * 60e3));
  if (!aptos.length) return null;
  // Al azar entre la mitad que lleva más tiempo sin sonar: variedad sin repeticiones seguidas.
  aptos.sort((a, b) => (ultimaVez.get(a.ruta) ?? -1) - (ultimaVez.get(b.ruta) ?? -1));
  const sinSonar = aptos.filter((p) => !ultimaVez.has(p.ruta)).length;
  const n = sinSonar || Math.ceil(aptos.length / 2);
  return aptos[Math.floor(Math.random() * n)];
}

function elegirSiguiente() {
  if (ajustes.cunaCada && cancionesDesdeCuna >= ajustes.cunaCada) {
    cancionesDesdeCuna = 0;
    const cuna = elegirDe(listar('cunas'));
    if (cuna) return cuna;
  }
  const pista = elegirDe(listar('musica')) || (CON_APP ? null : elegirDe(listar('demo')));
  if (pista) cancionesDesdeCuna++;
  return pista;
}

function sondear(ruta) {
  return new Promise((ok) => {
    execFile(FFPROBE, ['-v', 'error', '-select_streams', 'a:0', '-show_entries',
      'stream=codec_type:stream_tags=title,artist:format=duration:format_tags=title,artist', '-of', 'json', 'file:' + ruta],
    { timeout: 15000, windowsHide: true }, (err, salida) => {
      if (err) return ok(null);
      try {
        const j = JSON.parse(salida);
        if (!j.streams?.length) return ok(null);
        const t = {};
        for (const [k, v] of Object.entries({ ...j.streams[0].tags, ...j.format?.tags })) t[k.toLowerCase()] = v;
        ok({ titulo: t.title || '', artista: t.artist || '', duracion: Number(j.format?.duration) || 0 });
      } catch { ok(null); }
    });
  });
}
const tituloDeArchivo = (n) => path.basename(n, path.extname(n)).replace(/_+/g, ' ').trim();

// ---------- Motor de emisión ----------
// Cada pista se decodifica a PCM; un reloj la entrega en tiempo real a un único
// codificador MP3 que nunca se detiene. Si falta audio, emite silencio: la señal no se corta.
const BYTES_SEG = 44100 * 4;
const MP3_SEG = 16000; // 128 kbit/s
const oyentes = new Set();
let ajustes;
let sonando = null;
let deco = null;
let preparada = null;
let codificador = null;
let rafaga = [];
let rafagaBytes = 0;
let apagando = false;
let reintentarEn = 0;
let ultimoMp3 = Date.now();

function difundir(trozo) {
  ultimoMp3 = Date.now();
  rafaga.push(trozo); rafagaBytes += trozo.length;
  // Cada oyente empieza con 16 s de reserva: aguanta tirones de internet y túneles que entregan el audio en bloques.
  while (rafagaBytes - rafaga[0].length > MP3_SEG * 16) rafagaBytes -= rafaga.shift().length;
  for (const res of oyentes) {
    if (res.writableLength > MP3_SEG * 60) { res.destroy(); continue; } // conexión muerta o demasiado lenta
    res.write(trozo);
  }
}

function arrancarCodificador() {
  const p = spawn(FFMPEG, ['-v', 'error', '-f', 's16le', '-ar', '44100', '-ac', '2', '-i', 'pipe:0',
    '-c:a', 'libmp3lame', '-b:a', '128k', '-write_xing', '0', '-id3v2_version', '0', '-flush_packets', '1', '-f', 'mp3', 'pipe:1'],
  { stdio: ['pipe', 'pipe', 'pipe'], ...PROCESO });
  codificador = p;
  ultimoMp3 = Date.now();
  p.stdout.on('data', difundir);
  p.stderr.on('data', (t) => log('Codificador:', String(t).trim()));
  p.stdin.on('error', () => {});
  p.on('error', (e) => log('Codificador:', e.message));
  p.on('close', () => {
    if (apagando) return;
    log('El codificador se detuvo; lo reinicio.');
    setTimeout(arrancarCodificador, 500);
  });
}

function abrirPista(pista) {
  const p = spawn(FFMPEG, ['-nostdin', '-v', 'error', '-protocol_whitelist', 'file', '-i', 'file:' + pista.ruta, '-map', '0:a:0',
    '-af', 'loudnorm=I=-16:TP=-1.5:LRA=11', '-ar', '44100', '-ac', '2', '-f', 's16le', 'pipe:1'],
  { stdio: ['ignore', 'pipe', 'ignore'], ...PROCESO });
  const d = { p, pista, cola: [], bytes: 0, total: 0, fin: false, ultimoDato: Date.now() };
  p.stdout.on('data', (b) => {
    d.cola.push(b); d.bytes += b.length; d.total += b.length; d.ultimoDato = Date.now();
    if (d.bytes > BYTES_SEG * 10) p.stdout.pause();
  });
  p.on('error', () => { d.fin = true; });
  p.on('close', () => { d.fin = true; });
  return d;
}

function cerrarPista() {
  if (!deco) return;
  if (!deco.total) { fallidos.set(deco.pista.ruta, Date.now()); log('No se pudo reproducir:', deco.pista.nombre); }
  deco.p.stdout.destroy();
  deco.p.kill('SIGKILL');
  deco = null;
  sonando = null;
}

// Abre la siguiente pista con unos 10 s de adelanto, para que el cambio no deje huecos en equipos lentos.
function preparar() {
  const pista = elegirSiguiente();
  if (!pista) { reintentarEn = Date.now() + 3000; return; }
  ultimaVez.set(pista.ruta, ++turno);
  preparada = abrirPista(pista);
  preparada.info = sondear(pista.ruta);
}

function descartarPreparada() {
  preparada?.p.stdout.destroy();
  preparada?.p.kill('SIGKILL');
  preparada = null;
}

function ponerPreparada() {
  deco = preparada; preparada = null;
  const { pista, info } = deco;
  const actual = { carpeta: pista.carpeta, titulo: tituloDeArchivo(pista.nombre), artista: '' };
  sonando = actual;
  info.then((i) => { if (i) { actual.titulo = i.titulo || actual.titulo; actual.artista = i.artista; } });
  log(`Suena [${pista.carpeta}] ${pista.nombre}`);
}

function extraer(d, n) {
  const partes = [];
  let falta = n;
  while (falta && d.cola.length) {
    const b = d.cola[0];
    if (b.length <= falta) { partes.push(b); falta -= b.length; d.cola.shift(); }
    else { partes.push(b.subarray(0, falta)); d.cola[0] = b.subarray(falta); falta = 0; }
  }
  d.bytes -= n - falta;
  if (d.bytes < BYTES_SEG * 5 && d.p.stdout.isPaused()) { d.ultimoDato = Date.now(); d.p.stdout.resume(); }
  return Buffer.concat(partes);
}

// ---------- Transmisión desde una app (BUTT, Mixxx y otras que hablen Icecast 2) ----------
// Mientras la app transmite, su audio ocupa el lugar de la música; al parar, la música vuelve sola.
let directo = null; // la app conectada
let avisoApp = '';
let intentos = 0;

function textoDeUrl(v) { // los títulos llegan en UTF-8 o, en apps antiguas, en Latin-1
  const b = Buffer.from(v.replace(/\+/g, ' ').replace(/%([0-9a-f]{2})|([^\x00-\xff])/gi, (_, h) => (h ? String.fromCharCode(parseInt(h, 16)) : '?')), 'latin1');
  const t = b.toString('utf8');
  return limpio(t.includes('\ufffd') ? b.toString('latin1') : t);
}
const limpio = (t) => t.replace(/[\u0000-\u001f\u007f]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 200);

function claveCorrecta(cabecera) {
  const m = /^basic\s+(\S+)$/i.exec(cabecera || '');
  if (!m) return false;
  const dada = Buffer.from(m[1], 'base64').toString('utf8').split(':').slice(1).join(':').trim();
  const h = (t) => crypto.createHash('sha256').update(t).digest();
  return crypto.timingSafeEqual(h(dada), h(ajustes.clave));
}

// Algunas apps envían el audio en trozos con su tamaño delante (Transfer-Encoding: chunked).
function quitarTrozos() {
  let resto = Buffer.alloc(0), falta = 0;
  return (b) => {
    const salida = [];
    resto = Buffer.concat([resto, b]);
    while (resto.length) {
      if (falta) { const t = resto.subarray(0, falta); salida.push(t); falta -= t.length; resto = resto.subarray(t.length); continue; }
      const i = resto.indexOf('\n');
      if (i < 0) { if (resto.length > 100) throw new Error('trozos'); break; }
      const linea = resto.toString('latin1', 0, i).trim();
      resto = resto.subarray(i + 1);
      if (!linea) continue; // fin del trozo anterior
      if (!/^[0-9a-f]{1,7}(;|$)/i.test(linea)) throw new Error('trozos');
      falta = parseInt(linea, 16);
    }
    return Buffer.concat(salida);
  };
}

function abrirDirecto(sock, cab, primero) {
  const p = spawn(FFMPEG, ['-v', 'error', '-protocol_whitelist', 'pipe', '-format_whitelist', 'mp3,aac,ogg,flac',
    '-probesize', '64k', '-analyzeduration', '1000000', '-i', 'pipe:0', '-map', '0:a:0',
    '-af', 'loudnorm=I=-16:TP=-1.5:LRA=11', '-ar', '44100', '-ac', '2', '-f', 's16le', 'pipe:1'],
  { stdio: ['pipe', 'pipe', 'ignore'], ...PROCESO });
  const nombre = limpio(cab['ice-name'] || cab['icy-name'] || '');
  const d = { p, sock, cola: [], bytes: 0, total: 0, fin: false, alAire: false, vacioDesde: 0, local: /^(::1|(::ffff:)?127\.)/.test(sock.remoteAddress || ''), ultimoDato: Date.now(), ultimaRed: Date.now(),
    info: { carpeta: 'directo', titulo: /^(no name|unnamed.*|vlc media player.*|)$/i.test(nombre) ? 'En vivo' : nombre, artista: '' } };
  directo = d; avisoApp = '';
  log('Una app se conectó para transmitir desde', sock.remoteAddress);
  const abrir = /chunked/i.test(cab['transfer-encoding'] || '') ? quitarTrozos() : (b) => b;
  const recibir = (b) => {
    d.ultimaRed = Date.now();
    try { b = abrir(b); } catch { return sock.destroy(); }
    if (b.length && p.stdin.writable && !p.stdin.write(b)) sock.pause();
  };
  p.stdin.on('drain', () => { d.ultimaRed = Date.now(); sock.resume(); });
  p.stdin.on('error', () => {});
  p.stdout.on('data', (b) => {
    d.cola.push(b); d.bytes += b.length; d.total += b.length; d.ultimoDato = Date.now();
    if (d.bytes > BYTES_SEG * 10) p.stdout.pause();
  });
  p.on('error', () => { d.fin = true; sock.destroy(); });
  p.on('close', () => {
    d.fin = true; sock.destroy();
    if (!d.total && Date.now() - d.ultimoDato > 500) avisoApp = 'La app se conectó, pero su audio no se pudo leer. Elige MP3 en la app.';
  });
  sock.on('close', () => { p.stdin.end(); setTimeout(() => p.kill('SIGKILL'), 15000).unref(); });
  sock.on('data', recibir);
  if (primero.length) recibir(primero);
}

function cerrarDirecto() {
  if (!directo) return;
  const d = directo; directo = null;
  d.sock.destroy(); d.p.stdout.destroy(); d.p.kill('SIGKILL');
  if (d.alAire || sonando === d.info) { sonando = null; log('Terminó la transmisión de la app; vuelve la música.'); }
}

// Devuelve el audio de la app para este instante, o null si le toca a la música.
function audioDeApp(n) {
  const d = directo;
  if (!d) return null;
  if (!d.local && !d.fin && !d.p.stdout.isPaused() && !d.sock.isPaused() && Date.now() - d.ultimaRed > 15000) d.sock.destroy(); // la app se fue sin avisar
  if (!d.alAire) {
    if (d.fin && (d.salio || !d.bytes)) { cerrarDirecto(); return null; } // un resto suelto no interrumpe la canción
    if (d.bytes < BYTES_SEG * 2 && !d.fin) return null; // junta 2 s antes de salir, para aguantar tirones de la red
    d.alAire = d.salio = true; d.vacioDesde = 0;
    cerrarPista(); sonando = d.info;
    log('Al aire: la app');
  }
  const audio = d.bytes ? extraer(d, Math.min(n, d.bytes)) : Buffer.alloc(0);
  if (audio.length === n) { d.vacioDesde = 0; return audio; }
  if (d.fin) { cerrarDirecto(); return audio.length ? Buffer.concat([audio], n) : null; }
  d.vacioDesde ||= Date.now();
  if (Date.now() - d.vacioDesde > 3000) { d.alAire = false; sonando = null; log('La app dejó de enviar audio; sigo con la música.'); return null; }
  return Buffer.concat([audio], n);
}

// ---------- Hora y clima dichos por la radio ----------
// La voz está grabada por frases en la carpeta "voz". Se dice encima de la música, que baja mientras tanto.
const VOZ = path.join(__dirname, 'voz');
const LUGAR = { nombre: 'Catavi, Potosí', lat: -18.41421, lon: -66.56571 };
const CLIMA_URL = process.env.CLIMA_URL || `https://api.open-meteo.com/v1/forecast?latitude=${LUGAR.lat}&longitude=${LUGAR.lon}&current=temperature_2m,weather_code,wind_speed_10m`;
const CIELO = {
  0: ['despejado', 'Despejado'], 1: ['nubes', 'Algunas nubes'], 2: ['nubes', 'Algunas nubes'], 3: ['nublado', 'Nublado'],
  45: ['niebla', 'Niebla'], 48: ['niebla', 'Niebla'],
  51: ['llovizna', 'Llovizna'], 53: ['llovizna', 'Llovizna'], 55: ['llovizna', 'Llovizna'], 56: ['llovizna', 'Llovizna'], 57: ['llovizna', 'Llovizna'],
  61: ['lluvia-ligera', 'Lluvia ligera'], 63: ['lluvia', 'Lluvia'], 65: ['lluvia-fuerte', 'Lluvia fuerte'], 66: ['lluvia', 'Lluvia'], 67: ['lluvia-fuerte', 'Lluvia fuerte'],
  71: ['nieve', 'Nieve'], 73: ['nieve', 'Nieve'], 75: ['nieve-fuerte', 'Nevada fuerte'], 77: ['nieve', 'Nieve'],
  80: ['chubascos', 'Chubascos'], 81: ['chubascos', 'Chubascos'], 82: ['lluvia-fuerte', 'Lluvia fuerte'], 85: ['nieve', 'Nieve'], 86: ['nieve-fuerte', 'Nevada fuerte'],
  95: ['tormenta', 'Tormenta eléctrica'], 96: ['granizo', 'Tormenta con granizo'], 99: ['granizo', 'Tormenta con granizo'],
};
let clima = null;
let climaFallos = 0;
let voz = null; // { audio, pos, nivel }
let ultimoAviso = 0;

async function leerClima() {
  let espera = 15 * 60000;
  try {
    const r = await fetch(CLIMA_URL, { signal: AbortSignal.timeout(15000) });
    const c = (await r.json()).current;
    if (!Number.isFinite(c?.temperature_2m) || !CIELO[c.weather_code]) throw new Error('respuesta sin datos');
    clima = { temp: Math.round(c.temperature_2m) + 0, cielo: CIELO[c.weather_code], viento: c.wind_speed_10m >= 40, leido: Date.now() }; climaFallos = 0;
  } catch (e) {
    if (climaFallos++ === 0) log('No se pudo leer el clima:', e.message);
    espera = climaActual() ? 2 * 60000 : 20000;
  }
  setTimeout(leerClima, espera).unref();
}
const climaActual = () => (clima && Date.now() - clima.leido < 90 * 60000 ? clima : null); // uno más viejo no se dice

// Bolivia está siempre en UTC-4: no depende de la zona horaria que tenga puesta el equipo.
const horaBolivia = (t) => { const d = new Date(t - 4 * 3600000); return [d.getUTCHours(), d.getUTCMinutes()]; };

function decirHoraYClima(ahora = Date.now()) {
  if (voz) return;
  const [h, m] = horaBolivia(ahora);
  const media = m >= 30;
  const frases = ajustes.nombre.toLowerCase() === 'valentina fm' ? [media ? 'c-nombre' : 'c-lema'] : [];
  frases.push(`h${String(h).padStart(2, '0')}${media ? '30' : '00'}`);
  const c = climaActual();
  if (c) frases.push(`t${c.temp}`, `c-${c.cielo[0]}`, ...(c.viento ? ['c-viento'] : []));
  const rutas = frases.map((f) => path.join(VOZ, f + '.mp3')).filter((f) => fs.existsSync(f)); // una temperatura fuera de lo grabado se omite
  if (!rutas.length) return log('Faltan las grabaciones de la carpeta "voz".');
  const v = voz = { audio: null, pos: 0, nivel: 1 };
  const cadena = rutas.map((_, i) => `[${i}:a]apad=pad_dur=0.35[a${i}]`).join(';') + ';' + rutas.map((_, i) => `[a${i}]`).join('') + `concat=n=${rutas.length}:v=0:a=1,loudnorm=I=-14:TP=-1.5:LRA=7[s]`;
  const p = spawn(FFMPEG, ['-nostdin', '-v', 'error', ...rutas.flatMap((f) => ['-i', 'file:' + f]), '-filter_complex', cadena, '-map', '[s]', '-ar', '44100', '-ac', '2', '-f', 's16le', 'pipe:1'],
    { stdio: ['ignore', 'pipe', 'ignore'], ...PROCESO });
  const partes = [];
  p.stdout.on('data', (b) => partes.push(b));
  p.on('error', () => { if (voz === v) voz = null; });
  p.on('close', (codigo) => {
    const audio = Buffer.concat(partes);
    if (codigo || audio.length < BYTES_SEG) { voz = null; return log('No se pudo preparar el aviso de hora y clima.'); }
    v.audio = audio;
    log('Aviso:', frases.join(', '));
  });
  setTimeout(() => { if (!v.audio) p.kill('SIGKILL'); }, 20000).unref();
}

// Mezcla la voz con lo que esté sonando: la música baja en medio segundo, y vuelve igual al terminar.
function mezclarVoz(musica) {
  if (!voz?.audio) return musica;
  const { audio } = voz;
  const salida = Buffer.allocUnsafe(musica.length);
  for (let i = 0; i < musica.length; i += 4) {
    const queda = voz.pos < audio.length;
    voz.nivel = queda ? Math.max(0.16, voz.nivel - 1 / 22050) : Math.min(1, voz.nivel + 1 / 44100);
    const habla = queda && voz.nivel <= 0.4;
    for (let c = 0; c < 4; c += 2) {
      const s = musica.readInt16LE(i + c) * voz.nivel + (habla ? audio.readInt16LE(voz.pos + c) : 0);
      salida.writeInt16LE(Math.max(-32768, Math.min(32767, Math.round(s))), i + c);
    }
    if (habla) voz.pos += 4;
  }
  if (voz.pos >= audio.length && voz.nivel >= 1) voz = null;
  return salida;
}

function revisarAviso() {
  if (!ajustes.avisos) return;
  const ahora = Date.now();
  const turno = Math.floor(ahora / (ajustes.avisos * 60000));
  if (turno === ultimoAviso) return;
  const primera = !ultimoAviso;
  ultimoAviso = turno;
  // Solo con música sonando y en el minuto exacto: ni al encender ni al volver de una suspensión.
  if (!primera && sonando && ahora % (ajustes.avisos * 60000) < 60000) decirHoraYClima(ahora);
}

const IP_PRIVADA = /^(192\.168\.|10\.|172\.(1[6-9]|2\d|3[01])\.)/;
const direccionesRed = () => Object.values(os.networkInterfaces()).flat()
  .filter((i) => i.family === 'IPv4' && !i.internal && IP_PRIVADA.test(i.address)).map((i) => i.address);

function atenderApp(sock) {
  sock.on('error', () => {});
  sock.setNoDelay(true); sock.setKeepAlive(true, 10000);
  const limite = setTimeout(() => sock.destroy(), 10000);
  sock.on('close', () => clearTimeout(limite));
  let junto = Buffer.alloc(0);
  const leer = (b) => {
    junto = Buffer.concat([junto, b]);
    const m = /\r?\n\r?\n/.exec(junto.toString('latin1', 0, 16384));
    if (!m) { if (junto.length > 16384) sock.destroy(); return; }
    sock.off('data', leer); clearTimeout(limite);
    const [primera, ...lineas] = junto.toString('latin1', 0, m.index).split(/\r?\n/);
    const resto = junto.subarray(m.index + m[0].length);
    const [metodo, destino = '/'] = primera.split(' ');
    const cab = {};
    for (const l of lineas) { const i = l.indexOf(':'); if (i > 0) cab[l.slice(0, i).trim().toLowerCase()] = Buffer.from(l.slice(i + 1).trim(), 'latin1').toString('utf8'); }
    const version = /HTTP\/1\.1$/.test(primera) ? 'HTTP/1.1' : 'HTTP/1.0';
    const responder = (codigo, texto = '', extra = '') => sock.end(`${version} ${codigo}\r\nServer: Icecast 2.4.4\r\nConnection: close\r\n${extra}Content-Type: text/xml; charset=utf-8\r\nContent-Length: ${Buffer.byteLength(texto)}\r\n\r\n${texto}`);
    sock.resume(); const cierre = setTimeout(() => sock.destroy(), 5000); sock.on('close', () => clearTimeout(cierre));
    if (metodo === 'OPTIONS') return responder('200 OK', '', 'Allow: GET, PUT, SOURCE, OPTIONS\r\n');
    if (!['SOURCE', 'PUT', 'GET'].includes(metodo)) return responder('405 Method Not Allowed');
    const pedirClave = 'WWW-Authenticate: Basic realm="Icecast2 Server"\r\n';
    if (!cab.authorization) return responder('401 Unauthorized', '', pedirClave);
    if (!claveCorrecta(cab.authorization)) { // respuesta lenta: no sirve de nada probar contraseñas
      avisoApp = 'Una app intentó entrar con otra contraseña. Cópiala de nuevo desde aquí.';
      if (++intentos % 50 === 1) log('Contraseña equivocada en la entrada de la app, desde', sock.remoteAddress);
      setTimeout(responder, 1500, '401 Unauthorized', '', pedirClave);
      return;
    }
    if (metodo === 'GET') {
      if (!/^\/admin\/metadata(\.xsl)?\?/.test(destino)) return responder('404 Not Found');
      const cancion = /[?&]song=([^&]*)/.exec(destino);
      if (directo && cancion && textoDeUrl(cancion[1])) directo.info.titulo = textoDeUrl(cancion[1]);
      return responder('200 OK', '<?xml version="1.0"?>\n<iceresponse><message>Metadata update successful</message><return>1</return></iceresponse>\n');
    }
    if (directo && !directo.fin && Date.now() - directo.ultimaRed < 4000) return responder('403 Forbidden', 'Mountpoint in use');
    cerrarDirecto(); clearTimeout(cierre);
    sock.write(/100-continue/i.test(cab.expect || '') ? `${version} 100 Continue\r\n\r\n` : `${version} 200 OK\r\nServer: Icecast 2.4.4\r\n\r\n`);
    abrirDirecto(sock, cab, resto);
  };
  sock.on('data', leer);
}

let origen = 0n;
let enviados = 0;
function latido() {
  const ahora = process.hrtime.bigint();
  let deben = Math.floor(Number(ahora - origen) / 1e9 * 44100) * 4 - enviados;
  if (deben > BYTES_SEG * 3) { origen = ahora; enviados = 0; deben = BYTES_SEG / 10; ultimoMp3 = Date.now(); } // el equipo estuvo suspendido
  if (deben <= 0) return;
  enviados += deben;

  if (Date.now() - ultimoMp3 > 10000) { ultimoMp3 = Date.now(); log('El codificador no responde; lo reinicio.'); codificador?.kill('SIGKILL'); }

  if (preparada?.fin && !preparada.total) { // archivo dañado: se cambia por otro antes de que le toque
    fallidos.set(preparada.pista.ruta, Date.now()); log('No se pudo reproducir:', preparada.pista.nombre);
    preparada = null;
  }
  const enviar = (audio) => { if (codificador?.stdin.writable && codificador.stdin.writableLength < BYTES_SEG * 5) codificador.stdin.write(mezclarVoz(audio)); };
  const app = audioDeApp(deben);
  if (app) {
    if (!preparada && Date.now() >= reintentarEn) preparar(); // la siguiente canción espera lista para cuando la app pare
    return enviar(app);
  }
  const partes = [];
  let falta = deben;
  while (falta) {
    if (deco && !deco.bytes && (deco.fin || Date.now() - deco.ultimoDato > 15000)) cerrarPista();
    if (!deco && preparada) ponerPreparada();
    if ((!deco || deco.fin) && !preparada && Date.now() >= reintentarEn) preparar();
    if (!deco?.bytes) break;
    const audio = extraer(deco, Math.min(falta, deco.bytes));
    partes.push(audio); falta -= audio.length;
    if (falta && !deco.fin) break;
  }
  if (falta) partes.push(Buffer.alloc(falta)); // sin audio listo: silencio, pero la señal sigue
  enviar(Buffer.concat(partes, deben));
}

// ---------- Web pública ----------
const json = (res, codigo, obj) => {
  res.writeHead(codigo, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' });
  res.end(JSON.stringify(obj));
};
const TIPOS = { '.html': 'text/html; charset=utf-8', '.svg': 'image/svg+xml', '.js': 'text/javascript; charset=utf-8' };
function servir(req, res, carpeta, archivo) {
  fs.readFile(path.join(carpeta, archivo), (e, datos) => {
    if (e) return json(res, 500, { error: 'Falta un archivo de la web.' });
    res.writeHead(200, { 'Content-Type': TIPOS[path.extname(archivo)], 'Cache-Control': 'no-cache', 'X-Content-Type-Options': 'nosniff', 'X-Frame-Options': 'SAMEORIGIN' });
    res.end(req.method === 'HEAD' ? undefined : datos);
  });
}

// Imágenes y videos de la página, con rangos: Safari los exige para reproducir video.
const TIPOS_MEDIO = { '.mp4': 'video/mp4', '.webp': 'image/webp', '.jpg': 'image/jpeg' };
function servirMedio(req, res, archivo) {
  fs.stat(archivo, (e, f) => {
    if (e || !f.isFile()) return json(res, 404, { error: 'Ese archivo no existe.' });
    const cab = { 'Content-Type': TIPOS_MEDIO[path.extname(archivo)], 'Accept-Ranges': 'bytes', 'Cache-Control': 'public, max-age=86400', 'X-Content-Type-Options': 'nosniff' };
    let ini = 0, fin = f.size - 1, codigo = 200;
    const m = /^bytes=(\d*)-(\d*)$/.exec(req.headers.range || '');
    if (m && (m[1] || m[2])) {
      if (m[1]) { ini = Number(m[1]); if (m[2]) fin = Math.min(fin, Number(m[2])); } else ini = Math.max(0, f.size - Number(m[2]));
      if (ini > fin) { res.writeHead(416, { 'Content-Range': `bytes */${f.size}` }); return res.end(); }
      codigo = 206; cab['Content-Range'] = `bytes ${ini}-${fin}/${f.size}`;
    }
    cab['Content-Length'] = fin - ini + 1;
    res.writeHead(codigo, cab);
    if (req.method === 'HEAD') return res.end();
    const lectura = fs.createReadStream(archivo, { start: ini, end: fin });
    lectura.on('error', () => res.destroy());
    res.on('close', () => lectura.destroy());
    lectura.pipe(res);
  });
}

function estado() {
  const s = sonando;
  const c = climaActual();
  return {
    nombre: ajustes.nombre, lema: ajustes.lema,
    sonando: s && { titulo: s.titulo, artista: s.artista, tipo: s.carpeta },
    clima: c && { lugar: LUGAR.nombre, temp: c.temp, cielo: c.cielo[1] },
  };
}

function atenderPublico(req, res) {
  const ruta = req.url.split('?')[0];
  if (req.method !== 'GET' && req.method !== 'HEAD') return json(res, 405, { error: 'Método no permitido.' });
  if (ruta === '/' || ruta === '/index.html') return servir(req, res, PAGINA, 'index.html');
  if (/^\/medios\/[\w-]+\.(mp4|webp|jpg)$/.test(ruta)) return servirMedio(req, res, path.join(PAGINA, ruta));
  if (ruta === '/config.js') return servir(req, res, PAGINA, 'config.js');
  if (ruta === '/icono.svg' || ruta === '/favicon.ico') return servir(req, res, PAGINA, 'icono.svg');
  res.setHeader('Access-Control-Allow-Origin', '*'); // permite abrir la página desde GitHub Pages
  if (ruta === '/api/estado') return json(res, 200, estado());
  if (ruta === '/senal.mp3') {
    res.writeHead(200, {
      'Content-Type': 'audio/mpeg', 'Cache-Control': 'no-cache, no-store', 'X-Accel-Buffering': 'no',
      'icy-name': ajustes.nombre.normalize('NFD').replace(/[^\x20-\x7e]/g, ''), 'icy-br': '128',
    });
    if (req.method === 'HEAD') return res.end();
    if (oyentes.size >= MAX_OYENTES) return res.destroy();
    req.socket.setNoDelay(true);
    res.on('error', () => {});
    res.on('close', () => oyentes.delete(res));
    if (rafaga.length) res.write(Buffer.concat(rafaga));
    oyentes.add(res);
    return;
  }
  json(res, 404, { error: 'Esa página no existe.' });
}

// ---------- Panel (solo este equipo) ----------
function leerJson(req) {
  return new Promise((ok, mal) => {
    let t = '';
    req.setEncoding('utf8');
    req.on('data', (c) => { t += c; if (t.length > 1e5) { mal(new Error('Demasiados datos.')); req.destroy(); } });
    req.on('end', () => { try { ok(JSON.parse(t)); } catch { mal(new Error('Los datos no se entienden.')); } });
    req.on('error', mal);
  });
}

function rutaAudio(params) {
  const carpeta = params.get('carpeta');
  const nombre = (params.get('nombre') || '').normalize('NFC').replace(/[\u0000-\u001f/\\]/g, '')
    .replace(/[<>:"|?*]/g, '_').replace(/^\.+/, '').trim().replace(/^(con|prn|aux|nul|com\d|lpt\d)(?=\.)/i, '$1_');
  if (!CARPETAS.includes(carpeta)) throw new Error('Elige una carpeta válida.');
  const ext = path.extname(nombre).toLowerCase();
  if (!EXTENSIONES.includes(ext)) throw new Error('Formato no admitido. Usa MP3, M4A, AAC, OGG, OPUS, FLAC o WAV.');
  if (Buffer.byteLength(nombre) > 200) throw new Error('El nombre del archivo es demasiado largo.');
  return { carpeta, nombre, ruta: path.join(AUDIOS, carpeta, nombre) };
}

function rutaLibre(ruta) {
  const { dir, name, ext } = path.parse(ruta);
  let r = ruta;
  for (let i = 2; fs.existsSync(r); i++) r = path.join(dir, `${name} (${i})${ext}`);
  return r;
}

async function subir(req, params) {
  const destino = rutaAudio(params);
  if (Number(req.headers['content-length']) > MAX_SUBIDA) throw new Error('El archivo pesa más de 1 GB.');
  const temporal = path.join(AUDIOS, `.subida-${process.pid}-${Date.now()}-${Math.random().toString(36).slice(2)}`);
  try {
    let bytes = 0;
    await require('stream/promises').pipeline(req, async function* (origenDatos) {
      for await (const c of origenDatos) {
        bytes += c.length;
        if (bytes > MAX_SUBIDA) throw new Error('El archivo pesa más de 1 GB.');
        yield c;
      }
    }, fs.createWriteStream(temporal));
    if (!await sondear(temporal)) throw new Error('El archivo no contiene audio o está dañado.');
    const final = rutaLibre(destino.ruta);
    await mover(temporal, final);
    fallidos.delete(final);
    return path.basename(final);
  } finally { try { fs.rmSync(temporal, { force: true, maxRetries: 3 }); } catch {} }
}

async function atenderPanel(req, res) {
  const permitidos = [`localhost:${PUERTO_PANEL}`, `127.0.0.1:${PUERTO_PANEL}`];
  if (!permitidos.includes(req.headers.host)) return json(res, 403, { error: 'El panel solo se abre desde este equipo.' });
  const url = new URL(req.url, 'http://localhost');
  if (req.method === 'GET') {
    if (url.pathname === '/') return servir(req, res, PANEL, 'panel.html');
    if (url.pathname === '/icono.svg' || url.pathname === '/favicon.ico') return servir(req, res, PAGINA, 'icono.svg');
    if (url.pathname === '/api/panel') {
      return json(res, 200, {
        ...estado(), ajustes, oyentes: oyentes.size, puertoPublico: PUERTO,
        app: { puerto: PUERTO_APP, red: direccionesRed(), aviso: avisoApp, conectada: !!directo, alAire: !!directo?.alAire },
        audios: Object.fromEntries(CARPETAS.map((c) => [c, listar(c).map((a) => a.nombre).sort((a, b) => a.localeCompare(b, 'es'))])),
      });
    }
    return json(res, 404, { error: 'Esa página no existe.' });
  }
  // La cabecera propia impide que otra web abierta en el navegador dé órdenes al panel.
  if (req.headers['x-radio'] !== 'panel') return json(res, 403, { error: 'Petición no autorizada.' });
  try {
    const orden = `${req.method} ${url.pathname}`;
    if (orden === 'PUT /api/audio') return json(res, 200, { nombre: await subir(req, url.searchParams) });
    if (orden === 'DELETE /api/audio') {
      const carpeta = url.searchParams.get('carpeta');
      const a = CARPETAS.includes(carpeta) && listar(carpeta).find((x) => x.nombre === url.searchParams.get('nombre'));
      if (!a) throw new Error('Ese audio ya no está.');
      fs.mkdirSync(PAPELERA, { recursive: true });
      if (deco?.pista.ruta === a.ruta) { cerrarPista(); ultimaVez.set(a.ruta, ++turno); }
      if (preparada?.pista.ruta === a.ruta) descartarPreparada();
      await mover(a.ruta, rutaLibre(path.join(PAPELERA, a.nombre)));
      return json(res, 200, {});
    }
    if (orden === 'POST /api/ajustes') {
      const nuevos = { ...validarAjustes(await leerJson(req)), clave: ajustes.clave };
      guardarAjustes(nuevos); ajustes = nuevos; descartarPreparada();
      return json(res, 200, { ajustes });
    }
    if (orden === 'POST /api/aviso') {
      req.resume();
      if (!sonando) throw new Error('Primero pon música: el aviso se dice encima de lo que está sonando.');
      decirHoraYClima(); return json(res, 200, {});
    }
    if (orden === 'POST /api/vlc') { req.resume(); abrirVlc(); return json(res, 200, {}); }
    if (orden === 'POST /api/apagar') { req.resume(); json(res, 200, {}); log('Apagada desde el panel.'); setTimeout(apagar, 300, 4); return; }
    if (orden === 'POST /api/clave') { // también saca a quien esté transmitiendo con la anterior
      req.resume(); const nuevos = { ...ajustes, clave: crearClave() };
      guardarAjustes(nuevos); ajustes = nuevos; avisoApp = ''; cerrarDirecto();
      if (vlc) { const v = vlc; vlc = null; v.kill(); setTimeout(abrirVlc, 1500); }
      return json(res, 200, { ajustes });
    }
    if (orden === 'POST /api/saltar') { req.resume(); cerrarPista(); reintentarEn = 0; return json(res, 200, {}); }
    json(res, 404, { error: 'Esa orden no existe.' });
  } catch (e) {
    if (!res.headersSent && !res.destroyed) json(res, 400, { error: e.message });
  }
}

// ---------- Arranque ----------
function apagar(codigo = 0) {
  if (apagando) return;
  apagando = true;
  deco?.p.kill('SIGKILL');
  directo?.p.kill('SIGKILL');
  vlc?.kill();
  preparada?.p.kill('SIGKILL');
  codificador?.kill('SIGKILL');
  process.exit(codigo);
}

// Con --app la radio abre VLC ya conectado: lo que suene en VLC sale al aire, sin configurar nada.
const CON_APP = process.argv.includes('--app');
let vlc = null;
let claveVlc = '';
function buscarVlc() {
  if (!WINDOWS) return 'vlc';
  return [path.join(__dirname, 'programas', 'vlc', 'vlc.exe'), ...[process.env.ProgramFiles, process.env['ProgramFiles(x86)']].filter(Boolean).map((d) => path.join(d, 'VideoLAN', 'VLC', 'vlc.exe'))]
    .find((r) => fs.existsSync(r));
}
function tieneMusica(dir, nivel = 3) {
  try {
    const hijos = fs.readdirSync(dir, { withFileTypes: true });
    return hijos.some((h) => h.isFile() && [...EXTENSIONES, '.wma'].includes(path.extname(h.name).toLowerCase()))
      || (nivel > 0 && hijos.some((h) => h.isDirectory() && !h.name.startsWith('.') && tieneMusica(path.join(dir, h.name), nivel - 1)));
  } catch { return false; }
}
function abrirVlc() {
  if (vlc || apagando) return;
  const programa = buscarVlc();
  if (!programa) { avisoApp = 'Falta VLC en este PC.'; log('No encuentro VLC.'); return; }
  claveVlc = crypto.randomBytes(12).toString('hex');
  const musica = process.env.RADIO_MUSICA || path.join(os.homedir(), WINDOWS ? 'Music' : 'Música');
  const args = ['--no-one-instance', '--no-qt-privacy-ask', ...(WINDOWS ? ['--no-qt-updates-notif'] : []), '--no-video', '--loop', '--random', '--sout-keep',
    `--sout=#duplicate{dst=display,dst="transcode{vcodec=none,acodec=mp3,ab=192,channels=2,samplerate=44100}:gather:std{access=shout{mp3},mux=raw,dst=source:${ajustes.clave}@127.0.0.1:${PUERTO_APP}/envivo}"}`,
    '--extraintf=http', '--http-host=127.0.0.1', `--http-port=${PUERTO_APP + 1}`, `--http-password=${claveVlc}`,
    ...(process.env.VLC_EXTRA || '').split(' ').filter(Boolean), ...(tieneMusica(musica) ? [musica] : [])];
  if (!tieneMusica(musica)) { // sin canciones no hay nada que emitir: se muestra la carpeta donde van
    log('La carpeta de música está vacía:', musica);
    if (WINDOWS) spawn('explorer.exe', [musica], { stdio: 'ignore', detached: true }).on('error', () => {}).unref();
  }
  const p = spawn(programa, args, { stdio: 'ignore', detached: !WINDOWS });
  vlc = p;
  const abierto = Date.now();
  p.on('error', (e) => { log('VLC:', e.message); if (vlc === p) vlc = null; });
  p.on('exit', (codigo, senal) => {
    if (vlc !== p) return;
    vlc = null;
    if (apagando) return;
    if (!codigo && !senal) return log('Cerraron VLC. La radio queda en silencio hasta que lo abran otra vez.');
    log(`VLC se cerró de golpe (${senal || codigo}); lo abro otra vez.`);
    setTimeout(abrirVlc, Date.now() - abierto > 60000 ? 2000 : 15000);
  });
}
// VLC no manda los títulos con el audio, así que se los pregunto para mostrarlos en la página.
function leerTitulo() {
  if (!vlc || !directo) return;
  const pet = http.get({ host: '127.0.0.1', port: PUERTO_APP + 1, path: '/requests/status.json', auth: ':' + claveVlc, timeout: 2000 }, (res) => {
    const partes = [];
    res.on('data', (b) => partes.push(b)); res.on('error', () => {});
    res.on('end', () => {
      try {
        const m = JSON.parse(Buffer.concat(partes).toString('utf8')).information.category.meta;
        const titulo = limpio(m.title || tituloDeArchivo(m.filename || ''));
        if (directo && titulo) { directo.info.titulo = titulo; directo.info.artista = m.title ? limpio(m.artist || '') : ''; }
      } catch {} // sin título no pasa nada
    });
  });
  pet.on('timeout', () => pet.destroy()); pet.on('error', () => {});
}
// Segundo doble clic en el ícono: la radio ya está encendida, así que solo le pide que muestre VLC.
function pedirVlc() {
  const pet = http.request({ host: '127.0.0.1', port: PUERTO_PANEL, path: '/api/vlc', method: 'POST', headers: { 'X-Radio': 'panel', Host: `localhost:${PUERTO_PANEL}` }, timeout: 3000 }, (res) => { res.resume(); process.exit(res.statusCode === 200 ? 5 : 3); });
  pet.on('timeout', () => pet.destroy()); pet.on('error', () => process.exit(3)); pet.end();
}

// Con --abrir se muestra el panel en el navegador (lo usa el encendido con doble clic).
function abrirPanel() {
  if (!process.argv.includes('--abrir')) return;
  const url = `http://localhost:${PUERTO_PANEL}`;
  const [prog, args] = WINDOWS ? ['explorer.exe', [url]] : ['xdg-open', [url]];
  spawn(prog, args, { stdio: 'ignore', detached: true }).on('error', () => {}).unref();
}

// Código de salida 3: hay que corregir algo, no sirve de nada reintentar. 4: la apagaron desde el panel.
function escuchar(servidor, puerto, host) {
  return new Promise((ok) => {
    servidor.on('error', (e) => {
      if (e.code === 'EADDRINUSE' && CON_APP) return pedirVlc();
      console.error(e.code === 'EADDRINUSE'
        ? `La radio ya está encendida, u otro programa usa el puerto ${puerto}. Prueba http://localhost:${PUERTO}`
        : `No se pudo abrir el puerto ${puerto}: ${e.message}`);
      if (e.code === 'EADDRINUSE') abrirPanel();
      setTimeout(apagar, 500, 3);
    });
    servidor.listen(puerto, host, ok);
  });
}

async function principal() {
  FFMPEG = buscarPrograma('ffmpeg');
  FFPROBE = buscarPrograma('ffprobe');
  if (!FFMPEG || !FFPROBE) {
    console.error(WINDOWS ? 'Falta ffmpeg. Haz doble clic en "Instalar en Windows.bat".' : 'Falta ffmpeg. En Ubuntu o Debian se instala con: sudo apt install ffmpeg');
    process.exit(3);
  }
  for (const c of [...CARPETAS, 'demo']) fs.mkdirSync(path.join(AUDIOS, c), { recursive: true });
  // Las primeras versiones repartían la música en más carpetas: lo que hubiera ahí pasa a "musica"
  for (const c of ['animada', 'romantica', 'tranquila', 'programas']) {
    for (const a of listar(c)) await mover(a.ruta, rutaLibre(path.join(AUDIOS, 'musica', a.nombre)));
    try { fs.rmdirSync(path.join(AUDIOS, c)); } catch {} // solo si quedó vacía
  }
  ajustes = cargarAjustes();
  process.on('SIGINT', () => apagar());
  process.on('SIGTERM', () => apagar());
  process.on('SIGHUP', () => apagar());
  // Ante un fallo imprevisto sale con código 1 y el encendido la vuelve a levantar en segundos.
  process.on('uncaughtException', (e) => { log('Fallo inesperado:', e.stack || e); apagar(1); });

  const publico = http.createServer(atenderPublico);
  const panel = http.createServer(atenderPanel);
  panel.requestTimeout = 0; // permite subir archivos grandes
  await escuchar(publico, PUERTO);
  await escuchar(panel, PUERTO_PANEL, '127.0.0.1');
  // Si este puerto falla, la radio sigue: solo se queda sin la entrada para apps.
  const entrada = net.createServer(atenderApp); entrada.maxConnections = 30;
  entrada.on('error', (e) => { log('Entrada para apps:', e.message); avisoApp = `El puerto ${PUERTO_APP} está ocupado por otro programa, así que ninguna app puede conectarse.`; });
  entrada.listen(PUERTO_APP);

  arrancarCodificador();
  origen = process.hrtime.bigint();
  setInterval(latido, 100);
  leerClima(); setInterval(revisarAviso, 1000);
  if (CON_APP) { setTimeout(abrirVlc, 500); setInterval(leerTitulo, 3000); }
  abrirPanel();
  console.log(`\n  ${ajustes.nombre} está al aire\n\n  Escuchar:  http://localhost:${PUERTO}\n  Panel:     http://localhost:${PUERTO_PANEL}\n\n  Para apagarla ${WINDOWS ? 'cierra esta ventana' : 'pulsa Ctrl+C'}\n`);
}
principal().catch((e) => { console.error('No se pudo encender la radio:', e.message); process.exit(3); });
