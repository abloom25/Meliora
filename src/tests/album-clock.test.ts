import { describe, expect, it, vi } from 'vitest'
import { createAlbumClock } from '../platform/web/album-clock'
import { AudioNetworkError } from '../platform/web/audio-source'

function setup() {
  const rate = 8000
  const samples = new Float32Array(4 * rate)
  let rng = 2311
  for (let i = 0; i < samples.length; i++) {
    rng = (Math.imul(rng, 1664525) + 1013904223) >>> 0
    samples[i] = rng / 2 ** 32 - 0.5
  }
  const buffer = {
    length: samples.length,
    duration: 4,
    sampleRate: rate,
    numberOfChannels: 1,
    getChannelData: () => samples,
    copyToChannel: vi.fn(),
    copyFromChannel: vi.fn(),
  } satisfies AudioBuffer
  const param = () => ({
    value: 1,
    setValueAtTime: vi.fn(),
    linearRampToValueAtTime: vi.fn(),
    setValueCurveAtTime: vi.fn(),
    cancelScheduledValues: vi.fn(),
  })
  const node = () => ({
    start: vi.fn(),
    stop: vi.fn(),
    connect: vi.fn(),
    disconnect: vi.fn(),
    onended: null as (() => void) | null,
  })
  const sources: ReturnType<typeof node>[] = []
  const gains: ReturnType<typeof param>[] = []
  const context = Object.assign(new EventTarget(), {
    currentTime: 30,
    sampleRate: rate,
    state: 'running',
    createGain: () => {
      const gain = param()
      gains.push(gain)
      return { gain, connect: vi.fn(), disconnect: vi.fn() }
    },
    createBufferSource() {
      const source = node()
      sources.push(source)
      return source
    },
  })
  // The observable native playback position is deliberately 40 ms behind the
  // actual render head. Matching the signal must recover the original frame.
  const probe = { time: 30, samples: samples.slice(2 * rate - 1024, 2 * rate) }
  const track = (url: string) => ({
    url,
    element: { duration: 10, currentTime: 7.96, pause: vi.fn() } as unknown as HTMLAudioElement,
    output: {
      context: context as unknown as AudioContext,
      input: {} as AudioNode,
      native: param() as unknown as AudioParam,
      snapshot: () => probe,
    },
  })
  const from = track('out'),
    to = track('in')
  const read = vi.fn(
    async (
      _url: string,
      _duration: number,
      _ctx: AudioContext,
      tail: boolean,
      signal: AbortSignal,
    ) => {
      signal.throwIfAborted()
      return { buffer, firstFrame: tail ? 6 * rate : 0 }
    },
  )
  const boundary = vi.fn(),
    ended = vi.fn()
  const status = vi.fn()
  const progress = vi.fn()
  const clock = createAlbumClock(boundary, ended, read, { status, mixProgress: progress })
  async function prepare() {
    clock.update(from, to, 8)
    await vi.waitFor(() => expect(read).toHaveBeenCalledTimes(2))
  }
  return {
    clock,
    from,
    to,
    read,
    context,
    probe,
    sources,
    gains,
    boundary,
    ended,
    prepare,
    status,
    progress,
  }
}

describe('album rendering clock', () => {
  it('retries a failed download once when online with time to spare and reuses the decoded tail', async () => {
    const { clock, from, to, read, status } = setup()
    const normal = read.getMockImplementation()!
    const now = vi.spyOn(performance, 'now').mockReturnValue(0)
    const online = vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(false)
    try {
      read.mockImplementationOnce(normal).mockRejectedValueOnce(new AudioNetworkError('offline'))
      clock.update(from, to, 10)
      await vi.waitFor(() => expect(status).toHaveBeenCalledWith('音源读取失败'))
      now.mockReturnValue(1500)
      clock.update(from, to, 8)
      expect(read).toHaveBeenCalledTimes(2)
      online.mockReturnValue(true)
      clock.update(from, to, 1)
      expect(read).toHaveBeenCalledTimes(2)
      clock.update(from, to, 8)
      await vi.waitFor(() => expect(clock.fallbackReason()).toMatch(/及时预约/))
      expect(read.mock.calls.map(([url]) => url)).toEqual(['out', 'in', 'in'])
      clock.update(from, to, 2)
      expect(clock.armed(from.element)).toBe(true)
    } finally {
      clock.reset()
      now.mockRestore()
      online.mockRestore()
    }
  })

  it.each([
    [new AudioNetworkError('timeout'), 2],
    [new Error('Album PCM exceeds playback budget'), 1],
    [new Error('Album PCM does not match'), 1],
  ] as const)('limits repeated preparation after %s', async (error, attempts) => {
    const { clock, from, to, read, status } = setup()
    const now = vi.spyOn(performance, 'now').mockReturnValue(0)
    read.mockRejectedValue(error)
    try {
      for (let i = 0; i < 4; i++) {
        now.mockReturnValue(i * 2000)
        clock.update(from, to, 9)
        await vi.waitFor(() => expect(clock.fallbackReason()).not.toContain('未完成'))
      }
      expect(status).toHaveBeenCalled()
      expect(read).toHaveBeenCalledTimes(attempts)
    } finally {
      clock.reset()
      now.mockRestore()
    }
  })
  it('extends the preparation window after a slow read and reports a missed deadline', async () => {
    const { clock, from, to, status } = setup()
    const now = vi.spyOn(performance, 'now').mockReturnValue(10)
    try {
      expect(clock.lookahead(10)).toBe(8)
      clock.update(from, to, 8)
      now.mockReturnValue(6010)
      expect(clock.fallbackReason()).toMatch(/未完成读取或解码/)
      await vi.waitFor(() => expect(status).toHaveBeenCalledWith('准备完成，耗时 6.0 秒'))
      expect(clock.lookahead(10)).toBeCloseTo(14.6)
      expect(clock.lookahead(500)).toBe(90)
    } finally {
      clock.reset()
      now.mockRestore()
    }
  })

  it('schedules both gain curves and the incoming PCM on one frame before UI work', async () => {
    const { clock, from, to, read, context, gains, sources, boundary, progress } = setup()
    const plan = { startAt: 8.36, offset: 0.125, seconds: 1.5 }
    clock.update(from, to, 3, plan)
    await vi.waitFor(() => expect(clock.fallbackReason()).toMatch(/及时预约/))
    expect(read).toHaveBeenCalledTimes(1)
    vi.useFakeTimers()
    try {
      clock.update(from, to, 2, plan)
      const [start, offset] = sources[0]!.start.mock.calls[0]!
      expect(start).toBeCloseTo(30.4, 3)
      expect(offset).toBe(plan.offset)
      const fadeIn = gains[1]!.setValueCurveAtTime.mock.calls[0]!
      const fadeOut = vi.mocked(from.output.native.setValueCurveAtTime).mock.calls[0]!
      expect(fadeOut.slice(1)).toEqual([start, plan.seconds])
      expect(fadeIn.slice(1)).toEqual([start, plan.seconds])
      expect(fadeIn[0][64] ** 2 + Array.from(fadeOut[0])[64]! ** 2).toBeCloseTo(1)
      expect(boundary).not.toHaveBeenCalled()
      boundary.mockImplementation(() => clock.commit(from.element, to.element, from.url, to.url))
      context.currentTime = start + 0.25
      vi.advanceTimersByTime(650)
      expect(boundary).toHaveBeenCalledOnce()
      expect(clock.position(to.element)).toBeCloseTo(plan.offset + 0.25)
      expect(progress).toHaveBeenLastCalledWith(0.25 / plan.seconds)
      context.currentTime = start + plan.seconds
      vi.advanceTimersByTime(32)
      expect(from.element.pause).toHaveBeenCalledOnce()
      expect(progress).toHaveBeenLastCalledWith(1)
    } finally {
      clock.reset()
      vi.useRealTimers()
    }
  })

  it('cancels a reserved smart mix before the cue and restores native output', async () => {
    const { clock, from, to, sources, boundary } = setup()
    const plan = { startAt: 8.36, offset: 0, seconds: 1 }
    clock.update(from, to, 3, plan)
    await vi.waitFor(() => expect(clock.fallbackReason()).toMatch(/及时预约/))
    clock.update(from, to, 2, plan)
    clock.reset()
    expect(sources[0]!.stop).toHaveBeenCalledOnce()
    expect(from.output.native.cancelScheduledValues).toHaveBeenCalledWith(0)
    expect(from.output.native.value).toBe(1)
    expect(clock.mixing()).toBe(false)
    expect(boundary).not.toHaveBeenCalled()
  })
  it('cannot arm a previous pair after a seek cancels its in-flight decode', async () => {
    const { clock, from, to, read, sources } = setup()
    let resume!: () => void
    const decode = read.getMockImplementation()!
    read.mockImplementationOnce(async (...args) => {
      const result = await decode(...args)
      await new Promise<void>((resolve) => {
        resume = resolve
      })
      return result
    })
    clock.update(from, to, 8)
    await vi.waitFor(() => expect(resume).toBeTypeOf('function'))
    clock.reset()
    resume()
    await new Promise<void>((resolve) => queueMicrotask(resolve))
    expect(read).toHaveBeenCalledTimes(1)
    expect(read.mock.calls[0]![4].aborted).toBe(true)
    expect(clock.armed(from.element)).toBe(false)
    expect(sources).toHaveLength(0)
  })

  it('aligns the native waveform and schedules consecutive buffers before the JS handoff', async () => {
    const { clock, from, to, context, sources, boundary, ended, prepare, read } = setup()
    await prepare()
    clock.update(from, to, 2)
    expect(sources[0]!.start).toHaveBeenCalledWith(30.025, 2.025)
    expect(sources[1]!.start).toHaveBeenCalledWith(32, 0)
    expect(clock.armed(from.element)).toBe(true)
    context.currentTime = 32.18
    sources[0]!.onended!()
    expect(boundary).toHaveBeenCalledWith(from.element, to.element)
    expect(clock.commit(from.element, to.element, from.url, 'replaced-source')).toBe(false)
    expect(clock.commit(from.element, to.element, from.url, to.url)).toBe(true)
    expect(clock.position(to.element)).toBeCloseTo(0.18)
    clock.update(to, from, 3)
    await new Promise<void>((resolve) => queueMicrotask(resolve))
    expect(read.mock.calls.map((call) => call[3])).toEqual([true, false, false])
    context.currentTime = 34.4
    clock.update(to, from, 1.6)
    expect(sources[2]!.start).toHaveBeenCalledWith(36, 0)
    clock.reset()
    expect(sources[1]!.stop).toHaveBeenCalled()
    expect(sources[2]!.stop).toHaveBeenCalled()
    expect(ended).not.toHaveBeenCalled()
  })

  it('keeps native audio when PCM cannot be aligned and cancels suspended output', async () => {
    const { clock, from, to, context, probe, sources, prepare } = setup()
    await prepare()
    const original = probe.samples
    probe.samples = new Float32Array(original.length)
    clock.update(from, to, 2)
    expect(sources).toHaveLength(0)
    probe.samples = original
    clock.update(from, to, 2)
    context.state = 'suspended'
    context.dispatchEvent(new Event('statechange'))
    expect(clock.armed(from.element)).toBe(false)
    expect(clock.position(from.element)).toBeNull()
    for (const source of sources) expect(source.stop).toHaveBeenCalledOnce()
  })
})
