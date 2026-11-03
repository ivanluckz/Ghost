// Tiny leveled logger. Same output as console.* by default; GHOST_LOG_LEVEL=debug|info|warn|error|silent
// filters it (default info). Use log.info('[ghost] ...') instead of console.log in main-process code.
const LEVELS = { debug: 10, info: 20, warn: 30, error: 40, silent: 99 }
const threshold = () => LEVELS[String(process.env.GHOST_LOG_LEVEL || 'info').toLowerCase()] ?? LEVELS.info
const emit = (level, fn) => (...args) => { if (LEVELS[level] >= threshold()) fn(...args) }

export const log = {
  debug: emit('debug', (...a) => console.debug(...a)),
  info: emit('info', (...a) => console.log(...a)),
  warn: emit('warn', (...a) => console.warn(...a)),
  error: emit('error', (...a) => console.error(...a)),
}
