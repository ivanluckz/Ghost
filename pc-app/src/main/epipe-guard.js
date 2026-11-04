// A closed stdout/stderr must not crash the app. When Ghost-Prime is started from a terminal or a
// launcher that later goes away, the next console.log/info/warn from the main process fails with
// "write EPIPE", which Electron shows as "JavaScript error occurred in the main process".
// Nobody is reading that output any more, so ignore EPIPE (and only EPIPE) on both streams.
for (const stream of [process.stdout, process.stderr]) {
  stream?.on?.('error', (err) => {
    if (err && err.code === 'EPIPE') return
    throw err
  })
}
