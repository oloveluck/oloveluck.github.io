// The browser side of every animation. Blood does the maths (blood/exports.blood); this file
// feeds it time and pointer input, and puts what it writes back on a canvas.
//
// A canvas asks for a piece with data-piece. With data-live it runs; without, it is a
// thumbnail that settles on a still and runs while its link is hovered or focused.

const LINE_BYTES = 1 << 20
const HEADER_WORDS = 6
const MAX_DT = 0.05 // a backgrounded tab must not produce one giant step
const SETTLE_DT = 1 / 60
const POINTER_STALE_MS = 8000
const HELD = 1
const PRESENT = 2

const calm = matchMedia('(prefers-reduced-motion: reduce)')

// The old site kept its pages behind the hash.
const old = location.hash.match(/^#\/(opinions|lab)(?:\/([\w-]+))?/)
if (old) location.replace(`/${old[1]}/${old[2] ? `${old[2]}/` : ''}`)

let loading
function loadBlood() {
  loading ??= (async () => {
    const response = await fetch('/loveluck.wasm')
    if (!response.ok) throw Error(`loveluck.wasm: ${response.status}`)
    const { instance } = await WebAssembly.instantiate(await response.arrayBuffer(), {})
    instance.exports.__wasm_call_ctors?.()
    return instance.exports
  })()
  return loading
}

function trackPointer(canvas, wholePage) {
  const p = { x: 0, y: 0, dx: 0, dy: 0, at: -Infinity, dragging: false, pressed: false }
  const target = wholePage ? window : canvas
  const place = (e) => {
    const box = canvas.getBoundingClientRect()
    const x = ((e.clientX - box.left) / box.width) * 2 - 1
    const y = ((e.clientY - box.top) / box.height) * 2 - 1
    if (p.dragging) {
      p.dx += x - p.x
      p.dy += y - p.y
    }
    p.x = x
    p.y = y
    p.at = performance.now()
  }
  target.addEventListener('pointermove', place)
  target.addEventListener('pointerdown', (e) => {
    if (e.button !== 0 || (e.target instanceof Element && e.target.closest('a, button, p, h1'))) return
    place(e)
    p.dragging = p.pressed = true
    if (!wholePage) canvas.setPointerCapture(e.pointerId)
  })
  const release = () => { p.dragging = false }
  target.addEventListener('pointerup', release)
  target.addEventListener('pointercancel', release)
  canvas.addEventListener('pointerleave', () => { if (!p.dragging) p.at = -Infinity })
  return p
}

function strokeLines(ctx, words, width, height) {
  ctx.clearRect(0, 0, width, height)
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

class View {
  constructor(blood, canvas) {
    this.blood = blood
    this.canvas = canvas
    this.ctx = canvas.getContext('2d')
    this.pointer = 'live' in canvas.dataset ? trackPointer(canvas, 'page' in canvas.dataset) : null
    this.handle = 0n
    this.out = 0
    this.size = 0
    this.request = 0
  }

  mount() {
    const { blood, canvas, ctx } = this
    this.unmount()
    const width = canvas.clientWidth
    const height = canvas.clientHeight
    const density = devicePixelRatio
    const name = new TextEncoder().encode(canvas.dataset.piece)
    const at = blood.blood_alloc(name.length, 16) >>> 0
    new Uint8Array(blood.memory.buffer, at, name.length).set(name)
    this.handle = blood.site_open(at, name.length, width, height, density)
    blood.blood_free(at)
    if (!this.handle) throw Error(`no piece called ${canvas.dataset.piece}`)
    const raster = BigInt.asUintN(64, blood.site_raster(this.handle))
    this.raster = raster ? { width: Number(raster >> 32n), height: Number(raster & 0xffffffffn) } : null
    this.size = this.raster ? this.raster.width * this.raster.height * 4 : LINE_BYTES
    this.out = blood.blood_alloc(this.size, 16) >>> 0
    if (!this.out) throw Error('no memory for the frame')
    canvas.width = this.raster?.width ?? Math.round(width * density)
    canvas.height = this.raster?.height ?? Math.round(height * density)
    if (!this.raster) {
      ctx.setTransform(density, 0, 0, density, 0, 0)
      ctx.lineJoin = 'round' // caps stay flat: round ones would bead where faded segments meet
    }
    this.width = width
    this.height = height
    this.time = 0
  }

  unmount() {
    if (this.handle) this.blood.site_close(this.handle)
    if (this.out) this.blood.blood_free(this.out)
    this.handle = 0n
    this.out = 0
  }

  step(dt, show = true) {
    const { blood, ctx } = this
    const p = this.pointer
    const held = p && (p.dragging || p.pressed || p.dx !== 0 || p.dy !== 0)
    const present = p && performance.now() - p.at < POINTER_STALE_MS
    this.time += dt
    const n = blood.site_frame(this.handle, this.time, dt, p?.x ?? 0, p?.y ?? 0, p?.dx ?? 0, p?.dy ?? 0,
      (held ? HELD : 0) | (present ? PRESENT : 0), this.out, this.size) >>> 0
    if (p) {
      p.dx = p.dy = 0
      p.pressed = false
    }
    if (!show || n === 0) return
    // wasm memory can grow during a call, so the view is taken afresh each frame
    if (this.raster) {
      const pixels = new Uint8ClampedArray(blood.memory.buffer, this.out, n)
      ctx.putImageData(new ImageData(pixels, this.raster.width, this.raster.height), 0, 0)
    } else {
      strokeLines(ctx, new Float32Array(blood.memory.buffer, this.out, n / 4), this.width, this.height)
    }
  }

  // Runs ahead to a frame worth stopping on, without holding the page up.
  async settle(frames) {
    const handle = this.handle
    let breath = performance.now()
    for (let i = 1; i <= frames; i++) {
      this.step(SETTLE_DT, i === frames)
      if (performance.now() - breath < 12) continue
      await new Promise(requestAnimationFrame)
      if (this.handle !== handle) return // remounted meanwhile
      breath = performance.now()
    }
  }

  play() {
    if (this.request) return
    let last = null
    const frame = (now) => {
      this.request = requestAnimationFrame(frame)
      const dt = last === null ? 0 : Math.min((now - last) / 1000, MAX_DT)
      last = now
      this.step(dt)
    }
    this.request = requestAnimationFrame(frame)
  }

  pause() {
    cancelAnimationFrame(this.request)
    this.request = 0
  }
}

function onResize(run) {
  let timer = 0
  let width = innerWidth
  let height = innerHeight
  addEventListener('resize', () => {
    clearTimeout(timer)
    timer = setTimeout(() => {
      // Phones resize the window as their toolbars slide; only a real change is worth a restart.
      if (innerWidth === width && Math.abs(innerHeight - height) < 120) return
      width = innerWidth
      height = innerHeight
      run()
    }, 150)
  })
}

async function runLive(view) {
  const button = document.querySelector('[data-pause]')
  let playing = !calm.matches
  const label = () => {
    if (!button) return
    button.textContent = playing ? 'pause' : 'play'
    button.setAttribute('aria-pressed', String(!playing))
  }
  const begin = async () => {
    view.pause()
    view.mount()
    if (playing) view.play()
    else await view.settle(Number(view.canvas.dataset.settle))
  }
  button?.addEventListener('click', () => {
    playing = !playing
    if (playing) view.play()
    else view.pause()
    label()
  })
  label()
  onResize(begin)
  await begin()
}

function runThumbnail(view) {
  const link = view.canvas.closest('a')
  let ready = null
  const settle = () => {
    ready = (async () => {
      view.mount()
      await view.settle(Number(view.canvas.dataset.settle))
    })()
    ready.catch(console.error)
  }
  let wanted = false
  const start = async () => {
    if (calm.matches) return
    wanted = true
    await ready
    if (wanted && ready) view.play()
  }
  const stop = () => {
    wanted = false
    view.pause()
  }
  link.addEventListener('pointerenter', (e) => { if (e.pointerType === 'mouse') start() })
  link.addEventListener('pointerleave', stop)
  link.addEventListener('focus', () => { if (link.matches(':focus-visible')) start() })
  link.addEventListener('blur', stop)
  new IntersectionObserver((entries, observer) => {
    if (!entries.some((e) => e.isIntersecting)) return
    observer.disconnect()
    settle()
  }, { rootMargin: '200px' }).observe(view.canvas)
  onResize(() => {
    if (!ready) return
    stop()
    settle()
  })
}

const canvases = [...document.querySelectorAll('canvas[data-piece]')]
if (canvases.length) {
  const blood = await loadBlood()
  for (const canvas of canvases) {
    const view = new View(blood, canvas)
    if (view.pointer) await runLive(view)
    else runThumbnail(view)
  }
}
