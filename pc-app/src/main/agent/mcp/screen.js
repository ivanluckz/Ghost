// Claude brain: the screen tools, as an in-process SDK MCP server (moved out of provider.js).
import * as screen from '../../tools/screen.js'
import { guardTool } from '../claude-guard.js'

export const SCREEN_SERVER = 'ghost-screen'

export const SCREEN_TOOL_NAMES = ['screen_screenshot', 'screen_type', 'screen_key', 'screen_click', 'launch_app'].map(
  (n) => `mcp__${SCREEN_SERVER}__${n}`
)

let screenMcpServer = null
export async function getScreenMcpServer() {
  if (screenMcpServer) return screenMcpServer
  const { createSdkMcpServer, tool: sdkTool } = await import('@anthropic-ai/claude-agent-sdk')
  const tool = guardTool(sdkTool)
  const { z } = await import('zod')
  screenMcpServer = createSdkMcpServer({
    name: SCREEN_SERVER,
    version: '1.0.0',
    alwaysLoad: true,
    tools: [
      tool(
        'launch_app',
        'Open an installed app (Discord, a terminal, etc.). Pass { command } like "discord" (on Linux also "gtk-launch discord").',
        { command: z.string() },
        async ({ command }) => {
          const r = await screen.launchApp({ command })
          return { content: [{ type: 'text', text: `Launched: ${r.launched}` }] }
        }
      ),
      tool(
        'screen_screenshot',
        'Screenshot the Linux desktop / focused app window so you can see a native app (beyond the browser).',
        {},
        async () => {
          const r = await screen.screenScreenshot()
          return { content: [{ type: 'image', data: r.base64, mimeType: 'image/png' }] }
        }
      ),
      tool('screen_type', 'Type text into the focused Linux app window.', { text: z.string() }, async ({ text }) => {
        await screen.screenType({ text })
        return { content: [{ type: 'text', text: 'typed' }] }
      }),
      tool(
        'screen_key',
        'Press a key or combo in the focused window (xdotool names: Return, ctrl+c, alt+Tab).',
        { keys: z.string() },
        async ({ keys }) => {
          await screen.screenKey({ keys })
          return { content: [{ type: 'text', text: `pressed ${keys}` }] }
        }
      ),
      tool(
        'screen_click',
        'Click on the Linux desktop. Pass { x, y } pixels to move+click there, or omit to click where the pointer is.',
        { x: z.number().optional(), y: z.number().optional() },
        async ({ x, y }) => {
          await screen.screenClick({ x, y })
          return { content: [{ type: 'text', text: 'clicked' }] }
        }
      )
    ]
  })
  return screenMcpServer
}
