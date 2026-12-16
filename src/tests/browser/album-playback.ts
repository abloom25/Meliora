import { createPinia } from 'pinia'
import { createApp, h, watch } from 'vue'
import { useAudioPlayer } from '../../composables/useAudioPlayer'
import { usePlayerStore } from '../../stores/player'
import { measurePlaybackGain } from '../../core/audio/loudness'
import { canStreamAudio, streamBufferBytes } from '../../platform/web/audio-stream'
import { sharedAudioCache } from '../../platform/web/beat-audio-cache'
import type { Track } from '../../core/types'
import { createMemoryStore } from '../../core/platform/storage'
import { setSettingsStore } from '../../platform/settings-store'

const rate = 48000
const result = document.querySelector<HTMLPreElement>('#result')!
const button = document.querySelector<HTMLButtonElement>('#run')!
const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms))

async function until(test: () => boolean, description: string) {
  const start = performance.now()
  while (!test()) {
    if (performance.now() - start > 15000) throw new Error(description)
    await sleep(20)
  }
}

async function reference(url: string) {
  const bytes = await (await fetch(url)).arrayBuffer()
  return Float32Array.from(new Int16Array(bytes, 44), (sample) => sample / 32768)
}

// Locate an interior marker on each side, even if the native player fades its
// first or last few frames. The separation includes every intervening frame.
function locate(samples: Float32Array, marker: Float32Array) {
  for (let i = 0; i <= samples.length - marker.length; i++) {
    if (Math.abs(samples[i]! - marker[0]!) > 0.0001) continue
    if (marker.every((value, j) => Math.abs(samples[i + j]! - value) < 0.0001)) return i
  }
  throw new Error('未在输出中找到预期的音频标记')
}

async function run() {
  const context = new AudioContext({ sampleRate: rate })
  await context.resume()
  await context.audioWorklet.addModule(new URL('./album-recorder.js', import.meta.url))
  const tap = new AudioWorkletNode(context, 'album-recorder')
  tap.connect(context.destination) // The processor leaves its output silent.
  let blocks: Float32Array[] = []
  tap.port.onmessage = ({ data }: MessageEvent<Float32Array>) => blocks.push(data)

  // Exercise the player's normal graph and record exactly what it routes to
  // the destination, without relying on speaker output or a microphone.
  const NativeContext = window.AudioContext
  const connect = AnalyserNode.prototype.connect
  const decode = BaseAudioContext.prototype.decodeAudioData
  let decodes = 0
  const post = Worker.prototype.postMessage
  const jobs: string[] = []
  Worker.prototype.postMessage = new Proxy(post, {
    apply(fn, worker, args) {
      if (args[0]?.type === 'probe') jobs.push(args[0].goal)
      return Reflect.apply(fn, worker, args)
    },
  })
  window.AudioContext = new Proxy(NativeContext, { construct: () => context })
  AnalyserNode.prototype.connect = new Proxy(connect, {
    apply(fn, node, args) {
      if (args[0] === context.destination) return Reflect.apply(fn, node, [tap])
      return Reflect.apply(fn, node, args)
    },
  })
  BaseAudioContext.prototype.decodeAudioData = new Proxy(decode, {
    apply(fn, node, args) {
      decodes++
      return Reflect.apply(fn, node, args)
    },
  })
  try {
    const firstUrl = '/test-audio/first.wav'
    const secondUrl = '/test-audio/second.wav'
    const [first, second] = await Promise.all([reference(firstUrl), reference(secondUrl)])
    for (const scenario of ['cold', 'warm', 'seek', 'slow', 'album-stop', 'track-stop'] as const) {
      const tracks: Track[] = [firstUrl, secondUrl].map((url, i) => ({
        kind: 'local',
        audioUrl: url + (i === 1 && scenario === 'slow' ? '?slow' : ''),
        id: scenario + i,
        title: String(i + 1),
        artist: '',
      }))
      const outgoing = tracks[0]!,
        incoming = tracks[1]!
      setSettingsStore(createMemoryStore())
      sharedAudioCache.clear()
      // Equivalent to analysis having returned both tracks to its PCM cache.
      // The slow case deliberately has neither PCM nor a preloaded media body.
      const primed = scenario !== 'cold' && scenario !== 'slow'
      if (primed) {
        sharedAudioCache.putPcm(outgoing.audioUrl, { channels: [first], sampleRate: rate })
        sharedAudioCache.putPcm(incoming.audioUrl, { channels: [second], sampleRate: rate })
      }
      const pinia = createPinia()
      const store = usePlayerStore(pinia)
      Object.assign(store.settings, {
        volume: 1,
        playMode: scenario === 'album-stop' ? 'loop' : 'sequence',
        loudnessMode: scenario === 'album-stop' ? 'album' : 'off',
        tabCoordination: false,
        beatFlash: false,
        autoTransitionMode: 'standard',
        preloadNextTrack: true,
        adaptivePerformance: false,
      })
      store.setTracks(tracks)
      store.selectTrack(outgoing, tracks)
      let player!: ReturnType<typeof useAudioPlayer>
      const phases: string[] = []
      const app = createApp({
        setup() {
          player = useAudioPlayer({
            albumKey: () => 'fixture',
            isAlbumSuccessor: (a, b) => a.id === outgoing.id && b.id === incoming.id,
          })
          watch(
            player.transitionStatus,
            (status) => {
              if (status) phases.push(`${player.getPlaybackSeconds().toFixed(2)}s ${status}`)
            },
            { flush: 'sync' },
          )
          return () => h('div')
        },
      })
      blocks = []
      decodes = 0
      jobs.length = 0
      app.use(pinia).mount('#player')
      try {
        if (scenario === 'album-stop') player.setBoundary('album')
        await player.play()
        if (scenario === 'track-stop') {
          await until(() => player.transitionStatus.value.includes('已预约'), '未能预约接缝')
          player.setBoundary('track')
          await until(() => !store.isPlaying, '本曲播完后未停止')
          if (store.currentTrackId !== outgoing.id) throw new Error('本曲定时器提前切歌')
          player.openExcerpt(outgoing, { start: 1, end: 1.5 }, true)
          await until(() => !store.isPlaying && !player.excerpt.value, '片段结束后未停止')
          if (Math.abs(player.getPlaybackSeconds() - 1.5) > 0.05)
            throw new Error(
              `片段停止位置错误：${player.getPlaybackSeconds()}s，界面 ${store.currentTime}s，时长 ${store.duration}s，曲目 ${store.currentTrackId}，${store.errorMessage}`,
            )
          await player.play()
          await until(() => player.getPlaybackSeconds() > 1.75, '片段结束后未能继续整首')
          player.openExcerpt(outgoing, { start: 2.5, end: 3 }, true)
          await until(() => !store.isPlaying && !player.excerpt.value, '播放中打开书签后未完成试听')
          if (Math.abs(player.getPlaybackSeconds() - 3) > 0.05) throw new Error('书签停止位置错误')
          result.textContent +=
            'track-stop: cancelled scheduled handoff; excerpt stopped at 1.50s\n'
          continue
        }
        if (scenario === 'seek') {
          await until(() => player.getPlaybackSeconds() > 0.35, '第一首未开始播放')
          player.seek(2.5)
        }
        await until(
          () => store.currentTrackId === incoming.id && player.getPlaybackSeconds() > 0.2,
          '下一首未开始播放',
        )
        await sleep(250)
        const samples = new Float32Array(blocks.reduce((sum, block) => sum + block.length, 0))
        let offset = 0
        for (const block of blocks) {
          samples.set(block, offset)
          offset += block.length
        }
        const margin = 2048
        const level = scenario === 'album-stop' ? measurePlaybackGain([first], rate)! : 1
        const expectedFirst = level === 1 ? first : first.map((sample) => sample * level)
        const expectedSecond = level === 1 ? second : second.map((sample) => sample * level)
        const a = locate(
          samples,
          expectedFirst.subarray(first.length - margin, first.length - margin + 64),
        )
        const b = locate(samples, expectedSecond.subarray(margin, margin + 64))
        const gap = b - a - margin * 2
        const path = player.lastTransition.value
        result.textContent += `${scenario}: ${gap} frames, ${decodes} native decodes, ${jobs.join('+') || 'cached'}, ${path}\n`
        if (
          scenario === 'slow'
            ? gap <= 0 || !path.includes('原生切换')
            : gap !== 0 || !path.includes('音频时钟')
        ) {
          throw new Error('实测接缝或切换路径与预期不符\n' + phases.join('\n'))
        }
        if (scenario !== 'slow') {
          if (primed && (decodes !== 0 || jobs.length))
            throw new Error('命中 PCM 缓存后仍然重新解码')
          if (!primed && canStreamAudio()) {
            if (decodes !== 0 || jobs.join(',') !== 'tail,album')
              throw new Error('未正确分块读取曲尾和下一首')
            if (
              streamBufferBytes() > 3 * 1024 * 1024 ||
              sharedAudioCache.pcmBytes ||
              sharedAudioCache.encodedBytes
            )
              throw new Error('流式解码保留了超额缓冲')
          } else if (!primed && decodes !== 2) throw new Error('未走到兼容解码路径')
          for (let i = 0; i < margin; i++) {
            if (
              Math.abs(samples[a + i]! - expectedFirst[first.length - margin + i]!) > 0.0001 ||
              Math.abs(samples[a + margin + i]! - expectedSecond[i]!) > 0.0001
            ) {
              throw new Error('接缝处的输出样本与源音频不符')
            }
          }
        }
        if (scenario === 'album-stop') {
          await until(() => !store.isPlaying, '专辑播完后未停止')
          if (store.currentTrackId !== incoming.id)
            throw new Error('专辑定时器错误地重新开始了队列')
        }
      } finally {
        app.unmount()
      }
    }
  } finally {
    window.AudioContext = NativeContext
    AnalyserNode.prototype.connect = connect
    Worker.prototype.postMessage = post
    BaseAudioContext.prototype.decodeAudioData = decode
    setSettingsStore(null)
    sharedAudioCache.clear()
    tap.port.close()
    await context.close()
  }
}

async function checkAlbumPlayback() {
  button.disabled = true
  result.textContent = ''
  try {
    await run()
    result.textContent += 'PASS'
  } catch (error) {
    result.textContent += String(error)
  }
  if (new URLSearchParams(location.search).has('automated')) {
    await fetch('/test-result', { method: 'POST', body: result.textContent })
  }
}
button.onclick = checkAlbumPlayback
if (new URLSearchParams(location.search).has('automated')) void checkAlbumPlayback()
