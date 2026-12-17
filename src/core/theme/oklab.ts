/** sRGB 输入输出为 8 位整数。OKLab 的 L 为 0…1，a/b 保留浮点精度。 */
export interface RGB {
  r: number
  g: number
  b: number
}

export interface Lab {
  l: number
  a: number
  b: number
}

const LINEAR = Float64Array.from({ length: 256 }, (_, byte) => {
  const x = byte / 255
  return x <= 0.04045 ? x / 12.92 : ((x + 0.055) / 1.055) ** 2.4
})

function encode(x: number): number {
  const c = x <= 0.0031308 ? 12.92 * x : 1.055 * x ** (1 / 2.4) - 0.055
  return Math.round(Math.min(1, Math.max(0, c)) * 255)
}

export function luminance({ r, g, b }: RGB): number {
  return 0.2126 * LINEAR[r]! + 0.7152 * LINEAR[g]! + 0.0722 * LINEAR[b]!
}

// D65 变换矩阵见 https://bottosson.github.io/posts/oklab/
export function toLab({ r, g, b }: RGB): Lab {
  const red = LINEAR[r]!
  const green = LINEAR[g]!
  const blue = LINEAR[b]!
  const l = Math.cbrt(0.4122214708 * red + 0.5363325363 * green + 0.0514459929 * blue)
  const m = Math.cbrt(0.2119034982 * red + 0.6806995451 * green + 0.1073969566 * blue)
  const s = Math.cbrt(0.0883024619 * red + 0.2817188376 * green + 0.6299787005 * blue)
  return {
    l: 0.2104542553 * l + 0.793617785 * m - 0.0040720468 * s,
    a: 1.9779984951 * l - 2.428592205 * m + 0.4505937099 * s,
    b: 0.0259040371 * l + 0.7827717662 * m - 0.808675766 * s,
  }
}

function toLinear(lightness: number, a: number, b: number): RGB {
  const l = (lightness + 0.3963377774 * a + 0.2158037573 * b) ** 3
  const m = (lightness - 0.1055613458 * a - 0.0638541728 * b) ** 3
  const s = (lightness - 0.0894841775 * a - 1.291485548 * b) ** 3
  return {
    r: 4.0767416621 * l - 3.3077115913 * m + 0.2309699292 * s,
    g: -1.2684380046 * l + 2.6097574011 * m - 0.3413193965 * s,
    b: -0.0041960863 * l - 0.7034186147 * m + 1.707614701 * s,
  }
}

function inGamut({ r, g, b }: RGB): boolean {
  return r >= 0 && r <= 1 && g >= 0 && g <= 1 && b >= 0 && b <= 1
}

export function chroma(color: Lab): number {
  return Math.hypot(color.a, color.b)
}

/** 固定 OKLCH 的 L 和色相，沿 a/b 单位向量二分压缩色度，避免单独裁剪通道造成偏色。 */
export function tone(source: Lab, lightness: number, targetChroma: number): RGB {
  const c = chroma(source)
  const a = c > 1e-6 ? source.a / c : 0
  const b = c > 1e-6 ? source.b / c : 0
  let result = toLinear(lightness, a * targetChroma, b * targetChroma)
  if (!inGamut(result)) {
    let low = 0
    let high = targetChroma
    for (let i = 0; i < 10; i++) {
      const mid = (low + high) / 2
      if (inGamut(toLinear(lightness, a * mid, b * mid))) low = mid
      else high = mid
    }
    result = toLinear(lightness, a * low, b * low)
  }
  return { r: encode(result.r), g: encode(result.g), b: encode(result.b) }
}
