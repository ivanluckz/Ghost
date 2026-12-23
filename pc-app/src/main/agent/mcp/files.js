// Claude brain: the files tools, as an in-process SDK MCP server (moved out of provider.js).
import * as fileUndo from '../../tools/file-undo.js'
import { guardTool } from '../claude-guard.js'

// Reversible file operations (moves/renames/creates/deletes/writes) + an undo stack.
export const FILES_SERVER = 'ghost-files'

export const FILES_TOOL_NAMES = ['file_write', 'file_create', 'file_move', 'file_delete', 'undo_last', 'undo_list'].map(
  (n) => `mcp__${FILES_SERVER}__${n}`
)

// ---------------------------------------------------------------------------
// Files MCP server — reversible file ops + undo (src/main/tools/file-undo.js).
// ---------------------------------------------------------------------------
let filesMcpServer = null
export async function getFilesMcpServer() {
  if (filesMcpServer) return filesMcpServer
  const { createSdkMcpServer, tool: sdkTool } = await import('@anthropic-ai/claude-agent-sdk')
  const tool = guardTool(sdkTool)
  const { z } = await import('zod')
  const ok = (text) => ({ content: [{ type: 'text', text }] })
  const guard = (fn) => async (a) => {
    try {
      return ok(await fn(a))
    } catch (e) {
      return ok(`Error: ${e?.message || e}`)
    }
  }
  filesMcpServer = createSdkMcpServer({
    name: FILES_SERVER,
    version: '1.0.0',
    alwaysLoad: true,
    tools: [
      tool(
        'file_write',
        'Write/overwrite a file, REVERSIBLY — the previous version is snapshotted so "undo" restores ' +
          'it. Prefer this over the plain Write tool when the user might want to take the change back. ' +
          'Use the Edit tool for surgical in-place code edits; use this for whole-file writes.',
        { path: z.string(), content: z.string() },
        guard(({ path, content }) => fileUndo.writeFile(path, content))
      ),
      tool(
        'file_create',
        'Create a NEW file reversibly (errors if it already exists — use file_write to overwrite). ' +
          'Undo removes it.',
        { path: z.string(), content: z.string().optional() },
        guard(({ path, content }) => fileUndo.createFile(path, content || ''))
      ),
      tool(
        'file_move',
        'Move or rename a file reversibly. Undo puts it back where it was.',
        { from: z.string(), to: z.string() },
        guard(({ from, to }) => fileUndo.moveFile(from, to))
      ),
      tool(
        'file_delete',
        'Delete a file reversibly — it is snapshotted first, so undo restores it. Files only, not folders.',
        { path: z.string() },
        guard(({ path }) => fileUndo.deleteFile(path))
      ),
      tool(
        'undo_last',
        'Take back the most recent reversible file operation (write/create/move/delete). Use when the ' +
          'user says "undo that", "revert", "put it back", etc.',
        {},
        guard(() => fileUndo.undoLast())
      ),
      tool('undo_list', 'Show the stack of file operations that can still be undone (newest first).', {}, guard(() => fileUndo.undoList()))
    ]
  })
  return filesMcpServer
}
