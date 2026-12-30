// Drives two builds of the home page with one fake clock and one scripted drag, then compares
// their canvases. Port-time only: delete it once the Scala site is gone.
//   node tools/parity.mjs <reference url> <candidate url>
import { createRequire } from 'node:module'
const { chromium } = createRequire(process.cwd() + '/')(process.env.PLAYWRIGHT ?? 'playwright')

const [reference, candidate] = process.argv.slice(2)
const CHANNEL_TOLERANCE = 8
const MAX_DIFFERENT = 0.001
const MIN_LIT = 0.005

function fakeClock() {
  let now = 1000
  let queue = new Map()
  let id = 0
  performance.now = () => now
  window.requestAnimationFrame = (f) => (queue.set(++id, f), id)
  window.cancelAnimationFrame = (n) => queue.delete(n)
  window.__ready = () => queue.size > 0
  window.__run = (frames) => {
    for (let i = 0; i < frames; i++) {
      now += 1000 / 60
      const due = queue
      queue = new Map()
      for (const f of due.values()) f(now)
    }
  }
  window.__pointer = (type, clientX, clientY) =>
    window.dispatchEvent(new PointerEvent(type, { clientX, clientY }))
  window.__pixels = () => {
    const c = document.getElementById('bg-canvas')
    const { data } = c.getContext('2d').getImageData(0, 0, c.width, c.height)
    let s = ''
    for (let i = 0; i < data.length; i += 32768) s += String.fromCharCode(...data.subarray(i, i + 32768))
    return btoa(s)
  }
}

const SCRIPT = [
  ['first second', () => __run(60)],
  ['full trail', () => __run(600)],
  ['mid drag', () => {
    __pointer('pointermove', 500, 300)
    __pointer('pointerdown', 500, 300)
    for (let i = 1; i <= 12; i++) { __pointer('pointermove', 500 + 18 * i, 300 + 7 * i); __run(1) }
  }],
  ['spinning', () => { __pointer('pointerup', 716, 384); __run(45) }],
  ['held still', () => { __pointer('pointerdown', 700, 500); __run(5); __pointer('pointerup', 700, 500); __run(5) }],
  ['back home', () => __run(1200)],
]

async function record(browser, url) {
  const page = await browser.newPage({ viewport: { width: 1280, height: 800 } })
  const errors = []
  page.on('pageerror', (e) => errors.push(e.message))
  page.on('response', (r) => { if (r.status() >= 400) errors.push(`${r.status()} ${r.url()}`) })
  await page.addInitScript(fakeClock)
  await page.goto(url)
  await page.waitForFunction(() => __ready(), null, { polling: 50, timeout: 15000 })
  const frames = []
  for (const [, act] of SCRIPT) {
    await page.evaluate(act)
    frames.push(Buffer.from(await page.evaluate(() => __pixels()), 'base64'))
  }
  if (errors.length) throw Error(`${url}: ${errors.join('; ')}`)
  return frames
}

const browser = await chromium.launch(process.env.CI ? { channel: 'chrome' } : {})
const [a, b] = await Promise.all([record(browser, reference), record(browser, candidate)])
await browser.close()

let failed = false
SCRIPT.forEach(([name], n) => {
  const [p, q] = [a[n], b[n]]
  let different = p.length === q.length ? 0 : Infinity
  let lit = 0
  let worst = 0
  for (let i = 0; i < q.length; i += 4) {
    const d = Math.max(Math.abs(p[i] - q[i]), Math.abs(p[i + 1] - q[i + 1]), Math.abs(p[i + 2] - q[i + 2]))
    if (d > CHANNEL_TOLERANCE) different++
    if (d > worst) worst = d
    if (q[i + 2] > 0x0a + 4) lit++
  }
  const share = different / (q.length / 4)
  const litShare = lit / (q.length / 4)
  const ok = share <= MAX_DIFFERENT && litShare >= MIN_LIT
  failed ||= !ok
  console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}: ${(share * 100).toFixed(3)}% differ, worst ${worst}, ${(litShare * 100).toFixed(1)}% lit`)
})
process.exit(failed ? 1 : 0)
