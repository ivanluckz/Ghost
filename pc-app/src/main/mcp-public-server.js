/**
 * Ghost-Prime Public MCP Server (HTTP SSE transport)
 * Exposes Ghost-Prime's tools to external MCP clients (e.g. Claude Code).
 * Port: GHOST_MCP_PORT env var, default 3749.
 * Does NOT conflict with the browser bridge (port 8731) or Claude Code's own MCP servers.
 *
 * Connect from Claude Code by adding to ~/.claude/settings.json:
 *   "mcpServers": { "ghost-prime": { "type": "sse", "url": "http://localhost:3749/sse" } }
 */

import http from 'node:http'
import { executeTool, getToolSpecs } from './tools/index.js'
import { refLabel } from './tools/browser.js'
import { confirmGate } from './agent/confirm-gate.js'
import { markOutside } from './agent/outside.js'
import { RULE } from './agent/untrusted.js'

let server = null
// Track open SSE connections: id -> { res, run }. `run` remembers text from outside, as in the app's own runs.
const clients = new Map()
let clientSeq = 0

function sendSse(res, event, data) {
  try {
    res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`)
  } catch {}
}

// Handle one JSON-RPC 2.0 request and return the response object.
async function handleRpc(req, run) {
  const { id, method, params } = req
  const ok = (result) => ({ jsonrpc: '2.0', id, result })
  const err = (code, message) => ({ jsonrpc: '2.0', id, error: { code, message } })

  if (method === 'initialize') {
    return ok({
      protocolVersion: '2024-11-05',
      capabilities: { tools: {} },
      serverInfo: { name: 'ghost-prime', version: '1.0.0' },
      instructions: RULE
    })
  }

  if (method === 'notifications/initialized' || method === 'initialized') {
    return null // no response for notifications
  }

  if (method === 'tools/list') {
    const specs = getToolSpecs()
    const tools = specs.map((spec) => ({
      name: spec.function.name,
      description: spec.function.description,
      inputSchema: spec.function.parameters || { type: 'object', properties: {} }
    }))
    return ok({ tools })
  }

  if (method === 'tools/call') {
    const { name, arguments: args } = params || {}
    if (!name) return err(-32602, 'Missing tool name')
    try {
      // Outside callers get the same "Are you sure?" card in the window as the app's own brains.
      const refused = await confirmGate(name, args || {}, { mode: 'auto', lookupRef: refLabel, run })
      if (refused) return ok({ content: [{ type: 'text', text: refused }], isError: true })
      const result = await executeTool(name, args || {})
      const content = []
      if (result.image) {
        content.push({ type: 'image', data: result.image.replace(/^data:[^;]+;base64,/, ''), mimeType: 'image/png' })
      }
      content.push({ type: 'text', text: markOutside(run, name, args, String(result.output ?? ''), result.isError) })
      return ok({ content, isError: !!result.isError })
    } catch (e) {
      return ok({ content: [{ type: 'text', text: String(e?.message || e) }], isError: true })
    }
  }

  if (method === 'ping') return ok({})

  return err(-32601, `Method not found: ${method}`)
}

/** True for requests from a local MCP client: no Origin header, and Host is this machine on this port. */
export function localRequest(req, port) {
  if (req.headers.origin) return false
  const host = String(req.headers.host || '').toLowerCase()
  return host === `127.0.0.1:${port}` || host === `localhost:${port}` || host === `[::1]:${port}`
}

export function startMcpServer() {
  const port = parseInt(process.env.GHOST_MCP_PORT || '3749', 10)

  server = http.createServer(async (req, res) => {
    // Local MCP clients only (Claude Code and the like send no Origin). Any request a web page makes
    // carries an Origin, and a Host other than this machine means DNS rebinding: refuse both, with no
    // CORS headers, so no page can call the tools behind this server.
    if (!localRequest(req, port)) { res.writeHead(403); res.end('Forbidden'); return }
    if (req.method === 'OPTIONS') { res.writeHead(403); res.end(); return }

    // SSE endpoint: client connects and subscribes
    if (req.method === 'GET' && req.url === '/sse') {
      const id = ++clientSeq
      res.writeHead(200, {
        'Content-Type': 'text/event-stream',
        'Cache-Control': 'no-cache',
        'Connection': 'keep-alive'
      })
      res.write('\n') // flush headers
      // Tell the client where to POST messages
      // The endpoint event carries the bare URI, not JSON: MCP clients resolve event.data as a URL,
      // so a quoted string became /%22/message… and every request after the handshake failed.
      res.write(`event: endpoint\ndata: /message?clientId=${id}\n\n`)
      clients.set(id, { res, run: {} })
      req.on('close', () => clients.delete(id))
      // Keep-alive ping every 15s
      const ping = setInterval(() => {
        try { res.write(': ping\n\n') } catch { clearInterval(ping); clients.delete(id) }
      }, 15000)
      req.on('close', () => clearInterval(ping))
      return
    }

    // Message endpoint: client POSTs JSON-RPC here
    if (req.method === 'POST' && req.url?.startsWith('/message')) {
      const clientIdStr = new URL(req.url, `http://localhost`).searchParams.get('clientId')
      const clientId = Number(clientIdStr)
      const client = clients.get(clientId)
      if (!client) { res.writeHead(404); res.end('Unknown session: connect to /sse first'); return }
      if (!/^application\/json\b/i.test(req.headers['content-type'] || '')) { res.writeHead(415); res.end('Send application/json'); return }

      let body = ''
      for await (const chunk of req) { body += chunk; if (body.length > 4_000_000) { res.writeHead(413); res.end('Too large'); return } }
      let rpc
      try { rpc = JSON.parse(body) } catch { res.writeHead(400); res.end('Bad JSON'); return }
      res.writeHead(202); res.end()

      const response = await handleRpc(rpc, client.run)
      if (response) sendSse(client.res, 'message', response)
      return
    }

    // Health check
    if (req.method === 'GET' && req.url === '/health') {
      res.writeHead(200, { 'Content-Type': 'application/json' })
      res.end(JSON.stringify({ status: 'ok', server: 'ghost-prime-mcp', port }))
      return
    }

    res.writeHead(404); res.end('Not found')
  })

  server.listen(port, '127.0.0.1', () => {
    console.log(`[ghost-mcp] MCP server listening on http://127.0.0.1:${port}/sse`)
  })

  server.on('error', (e) => {
    if (e.code === 'EADDRINUSE') console.warn(`[ghost-mcp] Port ${port} in use — MCP server not started`)
    else console.error('[ghost-mcp]', e)
  })

  return server
}

export function stopMcpServer() {
  if (server) { server.close(); server = null }
}
