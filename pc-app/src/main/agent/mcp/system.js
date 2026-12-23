// Claude brain: the system tools, as an in-process SDK MCP server (moved out of provider.js).
import { clipboard, Notification, BrowserWindow } from 'electron'
import { getRunContext } from '../../memory/db.js'
import { guardTool } from '../claude-guard.js'

// Local-machine conveniences: read/write the system clipboard, push a desktop notification.
export const SYSTEM_SERVER = 'ghost-system'

export const SYSTEM_TOOL_NAMES = ['clipboard_read', 'clipboard_write', 'notify_user'].map((n) => `mcp__${SYSTEM_SERVER}__${n}`)

// Deliver a notify_user message to the surface that started this run (Discord), on top of the
// desktop notification. Best-effort — never throws into the tool loop.
export async function notifySurface(title, body) {
  const ctx = getRunContext()
  if (typeof ctx?.notify !== 'function') return false
  try {
    await ctx.notify(`🔔 **${String(title || 'Ghost-Prime')}**\n${String(body || '')}`.trim())
    return true
  } catch (e) {
    console.warn('[ghost] surface notify failed:', e?.message || e)
    return false
  }
}

// ---------------------------------------------------------------------------
// System MCP server — local-machine conveniences: clipboard + desktop notifications.
// ---------------------------------------------------------------------------
let systemMcpServer = null
export async function getSystemMcpServer() {
  if (systemMcpServer) return systemMcpServer
  const { createSdkMcpServer, tool: sdkTool } = await import('@anthropic-ai/claude-agent-sdk')
  const tool = guardTool(sdkTool)
  const { z } = await import('zod')

  systemMcpServer = createSdkMcpServer({
    name: SYSTEM_SERVER,
    version: '1.0.0',
    alwaysLoad: true,
    tools: [
      tool(
        'clipboard_read',
        "Read the user's current system clipboard (text). Use it instead of asking them to paste, " +
          'or to pick up something they just copied.',
        {},
        async () => {
          const text = (await clipboard.readText()) || ''
          return { content: [{ type: 'text', text: text ? text : '(clipboard is empty)' }] }
        }
      ),
      tool(
        'clipboard_write',
        "Put text on the user's system clipboard so they can paste it anywhere.",
        { text: z.string() },
        async ({ text }) => {
          await clipboard.writeText(String(text ?? ''))
          return { content: [{ type: 'text', text: 'Copied to clipboard.' }] }
        }
      ),
      tool(
        'notify_user',
        'Send the user a desktop notification — use it to get their attention when a long or ' +
          'background task finishes, or when you need them while they are away from the window. Pass ' +
          '{ title, body }.',
        { title: z.string().optional(), body: z.string() },
        async ({ title, body }) => {
          try {
            if (Notification.isSupported()) new Notification({ title: title || 'Ghost-Prime', body: String(body || '') }).show()
          } catch {}
          for (const w of BrowserWindow.getAllWindows()) {
            try {
              w.flashFrame(true) // bounce the taskbar entry for attention
            } catch {}
          }
          // A run started from Discord also gets the message in its channel (the user may be away
          // from the desktop entirely).
          const relayed = await notifySurface(title, body)
          return { content: [{ type: 'text', text: relayed ? "Notified the user (desktop + their Discord channel)." : 'Notified the user.' }] }
        }
      )
    ]
  })
  return systemMcpServer
}
