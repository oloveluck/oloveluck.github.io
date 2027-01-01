// Starts the Blood app. The interface is `app/`, drawn by Blood's own browser host (host.js and
// its siblings, copied from the Blood release). A wasm module cannot reach the page by itself, so
// this file hands it the page's name and text, follows the links it reports, and puts the pixels
// of the lab's fractals under its canvas. Workers draw those pixels, each with its own copy of the
// module (painter.js).

import { drawTile, fill } from '/painter.js'
import { arrival, easel, layout, show } from '/tiles.js'

const old = location.hash.match(/^#\/(opinions|lab)(?:\/([\w-]+))?/) // the first site's addresses
if (old) location.replace(`/${old[1]}/${old[2] ? `${old[2]}/` : ''}`)

const MOST_LAYERS = 512
const PORTAL_BYTES = 64
const PATH_BYTES = 2048
const JOB_WORDS = 10
const TILE_WORDS = 4096 // room for the digits of a very deep tile
const takesLong = (words) => words[11] > 4e8 // the steps a tile may take
// A view as an address: the zoom, then each coordinate's limbs in sixteens.
const spotOut = (words) => {
  const n = words[1]
  const digits = (from) => [...words.subarray(from, from + n)].map((limb) => limb.toString(16).padStart(8, '0')).join('')
  return `#z${words[0].toFixed(3)},r${digits(2)},i${digits(2 + n)}`
}
const spotIn = (hash) => {
  const found = hash.match(/^#z(-?[\d.]+),r((?:[0-9a-f]{8})+),i((?:[0-9a-f]{8})+)$/)
  if (!found || found[2].length !== found[3].length) return null
  const limbs = (digits) => digits.match(/.{8}/g).map((limb) => parseInt(limb, 16))
  return [Number(found[1]), found[2].length / 8, ...limbs(found[2]), ...limbs(found[3])]
}
const MOVING_MS = 13 // aim for a moving picture to take this long
const REST_MS = 120 // a picture that has not changed for this long gets finished properly
const MOST_PIXELS = 4.2e6
const LEAST_SHOWN_PIXELS = 1e6 // what tiles are laid out on, where that is slow
const surface = document.getElementById('surface')
const page = document.body.dataset.page
const source = document.querySelector('link[type="text/markdown"]')?.getAttribute('href')
const utf8 = new TextEncoder()


async function readSource() {
  if (!source) return ''
  const response = await fetch(source)
  if (!response.ok) throw Error(`${source}: ${response.status}`)
  return response.text()
}

function characterWidth() {
  const ink = document.createElement('canvas').getContext('2d')
  ink.font = '100px ui-monospace,SFMono-Regular,Menlo,monospace' // what the host paints mono text in
  return ink.measureText('0').width / 100
}

// Runs pictures over every processor, a band of rows at a time, the most urgent picture first. Hands
// with nothing else to do draw tiles, asking for each only when they are free to start on it.
function painters(module) {
  const idle = []
  const runs = []
  const sources = []
  let hands = 0
  let tiling = 0
  let long = 0

  const next = () => {
    while (idle.length) {
      const run = runs.find((run) => run.at < run.height)
      if (!run) break
      const rows = Math.min(run.rows, run.height - run.at)
      idle.pop()({ run, first: run.at, rows })
      run.at += rows
    }
    // One hand stays free, so a picture that follows the pointer never waits for tiles.
    while (idle.length && tiling < Math.max(1, hands - 1)) {
      let words, source
      // Nor may tiles that take seconds keep more than half of them.
      for (source of sources) if ((words = source.claim(long < Math.max(1, hands / 2 - 1)))) break
      if (!words) return
      tiling++
      if (takesLong(words)) long++
      idle.pop()({ words, source })
    }
  }
  const tiled = ({ source }, data) => {
    if (sources.includes(source)) source.finish(data)
    else data.picture?.close()
  }
  const finish = (run, first, pixels, ms) => {
    if (run.dead) return
    run.work += ms
    run.ctx.putImageData(new ImageData(new Uint8ClampedArray(pixels), run.width), 0, first)
    run.drawn += pixels.byteLength / 4 / run.width
    if (run.drawn < run.height) return
    runs.splice(runs.indexOf(run), 1)
    // How long it kept everyone busy, or if that is longer, how long it took beyond a frame's wait.
    run.done(Math.max(run.work / Math.max(1, hands), performance.now() - run.began - 20))
  }
  const hire = () => {
    const worker = new Worker('/painter.js', { type: 'module' })
    let task = null
    const take = (given) => {
      task = given
      if (task.words) return worker.postMessage({ words: task.words })
      const { job, width, height, samples } = task.run
      worker.postMessage({ job, width, height, samples, first: task.first, rows: task.rows })
    }
    worker.onmessage = ({ data }) => {
      const was = task
      const { run, first } = was
      task = null
      idle.push(take)
      if (was.words) {
        tiling--
        if (takesLong(was.words)) long--
        tiled(was, data)
        return next()
      }
      next()
      finish(run, first, data.pixels, data.ms)
    }
    worker.onerror = (event) => {
      event.preventDefault()
      hands--
      worker.terminate()
      const spot = idle.indexOf(take)
      if (spot >= 0) idle.splice(spot, 1)
      if (hands === 0) idle.push(alone())
      if (task) idle.pop()?.(task)
      next()
    }
    worker.postMessage(module)
    hands++
    idle.push(take)
  }
  // Without workers the page draws for itself, between other things.
  const alone = () => {
    const { exports: blood } = new WebAssembly.Instance(module)
    const take = (task) =>
      setTimeout(async () => {
        const { run, first, rows } = task
        if (task.words) {
          const data = await drawTile(blood, task.words)
          idle.push(take)
          tiling--
          if (takesLong(task.words)) long--
          tiled(task, data)
          return next()
        }
        const began = performance.now()
        const pixels = fill(blood, { ...run, first, rows })
        const ms = performance.now() - began
        idle.push(take)
        next()
        finish(run, first, pixels, ms)
      })
    return take
  }
  try {
    const most = Math.min(8, Math.max(2, (navigator.hardwareConcurrency || 4) - 1))
    for (let i = 0; i < most; i++) hire()
  } catch {
    if (!hands) idle.push(alone())
  }

  return {
    next,
    // `source.claim` gives the numbers of a tile to draw, if any; `source.finish` gets it back.
    supply(source) {
      sources.push(source)
    },
    cease(source) {
      const at = sources.indexOf(source)
      if (at >= 0) sources.splice(at, 1)
    },
    // `canvas` is drawn on as bands arrive. Give a small number for `rank` to go first.
    start(canvas, job, width, height, samples, rank, done) {
      if (canvas.width !== width || canvas.height !== height) Object.assign(canvas, { width, height })
      const rows = Math.max(4, Math.min(Math.ceil(height / (Math.max(1, hands) * 4)), Math.ceil(90000 / width / samples)))
      const run = { ctx: canvas.getContext('2d'), job, width, height, samples, rank, rows, done, at: 0, drawn: 0, work: 0, began: performance.now(), dead: false }
      runs.push(run)
      runs.sort((a, b) => a.rank - b.rank)
      next()
      return run
    },
    stop(run) {
      if (!run || run.dead) return
      run.dead = true
      const at = runs.indexOf(run)
      if (at >= 0) runs.splice(at, 1)
    },
  }
}

// The host starts the module itself, so its exports are wrapped as they are handed over.
function connect(blood, module, text) {
  const exports = { ...blood }
  const slots = new Map()
  let path = 0
  let portals = 0
  let layers = 0
  let order = 0
  let pool = null

  const give = (string) => {
    const bytes = utf8.encode(string)
    const at = blood.blood_alloc(Math.max(1, bytes.length), 16) >>> 0
    new Uint8Array(blood.memory.buffer, at, bytes.length).set(bytes)
    return [at, bytes.length]
  }

  // The size nearest `pixels` in all with the canvas's shape, in steps coarse enough not to flicker.
  const sized = (slot, pixels, most) => {
    const full = slot.w * slot.h * devicePixelRatio ** 2
    const top = Math.min(0, Math.log2(most / full))
    const raw = Math.min(top, Math.log2(Math.max(3e5, pixels) / full))
    if (slot.level === undefined || Math.abs(raw - slot.level) > 0.6 || slot.level > top) slot.level = raw
    return dimensions(slot, slot.level)
  }
  const dimensions = (slot, level) => {
    const scale = devicePixelRatio * 2 ** (level / 2)
    return [Math.max(16, Math.round((slot.w * scale) / 4) * 4), Math.max(16, Math.round(slot.h * scale))]
  }
  const fullSize = (slot, most) => dimensions(slot, Math.min(0, Math.log2(most / (slot.w * slot.h * devicePixelRatio ** 2))))
  const clock = (slot, run, ms) => {
    const each = ms / (run.width * run.height * run.samples)
    slot.each += (each - slot.each) * 0.3
  }

  // A picture that follows its numbers: quick while they change, then once more at its best.
  const follow = (slot) => {
    if (slot.run && !slot.run.best) return
    const now = performance.now()
    const resting = now - slot.changed > REST_MS
    if (slot.run) {
      if (slot.job.join() === slot.run.job.join()) return
      pool.stop(slot.run)
      slot.run = null
    }
    const same = slot.shown === slot.job.join()
    if (same && slot.best) return
    if (same && !resting) {
      clearTimeout(slot.later)
      slot.later = setTimeout(() => follow(slot), REST_MS + 10)
      return
    }
    const best = same && resting
    const [width, height] = best ? fullSize(slot, MOST_PIXELS) : sized(slot, MOVING_MS / slot.each, MOST_PIXELS)
    slot.back ??= document.createElement('canvas')
    const run = pool.start(slot.back, slot.job, width, height, best ? 4 : 1, best ? 2 : 0, (ms) => {
      clock(slot, run, ms)
      slot.run = null
      slot.shown = run.job.join()
      slot.best = best
      const { canvas } = slot
      if (canvas.width !== width || canvas.height !== height) Object.assign(canvas, { width, height })
      slot.ctx.drawImage(slot.back, 0, 0)
      follow(slot)
    })
    slot.run = run
    run.best = best
  }

  // Lays out the tiles of a piece made of them.
  const compose = (handle, id, slot) => {
    const now = performance.now()
    const gap = now - slot.composed
    slot.composed = now
    if (gap > 4 && gap < 100) slot.gap += (gap - slot.gap) * 0.05
    if (slot.gap > 24 && slot.wide > LEAST_SHOWN_PIXELS) {
      slot.wide = Math.max(LEAST_SHOWN_PIXELS, slot.wide / 1.7)
      slot.gap = 16
    }
    const { canvas } = slot
    const count = blood.site_layers(handle, id, layers, 5 * MOST_LAYERS) >>> 0
    const list = new Float32Array(blood.memory.buffer, layers, 5 * count)
    const still = slot.list?.length === list.length && slot.list.every((v, i) => v === list[i])
    // However few pixels it takes to keep up while moving, a picture at rest has them all.
    if (!still) slot.crisp = false
    const [width, height] = fullSize(slot, slot.crisp ? MOST_PIXELS : slot.wide)
    const resized = canvas.width !== width || canvas.height !== height
    if (still && !resized && !slot.renewed && !slot.fading) return
    if (resized) Object.assign(canvas, { width, height })
    if (!still && slot.wide < MOST_PIXELS) {
      clearTimeout(slot.later)
      slot.later = setTimeout(() => {
        if (slots.get(id) !== slot) return
        slot.crisp = true
        slot.wide = Math.min(MOST_PIXELS, slot.wide * 1.3) // perhaps it was only a hiccup
        compose(handle, id, slot)
      }, REST_MS)
    }
    slot.list = list.slice()
    slot.renewed = false
    slot.fading = false
    const short = Math.min(width, height)
    const [halfW, halfH] = [width / 2 / short, height / 2 / short]
    slot.fading = show(slot.easel, layout(slot.list, slot.pictures, now, halfW, halfH), now, width, height, halfW, halfH)
    for (const tile of slot.pictures) {
      if (!tile?.old || arrival(now, tile.turned) < 1) continue
      slot.discard(tile.old)
      tile.old = null
    }
    // Tiles go on fading in after everything else has come to rest.
    if (slot.fading) {
      slot.again ??= requestAnimationFrame(() => {
        slot.again = null
        if (slots.get(id) === slot) compose(handle, id, slot)
      })
    }
  }

  const supply = (handle, id, slot) => {
    slot.easel = easel(slot.canvas)
    slot.discard = (picture) => {
      if (!picture) return
      slot.easel.forget(picture)
      picture.close()
    }
    slot.source = {
      claim(patient) {
        const n = blood.site_claim(handle, id, patient, order, TILE_WORDS) >>> 0
        return n ? new Float64Array(blood.memory.buffer, order, n).slice() : null
      },
      finish({ key, picture, news }) {
        const last = slot.pictures[key]
        slot.discard(last?.old)
        const now = performance.now()
        // A better picture of what is on show fades in over the last one, a new tile over wider ones.
        if (last && blood.site_shows(handle, id, key)) {
          slot.pictures[key] = { picture, born: last.born, old: last.picture, turned: now }
        } else {
          slot.discard(last?.picture)
          slot.pictures[key] = { picture, born: now, old: null, turned: -Infinity }
        }
        slot.renewed = true
        blood.site_drawn(handle, id, key, ...news)
        slot.again ??= requestAnimationFrame(() => {
          slot.again = null
          if (slots.get(id) === slot) compose(handle, id, slot)
        })
      },
    }
    pool.supply(slot.source)
  }

  const drop = (slot) => {
    pool?.stop(slot.run)
    clearTimeout(slot.later)
    pool?.cease(slot.source)
    for (const tile of slot.pictures) {
      slot.discard(tile?.picture)
      slot.discard(tile?.old)
    }
    slot.easel?.close()
    slot.canvas.remove()
    if (slot.at) blood.blood_free(slot.at, slot.bytes)
  }

  // Later slots lie over earlier ones, and all of them under the host's own canvases.
  const place = (id, canvas) => {
    const below = Math.max(...[...slots.keys()].filter((key) => key < id))
    if (slots.has(below)) slots.get(below).canvas.after(canvas)
    else surface.prepend(canvas)
  }

  const paint = (handle, id, x, y, w, h, clip) => {
    let slot = slots.get(id)
    const asked = blood.site_job(handle, id, order, JOB_WORDS) >>> 0
    const painted = asked !== 1
    const grid = BigInt.asUintN(64, blood.site_grid(handle, id))
    if (!painted && !grid) return
    if (slot && (slot.w !== w || slot.h !== h || slot.grid !== grid || slot.dpr !== devicePixelRatio)) {
      drop(slot)
      slots.delete(id)
      slot = null
    }
    if (!slot) {
      const canvas = document.createElement('canvas')
      slot = { canvas, ctx: asked === 2 ? null : canvas.getContext('2d'), discard() {}, w, h, grid, dpr: devicePixelRatio, pictures: [], each: 2e-5, wide: MOST_PIXELS, gap: 16 }
      if (!painted) {
        Object.assign(canvas, { width: Number(grid >> 32n), height: Number(grid & 0xffffffffn) })
        slot.bytes = canvas.width * canvas.height * 4
        slot.at = blood.blood_alloc(slot.bytes, 16) >>> 0
      }
      place(id, canvas)
      slots.set(id, slot)
    }
    const [cx, cy, cw, ch] = clip
    const inset = [cy - y, x + w - cx - cw, y + h - cy - ch, cx - x].map((v) => `${Math.max(0, v)}px`)
    const style = `width:${w}px;height:${h}px;transform:translate(${x}px,${y}px);clip-path:inset(${inset.join(' ')})`
    if (slot.style !== style) slot.canvas.style.cssText = slot.style = style
    if (!painted) {
      const n = blood.site_pixels(handle, id, slot.at, slot.bytes) >>> 0
      if (n) slot.ctx.putImageData(new ImageData(new Uint8ClampedArray(blood.memory.buffer, slot.at, n), slot.canvas.width), 0, 0)
      return
    }
    if (asked === 2) {
      if (!slot.source) supply(handle, id, slot)
      pool.next()
      return compose(handle, id, slot)
    }
    if (!asked) return
    const job = new Float64Array(blood.memory.buffer, order, JOB_WORDS).slice()
    if (!slot.job || job.some((v, i) => v !== slot.job[i])) {
      slot.job = job
      slot.changed = performance.now()
    }
    follow(slot)
  }

  // Scrolling and pinching zoom, which the host has no event for.
  const listen = (handle) => {
    const zoom = (octaves, x, y) => {
      const box = surface.getBoundingClientRect()
      const used = blood.site_zoom(handle, octaves, x - box.x, y - box.y)
      if (used && octaves) {
        wake()
        blood.site_zoom(handle, 0, x - box.x, y - box.y) // waking it told it that the pointer left
      }
      return used
    }
    surface.addEventListener('wheel', (event) => {
      const pixels = event.deltaY * [1, 24, 600][event.deltaMode]
      const rate = event.ctrlKey ? 0.012 : 0.0035 // a trackpad's pinch comes as small steps with ctrl
      if (!zoom(Math.max(-1, Math.min(1, -pixels * rate)), event.clientX, event.clientY)) return
      event.preventDefault()
      event.stopImmediatePropagation()
    }, { passive: false, capture: true })
    const fingers = new Map()
    const spread = () => {
      const [a, b] = [...fingers.values()]
      return Math.hypot(a.x - b.x, a.y - b.y)
    }
    // Between one finger and two the point that is held jumps; the picture must not.
    const settle = () => {
      const all = [...fingers.values()]
      if (all.length === 1) zoom(0, all[0].x, all[0].y)
      if (all.length === 2) zoom(0, (all[0].x + all[1].x) / 2, (all[0].y + all[1].y) / 2)
    }
    surface.addEventListener('pointerdown', (event) => {
      if (event.pointerType !== 'touch') return
      fingers.set(event.pointerId, { x: event.clientX, y: event.clientY })
      if (fingers.size === 2) settle()
    }, true)
    surface.addEventListener('pointermove', (event) => {
      if (!fingers.has(event.pointerId)) return
      const before = fingers.size === 2 && spread()
      fingers.set(event.pointerId, { x: event.clientX, y: event.clientY })
      if (fingers.size !== 2) return
      const [a, b] = [...fingers.values()]
      if (zoom(Math.log2(spread() / Math.max(1, before)), (a.x + b.x) / 2, (a.y + b.y) / 2)) event.stopImmediatePropagation()
    }, true)
    for (const type of ['pointerup', 'pointercancel']) window.addEventListener(type, (event) => fingers.delete(event.pointerId) && settle(), true)
  }
  // The host sleeps while nothing moves; any event it listens for starts it again.
  const wake = () => surface.dispatchEvent(new PointerEvent('pointerleave'))

  // The map's view is kept in the address, so a view can be returned to, and sent to someone.
  let back = null
  let noted = 0
  const keepPlace = (handle) => {
    if (back) {
      new Float64Array(blood.memory.buffer, order, back.length).set(back)
      if (blood.site_go(handle, 0, order, back.length)) {
        back = null
        wake()
      }
      return
    }
    const now = performance.now()
    if (now - noted < 400) return
    noted = now
    const n = blood.site_spot(handle, 0, order, TILE_WORDS) >>> 0
    const hash = n ? spotOut(new Float64Array(blood.memory.buffer, order, n)) : ''
    if (hash && hash !== location.hash) history.replaceState(null, '', hash)
  }

  exports.open_surface = (...args) => {
    const handle = blood.open_surface(...args)
    const name = give(page)
    const body = give(text)
    path = blood.blood_alloc(PATH_BYTES, 16) >>> 0
    portals = blood.blood_alloc(PORTAL_BYTES * 16, 16) >>> 0
    layers = blood.blood_alloc(20 * MOST_LAYERS, 16) >>> 0
    order = blood.blood_alloc(8 * TILE_WORDS, 16) >>> 0
    if (page.startsWith('lab')) {
      pool = painters(module)
      listen(handle)
    }
    blood.site_show(handle, ...name, ...body, devicePixelRatio, characterWidth())
    back = page === 'lab/mandelbrot' ? spotIn(location.hash) : null
    return handle
  }

  exports.step_surface = (handle, ...args) => {
    const ok = blood.step_surface(handle, ...args)
    const shown = new Set()
    const count = blood.read_surface_surfaces(handle, portals, 16) >>> 0
    for (let i = 0; i < count; i++) {
      const at = portals + i * PORTAL_BYTES
      const [id, flags] = new Uint32Array(blood.memory.buffer, at, 2)
      const [x, y, w, h, , , , , ...clip] = new Float32Array(blood.memory.buffer, at + 8, 12)
      if (!(flags & 1)) continue
      shown.add(id)
      paint(handle, id, x, y, w, h, clip)
    }
    for (const [id, { canvas }] of slots) canvas.hidden = !shown.has(id)
    const n = blood.site_leaving(handle, path, PATH_BYTES) >>> 0
    if (n) location.href = new TextDecoder().decode(new Uint8Array(blood.memory.buffer, path, n))
    surface.style.cursor = blood.site_pointing(handle) ? 'pointer' : 'default'
    if (page === 'lab/mandelbrot') keepPlace(handle)
    return ok
  }
  return exports
}

if (!old) {
  const text = await readSource()
  const instantiate = WebAssembly.instantiate
  WebAssembly.instantiate = async (bytes, imports) => {
    WebAssembly.instantiate = instantiate
    const { module, instance } = await instantiate.call(WebAssembly, bytes, imports)
    return { module, instance: { exports: connect(instance.exports, module, text) } }
  }
  surface.hidden = false
  // The words under the canvas stay for screen readers; the keyboard goes to the app's controls.
  for (const link of document.querySelectorAll('main a')) link.tabIndex = -1
  await import('/host.js') // it starts itself
}
