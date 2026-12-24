'use strict';
// Genera melodías originales de prueba en audios/demo (sin derechos de terceros).
const { spawnSync } = require('child_process');
const path = require('path');
const R = 44100;
const f = (n) => 440 * 2 ** ((n - 69) / 12);
const temas = [
  { nombre: 'Amanecer de prueba', bpm: 112, acordes: [[60, 64, 67], [57, 60, 64], [65, 69, 72], [67, 71, 74]] },
  { nombre: 'Paseo de prueba', bpm: 92, acordes: [[62, 65, 69], [58, 62, 65], [60, 64, 67], [65, 69, 72]] },
  { nombre: 'Noche de prueba', bpm: 72, acordes: [[57, 60, 64], [65, 69, 72], [60, 64, 67], [64, 67, 71]] },
];
for (const [k, t] of temas.entries()) {
  const pulso = 60 / t.bpm, total = Math.round(pulso * 4 * 16 * R) + 2 * R;
  const mezcla = new Float32Array(total);
  const nota = (ini, dur, hz, vol, brillo) => {
    const a = Math.round(ini * R), n = Math.round(dur * R);
    for (let i = 0; i < n && a + i < total; i++) {
      const s = i / R, env = Math.min(1, s / 0.01) * Math.exp(-3 * s / dur) * Math.min(1, (n - i) / 400);
      const w = 2 * Math.PI * hz * s;
      mezcla[a + i] += vol * env * (Math.sin(w) + brillo * Math.sin(2 * w) + brillo * 0.4 * Math.sin(3 * w));
    }
  };
  for (let c = 0; c < 16; c++) {
    const ac = t.acordes[c % 4], ini = c * 4 * pulso;
    for (const n of ac) nota(ini, 4 * pulso, f(n - 12), 0.12, 0.2);
    for (const b of [0, 2]) nota(ini + b * pulso, 1.8 * pulso, f(ac[0] - 24), 0.3, 0.3);
    for (let i = 0; i < 8; i++) if ((i * 5 + c * 3 + k) % 7 !== 0) {
      nota(ini + i * pulso / 2, pulso * 1.4, f(ac[(i * 2 + c) % 3] + (i % 4 === 3 ? 12 : 0)), 0.17, 0.35);
    }
  }
  const pcm = Buffer.alloc(total * 2);
  for (let i = 0; i < total; i++) pcm.writeInt16LE(Math.round(Math.tanh(mezcla[i]) * 30000), i * 2);
  const r = spawnSync('ffmpeg', ['-y', '-v', 'error', '-f', 's16le', '-ar', String(R), '-ac', '1', '-i', 'pipe:0', '-b:a', '160k',
    '-metadata', `title=${t.nombre}`, path.join(__dirname, '..', 'audios', 'demo', `${t.nombre}.mp3`)], { input: pcm, stdio: ['pipe', 'inherit', 'inherit'] });
  if (r.status !== 0) process.exit(1);
}
