// Claude brain: the reminders tools, as an in-process SDK MCP server (moved out of provider.js).
import * as reminders from '../../tools/reminders.js'
import { guardTool, getActiveClaudeSignal } from '../claude-guard.js'

// Scheduled reminders (fired by the in-process scheduler in src/main/tools/reminders.js).
export const REMINDER_SERVER = 'ghost-reminders'

export const REMINDER_TOOL_NAMES = ['reminder_set', 'reminder_list', 'reminder_cancel', 'action_later', 'wait'].map(
  (n) => `mcp__${REMINDER_SERVER}__${n}`
)

// ---------------------------------------------------------------------------
// Reminders MCP server — schedule notifications (src/main/tools/reminders.js).
// ---------------------------------------------------------------------------
let remindersMcpServer = null
export async function getRemindersMcpServer() {
  if (remindersMcpServer) return remindersMcpServer
  const { createSdkMcpServer, tool: sdkTool } = await import('@anthropic-ai/claude-agent-sdk')
  const tool = guardTool(sdkTool)
  const { z } = await import('zod')
  const fmt = (ms) => new Date(ms).toLocaleString(undefined, { weekday: 'short', hour: 'numeric', minute: '2-digit' })
  remindersMcpServer = createSdkMcpServer({
    name: REMINDER_SERVER,
    version: '1.0.0',
    alwaysLoad: true,
    tools: [
      tool(
        'reminder_set',
        'Schedule a reminder that will pop a desktop notification (and speak, if voice is on) at a ' +
          'time. Give EITHER an absolute `at` (ISO 8601, e.g. "2026-09-19T17:00:00") OR a relative ' +
          '`in_minutes`. Resolve vague times ("at 5", "in half an hour") yourself before calling.',
        { text: z.string(), at: z.string().optional(), in_minutes: z.number().positive().optional() },
        async ({ text, at, in_minutes }) => {
          try {
            const { dueAt } = reminders.setReminder({ text, at, inMinutes: in_minutes })
            return { content: [{ type: 'text', text: `Reminder set for ${fmt(dueAt)}: "${text}"` }] }
          } catch (e) {
            return { content: [{ type: 'text', text: `Could not set reminder: ${e?.message || e}` }], isError: true }
          }
        }
      ),
      tool(
        'action_later',
        'Do a task LATER instead of now ("in 10 minutes open YouTube", "at 5 pm check my email"). The ' +
          'task is saved and run as a new request at that time, if Ghost-Prime is open. Give EITHER ' +
          '`at` (ISO 8601, local time) OR `in_minutes` / `in_seconds`. Write `task` so it can be acted ' +
          'on later without this conversation. After calling it, say when it will run and stop: do ' +
          'NOT do the task now.',
        { task: z.string(), at: z.string().optional(), in_minutes: z.number().positive().optional(), in_seconds: z.number().positive().optional() },
        async ({ task, at, in_minutes, in_seconds }) => {
          try {
            const { dueAt } = reminders.scheduleAction({ task, at, inMinutes: in_minutes, inSeconds: in_seconds })
            return { content: [{ type: 'text', text: `Scheduled for ${fmt(dueAt)}: "${task}". It runs then if Ghost-Prime is open. Do not do it now.` }] }
          } catch (e) {
            return { content: [{ type: 'text', text: `Could not schedule it: ${e?.message || e}` }], isError: true }
          }
        }
      ),
      tool(
        'wait',
        'Pause this task for a number of seconds, then continue ("wait 30 seconds, then click…"). ' +
          '1 to 300 seconds. For a longer delay, or a clock time, use action_later instead.',
        { seconds: z.number().positive() },
        async ({ seconds }) => {
          try {
            const waited = await reminders.waitSeconds(seconds, getActiveClaudeSignal())
            return { content: [{ type: 'text', text: `Waited ${waited} s. It is now ${new Date().toLocaleTimeString('en-GB', { hour12: false })}.` }] }
          } catch (e) {
            return { content: [{ type: 'text', text: `Wait ended: ${e?.message || e}` }], isError: true }
          }
        }
      ),
      tool('reminder_list', 'List all pending reminders and timed actions with their ids and times.', {}, async () => {
        const list = reminders.listReminders()
        const text = list.length
          ? list.map((r) => `- ${fmt(r.dueAt)} — ${r.kind === 'action' ? '[action] ' : ''}${r.text}  (id: ${r.id})`).join('\n')
          : 'No pending reminders.'
        return { content: [{ type: 'text', text }] }
      }),
      tool(
        'reminder_cancel',
        'Cancel a pending reminder by its id (get ids from reminder_list).',
        { id: z.string() },
        async ({ id }) => ({
          content: [{ type: 'text', text: reminders.cancelReminderById(id) ? 'Reminder cancelled.' : 'No such reminder.' }]
        })
      )
    ]
  })
  return remindersMcpServer
}
