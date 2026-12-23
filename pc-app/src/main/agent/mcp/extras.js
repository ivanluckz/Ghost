// Claude brain: the extras tools, as an in-process SDK MCP server (moved out of provider.js).
import { getToolSpecs, executeTool } from '../../tools/index.js'
import { guardTool } from '../claude-guard.js'

// Extras: pdf_read, image_analyze, app_launch, process_list, process_kill, network_status, memory_list.
export const EXTRAS_SERVER = 'ghost-extras'

export const EXTRAS_TOOLS = ['pdf_read', 'image_analyze', 'app_launch', 'process_list', 'process_kill', 'network_status', 'memory_list']

export const EXTRAS_TOOL_NAMES = EXTRAS_TOOLS.map((n) => `mcp__${EXTRAS_SERVER}__${n}`)

// ---------------------------------------------------------------------------
// Extras MCP server — pdf_read, image_analyze, app_launch, process management,
// network_status, memory_list. Executed through the shared dispatcher (tools/index.js).
// ---------------------------------------------------------------------------
let extrasMcpServer = null
export async function getExtrasMcpServer() {
  if (extrasMcpServer) return extrasMcpServer
  const { createSdkMcpServer, tool: sdkTool } = await import('@anthropic-ai/claude-agent-sdk')
  const tool = guardTool(sdkTool)
  const { z } = await import('zod')
  const shapeOf = (schema) => {
    const out = {}
    for (const [k, v] of Object.entries(schema?.properties || {})) {
      let t = v.enum ? z.enum(v.enum) : v.type === 'number' || v.type === 'integer' ? z.number() : v.type === 'boolean' ? z.boolean() : v.type === 'array' ? z.array(z.string()) : v.type === 'object' ? z.record(z.string(), z.any()) : z.string()
      if (v.description) t = t.describe(v.description)
      out[k] = (schema.required || []).includes(k) ? t : t.optional()
    }
    return out
  }
  const specs = getToolSpecs().filter((t) => EXTRAS_TOOLS.includes(t.function.name))
  extrasMcpServer = createSdkMcpServer({
    name: EXTRAS_SERVER,
    version: '1.0.0',
    alwaysLoad: true,
    tools: specs.map((spec) =>
      tool(spec.function.name, spec.function.description, shapeOf(spec.function.parameters), async (args) => {
        const r = await executeTool(spec.function.name, args || {})
        const content = [{ type: 'text', text: r.output || 'Done' }]
        if (r.image) content.unshift({ type: 'image', data: String(r.image).split(',')[1] || '', mimeType: 'image/png' })
        return { content, isError: !!r.isError }
      })
    )
  })
  return extrasMcpServer
}
