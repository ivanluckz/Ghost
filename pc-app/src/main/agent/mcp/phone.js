// Claude brain: the phone tools, as an in-process SDK MCP server (moved out of provider.js).
import * as phone from '../../tools/phone.js'
import { pairingInfo } from '../../tools/pairing.js'
import { guardTool } from '../claude-guard.js'

// The user's Android phone (phone-app over the bridge) — see, tap, swipe, type, open apps.
export const PHONE_SERVER = 'ghost-phone'

export const PHONE_TOOL_NAMES = ['phone_pair', 'phone_screenshot', 'phone_ui', 'phone_tap', 'phone_swipe', 'phone_type', 'phone_key', 'phone_open_app'].map(
  (n) => `mcp__${PHONE_SERVER}__${n}`
)

// ---------------------------------------------------------------------------
// Phone MCP server — wraps src/main/tools/phone.js (the Android connector over the bridge).
// ---------------------------------------------------------------------------
let phoneMcpServer = null
export async function getPhoneMcpServer() {
  if (phoneMcpServer) return phoneMcpServer
  const { createSdkMcpServer, tool: sdkTool } = await import('@anthropic-ai/claude-agent-sdk')
  const tool = guardTool(sdkTool)
  const { z } = await import('zod')
  const text = (t) => ({ content: [{ type: 'text', text: t }] })
  phoneMcpServer = createSdkMcpServer({
    name: PHONE_SERVER,
    version: '1.0.0',
    tools: [
      tool(
        'phone_pair',
        "Show a QR code that pairs the user's Android phone (the Ghost-Prime connector app) with this " +
          'computer — they scan it with the phone camera and it connects. Use when they ask to connect/pair/' +
          'set up their phone, or when a phone_* tool reports no phone is connected.',
        { host: z.string().optional() },
        async ({ host }) => {
          const r = await pairingInfo({ host })
          if (!r.dataUrl) return { content: [{ type: 'text', text: `Can't make the pairing QR yet: ${r.problems.join(' ')}` }], isError: true }
          const notes = r.problems.length ? `\nHeads-up: ${r.problems.join(' ')}` : ''
          return {
            content: [
              { type: 'image', data: r.dataUrl.split(',')[1], mimeType: 'image/png' },
              {
                type: 'text',
                text: `Pairing QR ready (${r.host}:${r.port}) and shown to the user. Tell them: open the phone camera, point it at the code, tap the link — the connector app opens and connects. Port forwarding for ${r.port} must be on in Chrome OS Linux settings.${notes}`
              }
            ]
          }
        }
      ),
      tool(
        'phone_screenshot',
        "See the connected Android phone's screen (real pixels). Afterwards phone_tap / phone_swipe " +
          'accept 0..1 fractions of this image.',
        {},
        async () => {
          const r = await phone.phoneScreenshot()
          return { content: [{ type: 'image', data: r.base64, mimeType: 'image/png' }, { type: 'text', text: `Phone screen ${r.w}×${r.h}` }] }
        }
      ),
      tool(
        'phone_ui',
        "List the phone's on-screen elements from the accessibility tree — numbered, with text, role " +
          'and the pixel point to tap. The phone equivalent of browser_get_page; call it before tapping.',
        { limit: z.number().optional() },
        async ({ limit }) => text((await phone.phoneUi({ limit })).formatted)
      ),
      tool(
        'phone_tap',
        'Tap on the phone: { text } for a visible label (preferred), or { x, y } as pixels from phone_ui ' +
          'or 0..1 fractions of the last phone_screenshot.',
        { text: z.string().optional(), x: z.number().optional(), y: z.number().optional() },
        async ({ text: label, x, y }) => {
          const r = await phone.phoneTap({ text: label, x, y })
          const what = label ? `"${label}"` : `(${x}, ${y})`
          return r?.ok === false
            ? { content: [{ type: 'text', text: `Couldn't tap ${what} — nothing matched. Call phone_ui or phone_screenshot and try again.` }], isError: true }
            : text(`Tapped ${what}`)
        }
      ),
      tool(
        'phone_swipe',
        'Swipe/scroll on the phone. { direction: "up" } scrolls the content up (reads further down), ' +
          '"down", "left", "right"; or { from:{x,y}, to:{x,y} } in pixels or 0..1 fractions.',
        {
          direction: z.enum(['up', 'down', 'left', 'right']).optional(),
          from: z.object({ x: z.number(), y: z.number() }).optional(),
          to: z.object({ x: z.number(), y: z.number() }).optional(),
          durationMs: z.number().optional()
        },
        async ({ direction, from, to, durationMs }) => {
          const r = await phone.phoneSwipe({ direction, from, to, durationMs })
          return r?.ok === false ? { content: [{ type: 'text', text: 'Swipe was not performed.' }], isError: true } : text(`Swiped ${direction || 'between points'}`)
        }
      ),
      tool('phone_type', 'Type text into the focused field on the phone (tap the field first).', { text: z.string() }, async ({ text: t }) => {
        const r = await phone.phoneType({ text: t })
        return r?.ok === false ? { content: [{ type: 'text', text: 'Nothing is focused to type into — tap a field first.' }], isError: true } : text('Typed text')
      }),
      tool('phone_key', 'Press a phone navigation key: back, home or recents.', { key: z.enum(['back', 'home', 'recents']) }, async ({ key }) => {
        await phone.phoneKey({ key })
        return text(`Pressed ${key}`)
      }),
      tool(
        'phone_open_app',
        'Open an app on the phone by package name ({ app: "com.whatsapp" }) or open a URL / deep link ({ url }).',
        { app: z.string().optional(), url: z.string().optional() },
        async ({ app, url }) => {
          const r = await phone.phoneOpenApp({ app, url })
          return text(`Opened ${r?.url || r?.app || app || url}`)
        }
      )
    ]
  })
  return phoneMcpServer
}
