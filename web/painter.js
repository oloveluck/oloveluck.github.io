// Draws bands of rows of the lab's pictures. As a worker it is sent the compiled module once, then
// one band at a time, and answers each with its pixels and how long they took. boot.js also uses `fill` directly.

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

if (typeof WorkerGlobalScope !== 'undefined' && self instanceof WorkerGlobalScope) {
  let blood = null
  self.onmessage = ({ data }) => {
    if (data instanceof WebAssembly.Module) {
      blood = new WebAssembly.Instance(data).exports
      return
    }
    const began = performance.now()
    const pixels = fill(blood, data)
    self.postMessage({ pixels, ms: performance.now() - began }, [pixels])
  }
}
