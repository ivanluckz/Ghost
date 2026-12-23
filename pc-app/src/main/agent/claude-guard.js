import { confirmGate, CONFIRM_TIMEOUT_MS } from './confirm-gate.js'
import { markBuiltin, markOutside } from './outside.js'
import { getRunContext } from '../memory/db.js'
import * as browser from '../tools/browser.js'

// Stop on the Claude brain: the SDK only kills the Claude CLI ~2 s after an abort, and in that window
// the CLI can still call our in-process tools. Every Ghost-Prime MCP tool is wrapped so it refuses
// while the run it belongs to is stopped. Runs never overlap (the run slot is held until the old
// CLI is gone, see streamChatClaudeAgent), so "the active run" is the one calling.
// The same wrapper is where AUTO mode asks "Are you sure?" before a dangerous call (confirm-gate.js), and where text
// from outside is marked in what comes back (outside.js).
let activeClaudeSignal = null
let activeClaudeMode = 'auto'
export const getActiveClaudeSignal = () => activeClaudeSignal
export const getActiveClaudeMode = () => activeClaudeMode
// Called once per run, right before the SDK starts, so guardTool judges calls by the run that owns them.
export const setActiveClaude = ({ signal, mode }) => {
  activeClaudeSignal = signal
  activeClaudeMode = mode || 'auto'
}
export const guardTool = (sdkTool) => (name, description, schema, handler, ...rest) =>
  sdkTool(
    name,
    description,
    schema,
    async (args, extra) => {
      if (activeClaudeSignal?.aborted) return { content: [{ type: 'text', text: 'Not run: the user pressed Stop.' }], isError: true }
      const run = getRunContext()
      const refused = await confirmGate(name, args, { mode: activeClaudeMode, signal: activeClaudeSignal, lookupRef: browser.refLabel, run })
      if (refused) return { content: [{ type: 'text', text: refused }], isError: true }
      let result
      try {
        result = await handler(args, extra)
      } catch (e) {
        throw new Error(markOutside(run, name, args, e?.message || String(e), true))
      }
      const content = (result?.content || []).map((part) => {
        const text = markOutside(run, name, args, part.text, result.isError) // a picture has none: only the run is noted
        return part.type === 'text' ? { ...part, text } : part
      })
      return { ...result, content }
    },
    ...rest
  )

// Claude's built-in shell isn't one of our wrapped tools, and leaving it out of allowedTools doesn't keep
// AUTO mode from using it: it deleted files with no card at all. A hook runs before every call, so it asks here.
// Its file tools are here for what AUTO asks about after text from outside (watched.js).
export const BUILTIN_SHELL_HOOK = {
  matcher: 'Bash|PowerShell|Monitor|Read|Grep|Write|Edit',
  timeout: CONFIRM_TIMEOUT_MS / 1000 + 30, // longer than the card stays open
  onFailure: 'block', // no answer from the gate is not a yes
  hooks: [
    async (input) => {
      const refused = activeClaudeSignal?.aborted
        ? 'Not run: the user pressed Stop.'
        : await confirmGate(input?.tool_name, input?.tool_input, { mode: activeClaudeMode, signal: activeClaudeSignal, run: getRunContext() })
      if (!refused) return { continue: true }
      return { hookSpecificOutput: { hookEventName: 'PreToolUse', permissionDecision: 'deny', permissionDecisionReason: refused } }
    }
  ]
}

// What Claude's built-in tools bring in from outside is marked on its way back to the model.
export const OUTSIDE_HOOK = {
  matcher: 'WebFetch|WebSearch|Read|Grep|Glob',
  hooks: [
    async (input) => {
      const updatedToolOutput = markBuiltin(getRunContext(), input?.tool_name, input?.tool_input, input?.tool_response)
      return updatedToolOutput ? { hookSpecificOutput: { hookEventName: 'PostToolUse', updatedToolOutput } } : { continue: true }
    }
  ]
}
