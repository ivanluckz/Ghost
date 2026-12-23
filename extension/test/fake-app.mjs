// A stand-in for the PC app (its bridge is pc-app/src/main/tools/browser-bridge.js): gives the extension commands, keeps
// what it is sent, and refuses a wrong token as the real one does.
import http from 'node:http'
import { once } from 'node:events'

/**
 * → { port, token, page, tasks, command, restart, close }. tasks: what came to /task. page: what /ping says about it.
 * command(cmd, args) → what the extension answers, or { error }.
 */
export async function fakeApp(token) {
  const app = { token, page: undefined, tasks: [] }
  const jobs = []
  const open = new Map() // id of a job → where its answer goes
  let poll = null // the request that waits for one
  const give = () => {
    if (!poll || !jobs.length) return
    poll.end(JSON.stringify(jobs.shift()))
    poll = null
  }
  const server = http.createServer(async (q, r) => {
    const url = new URL(q.url, 'http://app')
    const body = String(Buffer.concat(await q.toArray()))
    const answer = (j, status = 200) => r.writeHead(status, { 'content-type': 'application/json' }).end(JSON.stringify(j))
    if (url.searchParams.get('token') !== app.token) return answer({}, 403)
    if (url.pathname === '/ping') return answer({ ok: true, page: app.page })
    if (url.pathname === '/chat') return url.searchParams.get('since') === '1' || answer({ seq: 1, mirroring: true, messages: [] }) // nothing new: it waits
    if (url.pathname === '/poll') {
      poll = r
      r.on('close', () => poll === r && (poll = null))
      return give()
    }
    if (url.pathname === '/task') app.tasks.push(JSON.parse(body))
    if (url.pathname === '/result') {
      const { id, ok, data, error } = JSON.parse(body)
      open.get(id)(ok ? data : { error })
    }
    answer({ ok: true })
  }).listen(0, '127.0.0.1')
  await once(server, 'listening')
  app.port = server.address().port
  app.command = (cmd, args = {}) => new Promise((resolve) => {
    const id = crypto.randomUUID()
    open.set(id, resolve)
    jobs.push({ id, cmd, args })
    give()
  })
  /** It starts again, with another token. */
  app.restart = (token) => {
    app.token = token
    server.closeAllConnections()
  }
  app.close = () => {
    server.close()
    server.closeAllConnections()
  }
  return app
}
