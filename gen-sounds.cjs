const fs = require('fs');
const path = require('path');
const outDir = path.join(process.cwd(), 'assets', 'sounds');
fs.mkdirSync(outDir, { recursive: true });
const SR = 22050;

function wav(samples) {
  const n = samples.length;
  const buf = Buffer.alloc(44 + n * 2);
  buf.write('RIFF', 0); buf.writeUInt32LE(36 + n * 2, 4); buf.write('WAVE', 8);
  buf.write('fmt ', 12); buf.writeUInt32LE(16, 16); buf.writeUInt16LE(1, 20);
  buf.writeUInt16LE(1, 22); buf.writeUInt32LE(SR, 24); buf.writeUInt32LE(SR * 2, 28);
  buf.writeUInt16LE(2, 32); buf.writeUInt16LE(16, 34);
  buf.write('data', 36); buf.writeUInt32LE(n * 2, 40);
  for (let i = 0; i < n; i++) {
    let v = Math.max(-1, Math.min(1, samples[i]));
    buf.writeInt16LE(Math.round(v * 32767), 44 + i * 2);
  }
  return buf;
}

function kotBell() {
  const dur = 0.62;
  const n = Math.floor(SR * dur);
  const out = new Float32Array(n);
  const strikes = [0, 0.19];
  const partials = [1180, 1760, 2390, 3150, 4420];
  strikes.forEach((start) => {
    const s0 = Math.floor(start * SR);
    const len = Math.floor(0.42 * SR);
    for (let i = 0; i < len && s0 + i < n; i++) {
      const t = i / SR;
      const attack = Math.min(1, t / 0.0025);
      const env = attack * Math.exp(-t * 9.5);
      let v = 0;
      partials.forEach((f, k) => {
        v += Math.sin(2 * Math.PI * f * t + k) * (0.42 / (k + 1));
      });
      // metallic strike transient
      if (t < 0.012) v += (Math.random() * 2 - 1) * 0.35 * (1 - t / 0.012);
      out[s0 + i] += v * env;
    }
  });
  let peak = 0;
  for (let i = 0; i < n; i++) peak = Math.max(peak, Math.abs(out[i]));
  const gain = peak > 0 ? 0.92 / peak : 1;
  for (let i = 0; i < n; i++) out[i] *= gain;
  return out;
}

function billPrinter() {
  // A warm two-note confirmation (G5 -> C6) with a soft paper-feed tail.
  // It deliberately avoids the metallic strike of the KOT bell and the
  // harsh motor buzz of a real thermal printer.
  const dur = 1.15;
  const n = Math.floor(SR * dur);
  const out = new Float32Array(n);
  const notes = [
    { start: 0.0, freq: 783.99, gain: 0.55 },
    { start: 0.17, freq: 1046.5, gain: 0.62 },
  ];
  notes.forEach(({ start, freq, gain }) => {
    const s0 = Math.floor(start * SR);
    const len = Math.floor(0.85 * SR);
    for (let i = 0; i < len && s0 + i < n; i++) {
      const t = i / SR;
      const attack = Math.min(1, t / 0.004);
      const env = attack * Math.exp(-t * 5.2);
      // Fundamental plus soft octave and fifth partials for a wooden chime.
      const v =
        Math.sin(2 * Math.PI * freq * t) * 1.0 +
        Math.sin(2 * Math.PI * freq * 2 * t) * 0.28 +
        Math.sin(2 * Math.PI * freq * 1.5 * t) * 0.14;
      out[s0 + i] += v * env * gain;
    }
  });
  // Gentle paper slide: low-passed noise that fades in behind the notes.
  let smooth = 0;
  for (let i = 0; i < n; i++) {
    const t = i / SR;
    const gate = t > 0.28 ? Math.min(1, (t - 0.28) / 0.08) * Math.min(1, (dur - t) / 0.3) : 0;
    smooth = smooth * 0.86 + (Math.random() * 2 - 1) * 0.14;
    out[i] += smooth * gate * 0.16;
  }
  let peak = 0;
  for (let i = 0; i < n; i++) peak = Math.max(peak, Math.abs(out[i]));
  const gain = peak > 0 ? 0.9 / peak : 1;
  for (let i = 0; i < n; i++) out[i] *= gain;
  return out;
}

fs.writeFileSync(path.join(outDir, 'kot-bell.wav'), wav(kotBell()));
fs.writeFileSync(path.join(outDir, 'bill-printer.wav'), wav(billPrinter()));
console.log('sounds written');
