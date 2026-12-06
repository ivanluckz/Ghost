import { app } from 'electron'
import fs from 'node:fs'
import { join } from 'node:path'

// The Discord bot's on/off switch (Settings → Control from Discord), off until turned on. Kept as JSON under
// userData like the hotkey (DISCORD_ENABLED=1 in .env turns it on too). The bot also needs DISCORD_BOT_TOKEN and
// DISCORD_ALLOWED_USER_IDS in .env.
const file = () => join(app.getPath('userData'), 'discord.json')

export function discordEnabled() {
  if (process.env.DISCORD_ENABLED === '1') return true // also an explicit opt-in (headless use, tests)
  try {
    return JSON.parse(fs.readFileSync(file(), 'utf8')).enabled === true
  } catch {
    return false
  }
}

export function setDiscordEnabledFlag(on) {
  fs.writeFileSync(file(), JSON.stringify({ enabled: !!on }), { mode: 0o600 })
  return !!on
}
