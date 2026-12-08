import { createServer } from 'vite'
import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

// A loopback-only fixture server. Each track has a reproducible, non-periodic
// waveform so a missing or repeated sample at the album boundary is detectable.
function makeWave(seed) {
  const rate = 48000
  const frames = 4 * rate
  const bytes = Buffer.alloc(44 + frames * 2)
  bytes.write('RIFF', 0)
  bytes.writeUInt32LE(bytes.length - 8, 4)
  bytes.write('WAVEfmt ', 8)
  bytes.writeUInt32LE(16, 16)
  bytes.writeUInt16LE(1, 20)
  bytes.writeUInt16LE(1, 22)
  bytes.writeUInt32LE(rate, 24)
  bytes.writeUInt32LE(rate * 2, 28)
  bytes.writeUInt16LE(2, 32)
  bytes.writeUInt16LE(16, 34)
  bytes.write('data', 36)
  bytes.writeUInt32LE(frames * 2, 40)
  for (let i = 0; i < frames; i++) {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0
    bytes.writeInt16LE((seed >>> 18) - 8192, 44 + i * 2)
  }
  return bytes
}

const waves = [makeWave(712), makeWave(391)]
const page = '/src/tests/browser/album-playback.html'
// Set CHROMIUM_PATH to run unattended and receive a test exit code.
const executable = process.env.CHROMIUM_PATH
let report
const finished = new Promise((resolve) => {
  report = resolve
})
const server = await createServer({
  configFile: false,
  cacheDir: 'node_modules/.cache/album-playback-vite',
  optimizeDeps: { entries: ['src/tests/browser/album-playback.html'] },
  define: {
    __VUE_OPTIONS_API__: true,
    __VUE_PROD_DEVTOOLS__: false,
    __VUE_PROD_HYDRATION_MISMATCH_DETAILS__: false,
  },
  server: {
    host: '127.0.0.1',
    port: 0,
    open: executable || process.argv.includes('--no-open') ? false : page,
  },
  plugins: [
    {
      name: 'album-playback-fixtures',
      configureServer(server) {
        if (executable)
          server.middlewares.use('/test-result', async (req, res) => {
            if (req.method !== 'POST' || req.headers.origin !== 'http://' + req.headers.host) {
              res.writeHead(403).end()
              return
            }
            let message = ''
            for await (const chunk of req) {
              message += chunk
              if (message.length > 4096) {
                res.writeHead(413).end()
                return
              }
            }
            res.writeHead(204).end()
            report(message)
          })
        server.middlewares.use('/test-audio', (req, res, next) => {
          const url = new URL(req.url, 'http://localhost')
          const wave = waves[['/first.wav', '/second.wav'].indexOf(url.pathname)]
          if (!wave) return next()
          const send = () => {
            const headers = {
              'Content-Type': 'audio/wav',
              'Accept-Ranges': 'bytes',
              'Cache-Control': 'no-store',
            }
            const range = req.headers.range?.match(/^bytes=(\d+)-(\d*)$/)
            const start = range ? Number(range[1]) : 0
            const end = range?.[2] ? Math.min(Number(range[2]), wave.length - 1) : wave.length - 1
            if (start > end) {
              res.writeHead(416, { ...headers, 'Content-Range': 'bytes */' + wave.length }).end()
              return
            }
            if (range) headers['Content-Range'] = `bytes ${start}-${end}/${wave.length}`
            res.writeHead(range ? 206 : 200, { ...headers, 'Content-Length': end - start + 1 })
            res.end(wave.subarray(start, end + 1))
          }
          if (url.searchParams.has('slow')) {
            const timer = setTimeout(send, 5000)
            res.on('close', () => clearTimeout(timer))
          } else send()
        })
      },
    },
  ],
})
await server.listen()
const url = new URL(page, server.resolvedUrls.local[0])
console.log(url.href)
if (executable) {
  const profile = await mkdtemp(join(tmpdir(), 'meliora-album-browser-'))
  url.searchParams.set('automated', '')
  const browser = spawn(
    executable,
    [
      '--headless',
      '--no-first-run',
      '--no-default-browser-check',
      '--autoplay-policy=no-user-gesture-required',
      '--user-data-dir=' + profile,
      url.href,
    ],
    { stdio: 'ignore', windowsHide: true },
  )
  const closed = once(browser, 'close')
  const timeout = setTimeout(() => report('浏览器测试超时'), 90000)
  try {
    const message = await Promise.race([finished, closed.then(() => '浏览器提前关闭')])
    console.log(message)
    process.exitCode = message.endsWith('PASS') ? 0 : 1
  } finally {
    clearTimeout(timeout)
    browser.kill()
    await closed.catch(() => {})
    await server.close()
    await rm(profile, { recursive: true, force: true, maxRetries: 5, retryDelay: 150 })
  }
}
