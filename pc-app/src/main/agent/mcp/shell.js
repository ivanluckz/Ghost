// Claude brain: the shell tools, as an in-process SDK MCP server (moved out of provider.js).
import * as shell from '../../tools/shell-sessions.js'
import { getActiveClaudeSignal, guardTool } from '../claude-guard.js'

// Our live multi-session terminals (node-pty), exposed to the agent as an in-process SDK MCP server.
export const SHELL_SERVER = 'ghost-shell'

export const SHELL_TOOL_NAMES = ['shell_run', 'shell_open', 'shell_read', 'shell_list', 'shell_kill'].map(
  (n) => `mcp__${SHELL_SERVER}__${n}`
)

// ---------------------------------------------------------------------------
// Shell MCP server — live, persistent, multi-session terminals (node-pty) the
// user can watch and type into. Replaces the built-in Bash tool.
// ---------------------------------------------------------------------------
let shellMcpServer = null
export async function getShellMcpServer() {
  if (shellMcpServer) return shellMcpServer
  const { createSdkMcpServer, tool: sdkTool } = await import('@anthropic-ai/claude-agent-sdk')
  const tool = guardTool(sdkTool)
  const { z } = await import('zod')

  shellMcpServer = createSdkMcpServer({
    name: SHELL_SERVER,
    version: '1.0.0',
    alwaysLoad: true,
    tools: [
      tool(
        'shell_run',
        'Run a command in a LIVE terminal the user can see (and type into). The terminal is ' +
          'PERSISTENT: working directory, environment variables, and background jobs survive between ' +
          'calls. By default it runs in your main terminal and waits for the command to finish, ' +
          'returning its output and exit code. Pass { terminal } (an id from shell_list) to target a ' +
          'specific terminal, or { background: true } for long-running/never-exiting processes (dev ' +
          'servers, watchers, tail -f) so it starts and returns immediately instead of blocking — then ' +
          'check its output later with shell_read. Prefer one focused command per call over giant ' +
          'chained one-liners so the live output stays readable.',
        { command: z.string(), terminal: z.string().optional(), background: z.boolean().optional() },
        async ({ command, terminal, background }) => {
          const r = await shell.runForAgent({ id: terminal, command, background: !!background, signal: getActiveClaudeSignal() })
          const head = r.background
            ? `[${r.name} · ${r.sessionId}] background — started`
            : `[${r.name} · ${r.sessionId}] exit ${r.exitCode ?? '?'}${r.timedOut ? ' (timed out)' : r.stopped ? ' (stopped)' : ''}`
          return { content: [{ type: 'text', text: `${head}\n${r.output || '(no output)'}` }] }
        }
      ),
      tool(
        'shell_open',
        'Open a NEW terminal and return its id. Use when you want a separate shell — e.g. one ' +
          'terminal dedicated to a running server and another for everyday commands. Optional ' +
          '{ name } to label it and { cwd } to start in a directory.',
        { name: z.string().optional(), cwd: z.string().optional() },
        async ({ name, cwd }) => {
          const r = await shell.createSession({ name, cwd, agent: true })
          return { content: [{ type: 'text', text: `Opened ${r.name} (${r.id}) in ${r.cwd}` }] }
        }
      ),
      tool(
        'shell_read',
        "Read a terminal's most recent output — use this to check on a background process (a dev " +
          "server's logs, a long build) WITHOUT running a new command. Pass { terminal } (its id).",
        { terminal: z.string(), maxBytes: z.number().optional() },
        async ({ terminal, maxBytes }) => {
          const r = shell.readSession({ id: terminal, maxBytes })
          if (r.error) return { content: [{ type: 'text', text: r.error }] }
          const tag = r.alive ? '' : ` (exited${r.lastExit != null ? ` code ${r.lastExit}` : ''})`
          return {
            content: [{ type: 'text', text: `[${r.name} · ${terminal}]${tag}\n${r.output || '(no output yet)'}` }]
          }
        }
      ),
      tool(
        'shell_list',
        'List all open terminals with their ids, names, and whether each is idle, running a command, ' +
          'or exited. Use it to see what you have running and pick one to target or close.',
        {},
        async () => {
          const rows = shell.listSessions()
          const stateOf = (s) =>
            s.alive ? (s.busy ? 'running a command' : 'idle') : `exited${s.lastExit != null ? ` (code ${s.lastExit})` : ''}`
          const text = rows.length
            ? rows.map((s) => `- ${s.id} "${s.name}" — ${stateOf(s)} · ${s.cwd}`).join('\n')
            : 'No terminals open yet — shell_run will open one automatically.'
          return { content: [{ type: 'text', text }] }
        }
      ),
      tool(
        'shell_kill',
        'Close a terminal and stop whatever is running in it. Pass { terminal } (its id). Clean up ' +
          'terminals you no longer need once a task is done — but leave ones the user still wants ' +
          'running (e.g. a server they asked you to start).',
        { terminal: z.string() },
        async ({ terminal }) => {
          const ok = shell.killSession(terminal)
          return { content: [{ type: 'text', text: ok ? `Closed terminal ${terminal}.` : `No terminal ${terminal}.` }] }
        }
      )
    ]
  })
  return shellMcpServer
}
