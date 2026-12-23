// Claude brain: the memory tools, as an in-process SDK MCP server (moved out of provider.js).
import { saveMemory, recallMemories } from '../../memory/db.js'
import { guardTool } from '../claude-guard.js'

// Our cross-session memory, exposed to the agent as an in-process SDK MCP server.
export const MEMORY_SERVER = 'ghost-memory'

export const MEMORY_TOOL_NAMES = ['memory_save', 'memory_recall'].map((n) => `mcp__${MEMORY_SERVER}__${n}`)

// ---------------------------------------------------------------------------
// Memory MCP server — wraps the SQLite memory store as save/recall tools.
// ---------------------------------------------------------------------------
let memoryMcpServer = null

export async function getMemoryMcpServer() {
  if (memoryMcpServer) return memoryMcpServer
  const { createSdkMcpServer, tool: sdkTool } = await import('@anthropic-ai/claude-agent-sdk')
  const tool = guardTool(sdkTool)
  const { z } = await import('zod')

  memoryMcpServer = createSdkMcpServer({
    name: MEMORY_SERVER,
    version: '1.0.0',
    alwaysLoad: true,
    tools: [
      tool(
        'memory_save',
        'Save a durable fact, preference, or note to remember across sessions. Add { tags } to ' +
          'categorize it for later filtered recall (e.g. ["billing","acme"]). Add { ttl_days } for ' +
          'something only temporarily true (e.g. "is travelling this week" → ttl_days: 7) so it ' +
          'auto-forgets instead of lingering as stale fact.',
        {
          content: z.string(),
          type: z.enum(['fact', 'preference', 'task', 'event']).optional(),
          importance: z.number().min(1).max(10).optional(),
          tags: z.array(z.string()).optional(),
          ttl_days: z.number().positive().optional()
        },
        async ({ content, type, importance, tags, ttl_days }) => {
          const expiresAt = ttl_days ? Date.now() + ttl_days * 86_400_000 : null
          const id = saveMemory(content, type || 'fact', importance || 5, { tags, expiresAt })
          return { content: [{ type: 'text', text: id ? 'Saved to memory.' : 'Could not save memory.' }] }
        }
      ),
      tool(
        'memory_recall',
        'Search long-term memory for facts/preferences relevant to a query (omit query for the most ' +
          'important). Pass { tag } to restrict to memories carrying that tag. Expired memories are ' +
          'never returned.',
        { query: z.string().optional(), tag: z.string().optional() },
        async ({ query, tag }) => {
          const rows = recallMemories(query || '', 8, { tag })
          const text = rows.length
            ? rows
                .map((r) => `- [${r.type}${r.tags?.length ? ' · ' + r.tags.join(',') : ''}] ${r.content}`)
                .join('\n')
            : 'No memories stored yet.'
          return { content: [{ type: 'text', text }] }
        }
      )
    ]
  })
  return memoryMcpServer
}
