import { luminance, toLab, type Lab } from './oklab'

const MAX_COLORS = 10
const ITERATIONS = 10
const MERGE_DISTANCE = 0.05

export interface Swatch extends Lab {
  weight: number
  /** 归一化的色块重心，保留封面构图。 */
  x: number
  y: number
  /** 4×4 区域占用位图，区分散布的底色和只出现在角落的小色块。 */
  regions: number
  center: number
}

export interface CoverColors {
  colors: Swatch[]
  mean: Swatch
  luminance: number
}

function empty(): Swatch {
  return { l: 0, a: 0, b: 0, weight: 0, x: 0, y: 0, center: 0, regions: 0 }
}

function add(sum: Swatch, sample: Swatch): void {
  sum.l += sample.l * sample.weight
  sum.a += sample.a * sample.weight
  sum.b += sample.b * sample.weight
  sum.x += sample.x * sample.weight
  sum.y += sample.y * sample.weight
  sum.center += sample.center * sample.weight
  sum.weight += sample.weight
  sum.regions |= sample.regions
}

function normalize(sum: Swatch): Swatch {
  sum.l /= sum.weight
  sum.a /= sum.weight
  sum.b /= sum.weight
  sum.x /= sum.weight
  sum.y /= sum.weight
  sum.center /= sum.weight
  return sum
}

function distanceSquared(x: Lab, y: Lab): number {
  return (x.l - y.l) ** 2 + (x.a - y.a) ** 2 + (x.b - y.b) ** 2
}

/** 从距均值最远的实色开始。每轮只需更新到最新中心的距离，不引入随机种子。 */
function seed(samples: Swatch[], mean: Lab): Swatch[] {
  const centers: Swatch[] = []
  const nearest = new Float64Array(samples.length).fill(Infinity)
  while (centers.length < MAX_COLORS) {
    const last = centers.at(-1)
    let best = -1
    let next = samples[0]!
    for (let i = 0; i < samples.length; i++) {
      const sample = samples[i]!
      let d = distanceSquared(sample, last ?? mean)
      if (last) {
        d = Math.min(nearest[i]!, d)
        nearest[i] = d
      }
      const score = d * sample.weight
      if (score > best) {
        next = sample
        best = score
      }
    }
    if (last && best < MERGE_DISTANCE ** 2) break
    centers.push(next)
  }
  return centers
}

function cluster(samples: Swatch[], mean: Lab): Swatch[] {
  let centers = seed(samples, mean)
  for (let pass = 0; pass < ITERATIONS; pass++) {
    const sums = centers.map(empty)
    for (const sample of samples) {
      let nearest = 0
      let distance = Infinity
      for (let i = 0; i < centers.length; i++) {
        const d = distanceSquared(sample, centers[i]!)
        if (d < distance) {
          nearest = i
          distance = d
        }
      }
      add(sums[nearest]!, sample)
    }
    const previous = centers
    centers = sums.filter((sum) => sum.weight > 0).map(normalize)
    if (
      previous.length === centers.length &&
      centers.every((color, i) => distanceSquared(color, previous[i]!) < 1e-6)
    )
      break
  }

  // 先合并最相近的色块，再重新比较质心，避免累加一串渐变后把两端也吞掉。
  for (;;) {
    let closest = MERGE_DISTANCE ** 2
    let first = -1
    let second = -1
    for (let i = 0; i < centers.length; i++) {
      for (let j = i + 1; j < centers.length; j++) {
        const d = distanceSquared(centers[i]!, centers[j]!)
        if (d < closest) {
          closest = d
          first = i
          second = j
        }
      }
    }
    if (first === -1) return centers
    const sum = empty()
    add(sum, centers[first]!)
    add(sum, centers[second]!)
    centers[first] = normalize(sum)
    centers.splice(second, 1)
  }
}

export function coverColors(
  pixels: Uint8ClampedArray | Uint8Array,
  width: number,
  height: number,
): CoverColors | null {
  if (
    !Number.isInteger(width) ||
    !Number.isInteger(height) ||
    width <= 0 ||
    height <= 0 ||
    pixels.length !== width * height * 4
  )
    return null
  const samples: Swatch[] = []
  const sum = empty()
  let brightness = 0
  for (let i = 0; i < pixels.length; i += 4) {
    const weight = pixels[i + 3]! / 255
    if (!weight) continue
    const x = (((i / 4) % width) + 0.5) / width
    const y = (Math.floor(i / 4 / width) + 0.5) / height
    const rgb = { r: pixels[i]!, g: pixels[i + 1]!, b: pixels[i + 2]! }
    const sample = {
      ...toLab(rgb),
      weight,
      x,
      y,
      center: 1 - 2 * ((x - 0.5) ** 2 + (y - 0.5) ** 2),
      regions: 1 << (Math.floor(y * 4) * 4 + Math.floor(x * 4)),
    }
    add(sum, sample)
    samples.push(sample)
    brightness += luminance(rgb) * weight
  }
  if (!sum.weight) return null
  const mean = normalize(sum)
  // 遮罩覆盖整张画布。半透明区域下方是深色底板，按实际面积计算明暗。
  return { colors: cluster(samples, mean), mean, luminance: brightness / (width * height) }
}
