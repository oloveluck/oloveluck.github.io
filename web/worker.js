// HTTP for the MCP server. The server itself is `agent/`, written in Blood. This hands it each
// message with what the site has published, so a change to the site reaches agents by itself.
import module from './mcp.wasm'

const SITE = 'https://oloveluck.github.io'
const FRESH_MS = 5 * 60 * 1000
const MAX_MESSAGE = 64 * 1024
const HEADERS = {
  'access-control-allow-origin': '*',
  'access-control-allow-methods': 'POST, OPTIONS',
  'access-control-allow-headers': 'content-type, accept, mcp-protocol-version, mcp-session-id, mcp-method, mcp-name',
}

const utf8 = new TextEncoder()
let ready = null
let readAt = 0

async function read(url) {
  const response = await fetch(url)
  if (!response.ok) throw Error(`${url}: ${response.status}`)
  return response.text()
}

// A fresh module holding the profile and every essay it links to.
async function open() {
  const profile = await read(`${SITE}/llms.txt`)
  const links = [...new Set(profile.match(/https:\/\/oloveluck\.github\.io\/opinions\/[\w-]+\.md/g) ?? [])]
  const essays = await Promise.all(links.map(read))
  const { exports: blood } = await WebAssembly.instantiate(module, {})
  blood.__wasm_call_ctors?.()
  const give = (...strings) => strings.flatMap((string) => {
    const bytes = utf8.encode(string)
    const at = blood.blood_alloc(Math.max(1, bytes.length), 16) >>> 0
    new Uint8Array(blood.memory.buffer, at, bytes.length).set(bytes)
    return [at, bytes.length]
  })
  const free = (spans) => { for (let i = 0; i < spans.length; i += 2) blood.blood_free(spans[i], Math.max(1, spans[i + 1])) }
  const handle = blood.agent_open(...give(profile))
  links.forEach((link, i) => blood.agent_add(handle, ...give(link, essays[i])))

  return (message, version) => {
    const spans = give(message, version)
    const packed = BigInt.asUintN(64, blood.agent_answer(handle, ...spans))
    free(spans)
    const status = Number(packed >> 32n)
    const length = Number(packed & 0xffffffffn)
    const at = blood.blood_alloc(Math.max(1, length), 16) >>> 0
    blood.agent_read(handle, at, length)
    const body = new TextDecoder().decode(new Uint8Array(blood.memory.buffer, at, length))
    free([at, length])
    return { status, body }
  }
}

async function server() {
  if (ready && Date.now() - readAt < FRESH_MS) return ready
  try {
    ready = await open()
    readAt = Date.now()
  } catch (error) {
    if (!ready) throw error // an older copy beats none
  }
  return ready
}

const json = (status, body) => new Response(body || null, { status, headers: body ? { ...HEADERS, 'content-type': 'application/json' } : HEADERS })
const refuse = (status, code, message) => json(status, JSON.stringify({ jsonrpc: '2.0', error: { code, message } }))

export default {
  async fetch(request) {
    if (new URL(request.url).pathname !== '/mcp') return new Response(`Owen Loveluck's MCP server is at /mcp. About Owen: ${SITE}/llms.txt\n`, { status: 404 })
    if (request.method === 'OPTIONS') return new Response(null, { status: 204, headers: HEADERS })
    if (request.method !== 'POST') return new Response('This MCP server takes POST.\n', { status: 405, headers: { ...HEADERS, allow: 'POST, OPTIONS' } })
    if (Number(request.headers.get('content-length')) > MAX_MESSAGE) return refuse(413, -32600, 'Message too large')
    const message = await request.text()
    if (message.length > MAX_MESSAGE) return refuse(413, -32600, 'Message too large')
    try {
      const answer = await server()
      const { status, body } = answer(message, request.headers.get('mcp-protocol-version') ?? '')
      return json(status, body)
    } catch (error) {
      console.error(error)
      ready = null // a trapped module cannot be used again
      return refuse(503, -32603, 'Temporarily unavailable')
    }
  },
}
