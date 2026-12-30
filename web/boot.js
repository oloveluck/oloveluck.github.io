// Starts the Blood app. The interface is `app/`, drawn by Blood's own browser host (host.js and
// its siblings, copied from the Blood release). A wasm module cannot reach the page by itself, so
// this file hands it the page's name and text, follows the links it reports, and puts the pixels
// of the lab's fractals under its canvas.

const old = location.hash.match(/^#\/(opinions|lab)(?:\/([\w-]+))?/) // the first site's addresses
if (old) location.replace(`/${old[1]}/${old[2] ? `${old[2]}/` : ''}`)

const MOST_LAYERS = 8
const PORTAL_BYTES = 64
const PATH_BYTES = 2048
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

// The host starts the module itself, so its exports are wrapped as they are handed over.
function connect(blood, text) {
  const exports = { ...blood }
  const slots = new Map()
  let path = 0
  let portals = 0
  let layers = 0

  const give = (string) => {
    const bytes = utf8.encode(string)
    const at = blood.blood_alloc(Math.max(1, bytes.length), 16) >>> 0
    new Uint8Array(blood.memory.buffer, at, bytes.length).set(bytes)
    return [at, bytes.length]
  }

  const paint = (handle, id, x, y, w, h, clip, frame) => {
    let slot = slots.get(id)
    const grid = BigInt.asUintN(64, blood.site_grid(handle, id))
    if (!grid) return
    const width = Number(grid >> 32n)
    const height = Number(grid & 0xffffffffn)
    if (!slot || slot.canvas.width !== width || slot.canvas.height !== height) {
      if (slot) {
        slot.canvas.remove()
        blood.blood_free(slot.at, slot.bytes)
      }
      const canvas = Object.assign(document.createElement('canvas'), { width, height })
      const bytes = width * height * 4
      slot = { canvas, bytes, at: blood.blood_alloc(bytes, 16) >>> 0, ctx: canvas.getContext('2d'), pictures: [] }
      slots.set(id, slot)
      // Later slots lie over earlier ones, and all of them under the host's own canvases.
      const below = Math.max(...[...slots.keys()].filter((key) => key < id))
      if (slots.has(below)) slots.get(below).canvas.after(canvas)
      else surface.prepend(canvas)
    }
    const [cx, cy, cw, ch] = clip
    const inset = [cy - y, x + w - cx - cw, y + h - cy - ch, cx - x].map((v) => `${Math.max(0, v)}px`)
    slot.canvas.style.cssText = `width:${w}px;height:${h}px;transform:translate(${x}px,${y}px);clip-path:inset(${inset.join(' ')})`
    const n = blood.site_pixels(handle, id, slot.at, slot.bytes) >>> 0
    const picture = n && new ImageData(new Uint8ClampedArray(blood.memory.buffer, slot.at, n), width, height)
    const count = blood.site_layers(handle, id, layers, 5 * MOST_LAYERS) >>> 0
    if (!count) {
      if (n) slot.ctx.putImageData(picture, 0, 0)
      return
    }
    if (!n && !frame && slot.laid) return // a pointer event between frames moves none of them
    slot.laid = true
    // A piece that makes several pictures keeps each on a canvas of its own and lays them out.
    if (n) {
      const key = blood.site_picture(handle, id)
      slot.pictures[key] ??= Object.assign(document.createElement('canvas'), { width, height })
      slot.pictures[key].getContext('2d').putImageData(picture, 0, 0)
    }
    slot.ctx.imageSmoothingQuality = 'medium'
    const list = new Float32Array(blood.memory.buffer, layers, 5 * count)
    for (let i = 0; i < count; i++) {
      const [key, scale, dx, dy, alpha] = list.subarray(5 * i, 5 * i + 5)
      if (!slot.pictures[key]) continue
      slot.ctx.globalAlpha = alpha
      slot.ctx.drawImage(slot.pictures[key], width / 2 + dx - (width * scale) / 2, height / 2 + dy - (height * scale) / 2, width * scale, height * scale)
    }
    slot.ctx.globalAlpha = 1
  }

  exports.open_surface = (...args) => {
    const handle = blood.open_surface(...args)
    const name = give(page)
    const body = give(text)
    path = blood.blood_alloc(PATH_BYTES, 16) >>> 0
    portals = blood.blood_alloc(PORTAL_BYTES * 16, 16) >>> 0
    layers = blood.blood_alloc(20 * MOST_LAYERS, 16) >>> 0
    blood.site_show(handle, ...name, ...body, devicePixelRatio, characterWidth())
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
      paint(handle, id, x, y, w, h, clip, args[1] === 0)
    }
    for (const [id, { canvas }] of slots) canvas.hidden = !shown.has(id)
    const n = blood.site_leaving(handle, path, PATH_BYTES) >>> 0
    if (n) location.href = new TextDecoder().decode(new Uint8Array(blood.memory.buffer, path, n))
    surface.style.cursor = blood.site_pointing(handle) ? 'pointer' : 'default'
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
    return { module, instance: { exports: connect(instance.exports, text) } }
  }
  surface.hidden = false
  // The words under the canvas stay for screen readers; the keyboard goes to the app's controls.
  for (const link of document.querySelectorAll('main a')) link.tabIndex = -1
  await import('/host.js') // it starts itself
}
