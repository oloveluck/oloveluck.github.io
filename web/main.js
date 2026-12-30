// The browser side of the background: Blood does the maths, this file feeds it time and
// pointer input and strokes the polylines it writes back (format: blood/scene.blood).

const BUFFER_BYTES = 1 << 20
const HEADER_WORDS = 6
const BACKGROUND = '#0a0a0a'
const MAX_DT = 0.05 // a backgrounded tab must not produce one giant step
const POINTER_STALE_MS = 8000

function trackPointer() {
  const p = { x: 0, y: 0, at: -Infinity, dragging: false, lastX: 0, lastY: 0, dx: 0, dy: 0 }
  addEventListener('pointermove', (e) => {
    p.x = (e.clientX / innerWidth) * 2 - 1
    p.y = (e.clientY / innerHeight) * 2 - 1
    p.at = performance.now()
    if (!p.dragging) return
    p.dx += ((e.clientX - p.lastX) / innerWidth) * 2
    p.dy += ((e.clientY - p.lastY) / innerHeight) * 2
    p.lastX = e.clientX
    p.lastY = e.clientY
  })
  addEventListener('pointerdown', (e) => {
    p.dragging = true
    p.lastX = e.clientX
    p.lastY = e.clientY
  })
  const release = () => { p.dragging = false }
  addEventListener('pointerup', release)
  addEventListener('pointercancel', release)
  return p
}

function paint(ctx, words, width, height) {
  ctx.globalAlpha = 1
  ctx.fillStyle = BACKGROUND
  ctx.fillRect(0, 0, width, height)
  for (let i = 0; i < words.length;) {
    const [r, g, b, alpha, lineWidth, count] = words.subarray(i, i + HEADER_WORDS)
    i += HEADER_WORDS
    ctx.strokeStyle = `rgb(${r} ${g} ${b})`
    ctx.globalAlpha = alpha
    ctx.lineWidth = lineWidth
    ctx.beginPath()
    ctx.moveTo(words[i], words[i + 1])
    for (let k = 1; k < count; k++) ctx.lineTo(words[i + 2 * k], words[i + 2 * k + 1])
    ctx.stroke()
    i += 2 * count
  }
}

async function start(canvas) {
  const bytes = await (await fetch('loveluck.wasm')).arrayBuffer()
  const { instance: { exports: blood } } = await WebAssembly.instantiate(bytes, {})
  blood.__wasm_call_ctors?.()
  const out = blood.blood_alloc(BUFFER_BYTES, 16) >>> 0
  if (!out) throw Error('no memory for the frame buffer')

  const ctx = canvas.getContext('2d')
  const pointer = trackPointer()
  let handle = 0n
  let width = 0
  let height = 0
  let began = null
  let last = 0

  const mount = () => {
    const dpr = devicePixelRatio
    width = canvas.clientWidth
    height = canvas.clientHeight
    canvas.width = Math.trunc(width * dpr)
    canvas.height = Math.trunc(height * dpr)
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0)
    if (handle) blood.site_close(handle)
    handle = blood.site_open(width, height)
    began = null
  }

  const frame = (now) => {
    began ??= last = now
    const dt = Math.min((now - last) / 1000, MAX_DT)
    last = now
    const { dx, dy } = pointer
    const held = pointer.dragging || dx !== 0 || dy !== 0
    pointer.dx = pointer.dy = 0
    const fresh = now - pointer.at <= POINTER_STALE_MS
    const n = blood.site_frame(handle, (now - began) / 1000, dt,
      fresh ? pointer.x : 0, fresh ? pointer.y : 0, dx, dy, held ? 1 : 0, out, BUFFER_BYTES) >>> 0
    // wasm memory can grow during a call, so the view is taken afresh each frame
    paint(ctx, new Float32Array(blood.memory.buffer, out, n / 4), width, height)
    requestAnimationFrame(frame)
  }

  mount()
  let resizing = 0
  addEventListener('resize', () => {
    clearTimeout(resizing)
    resizing = setTimeout(mount, 150)
  })
  requestAnimationFrame(frame)
}

start(document.getElementById('bg-canvas'))
