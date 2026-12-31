// Lays out square pictures so that no edge between them shows. Everything here is decided by the
// tiles there are, the time and the view; `easel` only puts the outcome on a canvas.

const ARRIVAL_MS = 450 // for a tile to come in
const APRON = 2 // extra pixels around a tile's 256, for smooth sampling at its edges

// How far in something is that began to arrive at `since`, from 0 to 1.
export const arrival = (now, since) => {
  const t = Math.min(1, Math.max(0, (now - since) / ARRIVAL_MS))
  return t * t * (3 - 2 * t)
}

// The tiles of one level with how visible each is at its four corners: as much as the least of the
// tiles that meet there. So neighbors always agree along the edge between them, and a tile thins
// out towards one that is missing instead of ending there.
const blend = ({ size, x, y, alpha, tiles }, now, halfW, halfH) => {
  const slack = 1 / 500
  // The cells the view touches.
  const [left, right] = [Math.floor((-halfW - x) / size + slack), Math.ceil((halfW - x) / size - slack)]
  const [top, bottom] = [Math.floor((-halfH - y) / size + slack), Math.ceil((halfH - y) / size - slack)]
  const [columns, rows] = [right - left, bottom - top]
  const ages = new Map(tiles.map(({ column, row, tile }) => [row * 4096 + column, arrival(now, tile.born)]))
  const age = (c, r) => ages.get(r * 4096 + c) ?? (c < left || c >= right || r < top || r >= bottom ? 1 : 0)
  const corner = (c, r) => Math.min(age(c - 1, r - 1), age(c, r - 1), age(c - 1, r), age(c, r))
  const quads = tiles.map(({ column, row, tile }) => ({
    tile, alpha, size, left: x + column * size, top: y + row * size, right: x + (column + 1) * size, bottom: y + (row + 1) * size,
    corners: [corner(column, row), corner(column + 1, row), corner(column, row + 1), corner(column + 1, row + 1)],
  }))
  return { quads, full: tiles.length >= columns * rows && quads.every((q) => Math.min(...q.corners) === 1) }
}

// What to draw, in order, for a list of (key, size, left, top, alpha), widest first, in a view that
// reaches `halfW` and `halfH` from the middle. Whatever lies under a full level is left out.
export const layout = (list, pictures, now, halfW, halfH) => {
  const levels = new Map()
  for (let i = 0; i < list.length; i += 5) {
    const [key, size, left, top, alpha] = list.subarray(i, i + 5)
    const tile = pictures[key]
    if (!tile) continue
    if (!levels.has(size)) levels.set(size, { size, x: left, y: top, alpha, tiles: [] })
    const level = levels.get(size)
    level.tiles.push({ tile, column: Math.round((left - level.x) / size), row: Math.round((top - level.y) / size) })
  }
  const blended = [...levels.values()].map((level) => blend(level, now, halfW, halfH))
  const base = Math.max(0, blended.map((l) => l.full).lastIndexOf(true))
  return blended.slice(base).flatMap((l) => l.quads).filter((q) => Math.max(...q.corners) > 0)
}

const VERTEX = `#version 300 es
uniform vec4 box;
out vec2 at;
void main() {
  at = vec2(gl_VertexID & 1, gl_VertexID >> 1);
  gl_Position = vec4(mix(box.xy, box.zw, at), 0, 1);
}`
const FRAGMENT = `#version 300 es
precision highp float;
uniform sampler2D picture;
uniform vec4 corners;
uniform float strength;
in vec2 at;
out vec4 color;
void main() {
  float seen = strength * mix(mix(corners.x, corners.y, at.x), mix(corners.z, corners.w, at.x), at.y);
  color = vec4(texture(picture, (at * 256.0 + ${APRON}.0) / ${256 + 2 * APRON}.0).rgb * seen, seen);
}`

const onCard = (canvas) => {
  const gl = canvas.getContext('webgl2', { antialias: false, depth: false, preserveDrawingBuffer: true })
  if (!gl) return null
  let textures, at
  const begin = () => {
    textures = new Map()
    const program = gl.createProgram()
    for (const [kind, source] of [[gl.VERTEX_SHADER, VERTEX], [gl.FRAGMENT_SHADER, FRAGMENT]]) {
      const shader = gl.createShader(kind)
      gl.shaderSource(shader, source)
      gl.compileShader(shader)
      gl.attachShader(program, shader)
    }
    gl.linkProgram(program)
    gl.useProgram(program)
    at = Object.fromEntries(['box', 'corners', 'strength'].map((name) => [name, gl.getUniformLocation(program, name)]))
    gl.enable(gl.BLEND)
    gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA)
  }
  begin()
  // The card can lose everything it holds, as when a computer sleeps.
  canvas.addEventListener('webglcontextlost', (event) => event.preventDefault())
  canvas.addEventListener('webglcontextrestored', begin)
  const bind = (picture) => {
    if (textures.has(picture)) return gl.bindTexture(gl.TEXTURE_2D, textures.get(picture))
    const texture = gl.createTexture()
    textures.set(picture, texture)
    gl.bindTexture(gl.TEXTURE_2D, texture)
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, picture)
    for (const [name, value] of [['MIN_FILTER', 'LINEAR'], ['MAG_FILTER', 'LINEAR'], ['WRAP_S', 'CLAMP_TO_EDGE'], ['WRAP_T', 'CLAMP_TO_EDGE']]) {
      gl.texParameteri(gl.TEXTURE_2D, gl[`TEXTURE_${name}`], gl[value])
    }
  }
  return {
    begin(width, height) {
      gl.viewport(0, 0, width, height)
      gl.clear(gl.COLOR_BUFFER_BIT)
    },
    draw(picture, { left, top, right, bottom, corners }, strength, halfW, halfH) {
      bind(picture)
      gl.uniform4f(at.box, left / halfW, -top / halfH, right / halfW, -bottom / halfH)
      gl.uniform4f(at.corners, ...corners)
      gl.uniform1f(at.strength, strength)
      gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4)
    },
    forget(picture) {
      gl.deleteTexture(textures.get(picture) ?? null)
      textures.delete(picture)
    },
    close() {
      gl.getExtension('WEBGL_lose_context')?.loseContext()
    },
  }
}

// Without a card a tile is as visible all over as at its best corner.
const onPaper = (canvas) => {
  const ctx = canvas.getContext('2d')
  return {
    begin: (width, height) => ctx.clearRect(0, 0, width, height),
    draw(picture, { left, top, size, corners }, strength, halfW, halfH) {
      const [scale, apron] = [canvas.width / 2 / halfW, (size * APRON) / 256]
      const wide = (size + 2 * apron) * scale
      ctx.globalAlpha = strength * Math.max(...corners)
      ctx.drawImage(picture, (left + halfW - apron) * scale, (top + halfH - apron) * scale, wide, wide)
    },
    forget() {},
    close() {},
  }
}

// Whether there is a real graphics card. An imitated one is slower than none.
const carded = (() => {
  const gl = document.createElement('canvas').getContext('webgl2', { failIfMajorPerformanceCaveat: true })
  if (!gl) return false
  const named = gl.getExtension('WEBGL_debug_renderer_info')
  const name = gl.getParameter(named ? named.UNMASKED_RENDERER_WEBGL : gl.RENDERER)
  gl.getExtension('WEBGL_lose_context')?.loseContext()
  return !/swiftshader|llvmpipe|softpipe|software|basic render/i.test(name)
})()

export const easel = (canvas) => (carded && onCard(canvas)) || onPaper(canvas)

// Puts a layout on a canvas. Returns whether anything is still on its way in.
export const show = (easel, quads, now, width, height, halfW, halfH) => {
  easel.begin(width, height)
  for (const quad of quads) {
    const { picture, old, turned } = quad.tile
    if (old) easel.draw(old, quad, quad.alpha, halfW, halfH)
    easel.draw(picture, quad, quad.alpha * (old ? arrival(now, turned) : 1), halfW, halfH)
  }
  return quads.some(({ tile }) => tile.old || arrival(now, tile.born) < 1)
}
