// Makes the critter's sound clips: short square-wave chiptunes, written as
// 16-bit mono WAV files next to this script. No dependencies.
//
//   node plugins/working-critter/sounds/make.mjs

import { writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const RATE = 22050
const here = dirname(fileURLToPath(import.meta.url))

// One note: a pitch (or a slide from one pitch to another), how long, how
// loud, the square's duty cycle, and how much it wobbles.
const tone = ({ from, to = from, ms, volume = 0.22, duty = 0.25, wobble = 0 }) => {
  const n = Math.round((RATE * ms) / 1000)
  const out = new Float32Array(n)
  let phase = 0

  for (let i = 0; i < n; i += 1) {
    const pitch = (from + (to - from) * (i / n)) * (1 + wobble * Math.sin((2 * Math.PI * 12 * i) / RATE))
    phase = (phase + pitch / RATE) % 1

    // A quick fade in and out, so no clip clicks.
    const fade = Math.min(1, i / (RATE * 0.004)) * Math.min(1, (n - i) / (RATE * 0.03))
    out[i] = (phase < duty ? 1 : -1) * volume * fade
  }

  return out
}

const rest = ms => new Float32Array(Math.round((RATE * ms) / 1000))

const concat = (...parts) => {
  const out = new Float32Array(parts.reduce((sum, part) => sum + part.length, 0))
  let at = 0

  for (const part of parts) {
    out.set(part, at)
    at += part.length
  }

  return out
}

const wav = samples => {
  const data = Buffer.alloc(samples.length * 2)

  samples.forEach((v, i) => data.writeInt16LE(Math.round(Math.max(-1, Math.min(1, v)) * 32767), i * 2))

  const head = Buffer.alloc(44)
  head.write('RIFF', 0)
  head.writeUInt32LE(36 + data.length, 4)
  head.write('WAVE', 8)
  head.write('fmt ', 12)
  head.writeUInt32LE(16, 16) // the format chunk's size
  head.writeUInt16LE(1, 20) // PCM
  head.writeUInt16LE(1, 22) // mono
  head.writeUInt32LE(RATE, 24)
  head.writeUInt32LE(RATE * 2, 28) // bytes a second
  head.writeUInt16LE(2, 32) // bytes a sample
  head.writeUInt16LE(16, 34) // bits a sample
  head.write('data', 36)
  head.writeUInt32LE(data.length, 40)

  return Buffer.concat([head, data])
}

const NOTE = { E4: 329.63, A4: 440, C5: 523.25, E5: 659.25, G5: 783.99, C6: 1046.5, D6: 1174.66, E6: 1318.51, A6: 1760 }

const CLIPS = {
  // A pet: two bright notes, up.
  pet: concat(tone({ from: NOTE.E6, ms: 60 }), tone({ from: NOTE.A6, ms: 110, volume: 0.18 })),
  // A turn answered: a little fanfare.
  cheer: concat(
    tone({ from: NOTE.C5, ms: 60 }),
    tone({ from: NOTE.E5, ms: 60 }),
    tone({ from: NOTE.G5, ms: 60 }),
    tone({ from: NOTE.C6, ms: 160 }),
  ),
  // A failed call, or a turn that failed: two notes, down, sagging.
  oops: concat(tone({ from: NOTE.A4, ms: 80, duty: 0.5 }), tone({ from: NOTE.E4, to: NOTE.E4 * 0.94, ms: 160, duty: 0.5 })),
  // A helper drops in.
  pop: tone({ from: 900, to: 1500, ms: 50, volume: 0.16 }),
  // A call waits on the person: a rising question.
  ask: concat(tone({ from: NOTE.G5, ms: 80 }), rest(20), tone({ from: NOTE.D6, ms: 130 })),
  // Esc: a wobbly slide down.
  dizzy: tone({ from: 1200, to: 400, ms: 320, wobble: 0.06, volume: 0.18 }),
}

for (const [name, samples] of Object.entries(CLIPS)) {
  writeFileSync(join(here, `${name}.wav`), wav(samples))
}
