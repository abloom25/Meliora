import { measureMixSilence, type MixSilence } from '../audio/smart-mix'

/** Smart mix only needs entry and exit cues. Keep the largest signed sample
 * per six-frame group so that a brief attack cannot be mistaken for silence. */
export function createMixEdges(rate: number, head: boolean, tail: boolean) {
  const reduced = rate / 6
  const intro = head ? [new Float32Array(reduced * 15), new Float32Array(reduced * 15)] : []
  const outro = tail ? [new Float32Array(reduced * 24), new Float32Array(reduced * 24)] : []
  let count = 0
  let group = 0
  let left = 0
  let right = 0
  function save(): void {
    if (head && count < intro[0]!.length) {
      intro[0]![count] = left
      intro[1]![count] = right
    }
    if (tail) {
      const i = count % outro[0]!.length
      outro[0]![i] = left
      outro[1]![i] = right
    }
    count++
    group = left = right = 0
  }
  return {
    push(stereo: Float32Array): void {
      if (!tail && (!head || count >= intro[0]!.length)) return
      for (let i = 0; i < stereo.length; i += 2) {
        if (Math.abs(stereo[i]!) > Math.abs(left)) left = stereo[i]!
        if (Math.abs(stereo[i + 1]!) > Math.abs(right)) right = stereo[i + 1]!
        if (++group === 6) save()
      }
    },
    finish(atEnd: boolean): MixSilence | undefined {
      if (group) save()
      if (!count || (!head && (!tail || !atEnd))) return
      const start = head
        ? measureMixSilence(
            intro.map((c) => c.subarray(0, count)),
            reduced,
          )
        : null
      const end =
        tail && atEnd
          ? measureMixSilence(
              outro.map((c) => {
                if (count <= c.length) return c.subarray(0, count)
                const from = count % c.length
                const ordered = new Float32Array(c.length)
                ordered.set(c.subarray(from))
                ordered.set(c.subarray(0, from), c.length - from)
                return ordered
              }),
              reduced,
            )
          : null
      return {
        leading: start?.leading ?? 0,
        trailing: end?.trailing ?? 0,
        fadeTail: end?.fadeTail,
        edgePower: {
          step: 0.05,
          head: start?.edgePower?.head ?? [],
          tail: end?.edgePower?.tail ?? [],
        },
      }
    },
  }
}

export function combineMixEdges(
  previous?: MixSilence,
  incoming?: MixSilence,
): MixSilence | undefined {
  if (!incoming?.edgePower || !previous?.edgePower) return incoming ?? previous
  const first = incoming.edgePower.head.length ? incoming : previous
  const last = incoming.edgePower.tail.length ? incoming : previous
  return {
    leading: first.leading,
    trailing: last.trailing,
    fadeTail: last.fadeTail,
    edgePower: { step: 0.05, head: first.edgePower!.head, tail: last.edgePower!.tail },
  }
}
