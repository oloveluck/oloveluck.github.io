// Draws bands of rows of the lab's pictures, and the Mandelbrot set's tiles. As a worker it is sent the compiled module once, then
// one band at a time, and answers each with its pixels and how long they took. boot.js also uses `fill` and `drawTile` directly.

const kept = new WeakMap()

export function fill(blood, { job, width, height, samples, first, rows }) {
  const bytes = width * rows * 4
  let room = kept.get(blood)
  if (!room || room.bytes < bytes) {
    if (room) blood.blood_free(room.at, room.bytes)
    room = { bytes, at: blood.blood_alloc(bytes, 16) >>> 0, job: room?.job ?? blood.blood_alloc(8 * job.length, 16) >>> 0 }
    kept.set(blood, room)
  }
  new Float64Array(blood.memory.buffer, room.job, job.length).set(job)
  if (!blood.site_fill(room.job, job.length, width, height, samples, first, rows, room.at, bytes)) throw Error('Bad picture')
  return blood.memory.buffer.slice(room.at, room.at + bytes)
}

const TILE_WIDE = 260
const NEWS_WORDS = 5
const easels = new WeakMap()

// The numbers in `words` are laid out in app/exports.blood.
export async function drawTile(blood, words) {
  let easel = easels.get(blood)
  if (!easel || easel.room < words.length) {
    if (easel) blood.blood_free(easel.words, 8 * easel.room)
    const room = words.length + 64
    easel = { pixels: blood.blood_alloc(4 * TILE_WIDE ** 2, 16) >>> 0, news: blood.blood_alloc(8 * NEWS_WORDS, 16) >>> 0, references: new Map(), ...easel }
    easel.words = blood.blood_alloc(8 * room, 16) >>> 0
    easel.room = room
    easels.set(blood, easel)
  }
  new Float64Array(blood.memory.buffer, easel.words, words.length).set(words)
  const name = words[8]
  if (name && !easel.references.has(name)) {
    // Tiles asked for before the last change of reference may still come, but none older.
    if (easel.references.size > 1) {
      const [oldest] = easel.references.keys()
      blood.site_forget(easel.references.get(oldest))
      easel.references.delete(oldest)
    }
    easel.references.set(name, blood.site_refer(easel.words, words.length))
  }
  const bytes = 4 * TILE_WIDE ** 2
  if (!blood.site_draw(easel.references.get(name) ?? 0n, easel.words, words.length, easel.news, NEWS_WORDS, easel.pixels, bytes)) throw Error('Bad tile')
  const news = [...new Float64Array(blood.memory.buffer, easel.news, NEWS_WORDS)]
  const pixels = new Uint8ClampedArray(blood.memory.buffer.slice(easel.pixels, easel.pixels + bytes))
  return { key: words[0], news, picture: await createImageBitmap(new ImageData(pixels, TILE_WIDE)) }
}

if (typeof WorkerGlobalScope !== 'undefined' && self instanceof WorkerGlobalScope) {
  let blood = null
  self.onmessage = async ({ data }) => {
    if (data instanceof WebAssembly.Module) {
      blood = new WebAssembly.Instance(data).exports
      return
    }
    if (data.words) {
      const tile = await drawTile(blood, data.words)
      return self.postMessage(tile, [tile.picture])
    }
    const began = performance.now()
    const pixels = fill(blood, data)
    self.postMessage({ pixels, ms: performance.now() - began }, [pixels])
  }
}
