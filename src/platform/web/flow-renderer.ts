import type { createFlowMotion } from '../../core/motion/flow'
import { FLOW_SIZE } from '../../core/theme/flow-cover'
import fragment from './flow.frag?raw'

// 一个覆盖整个视口的三角形。纹理和封面采样都从左上角开始。
const VERTEX = `#version 300 es
out vec2 uv;
void main() {
  vec2 p = vec2((gl_VertexID << 1) & 2, gl_VertexID & 2);
  uv = vec2(p.x, 1. - p.y);
  gl_Position = vec4(p * 2. - 1., 0., 1.);
}`

export interface FlowAppearance {
  blur: number
  texture: number
  saturation: number
  brightness: number
}

type FlowFrame = ReturnType<typeof createFlowMotion>['state']

export interface FlowRenderer {
  upload: (from: Uint8Array, to: Uint8Array) => void
  draw: (motion: FlowFrame, settings: FlowAppearance, progress: number) => void
  dispose: () => void
}

function compile(gl: WebGL2RenderingContext, type: number, source: string): WebGLShader {
  const shader = gl.createShader(type)
  if (!shader) throw new Error('无法创建背景着色器')
  gl.shaderSource(shader, source)
  gl.compileShader(shader)
  if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS)) {
    const reason = gl.getShaderInfoLog(shader)
    gl.deleteShader(shader)
    throw new Error(reason || '背景着色器编译失败')
  }
  return shader
}

export function createFlowRenderer(canvas: HTMLCanvasElement): FlowRenderer | null {
  const gl = canvas.getContext('webgl2', {
    alpha: false,
    antialias: false,
    depth: false,
    stencil: false,
    powerPreference: 'low-power',
  })
  if (!gl) return null
  const program = gl.createProgram()
  if (!program) return null
  const textures: WebGLTexture[] = []
  function dispose(): void {
    gl?.useProgram(null)
    textures.forEach((texture) => gl?.deleteTexture(texture))
    gl?.deleteProgram(program)
  }
  try {
    for (const [type, source] of [
      [gl.VERTEX_SHADER, VERTEX],
      [gl.FRAGMENT_SHADER, fragment],
    ] as const) {
      const shader = compile(gl, type, source)
      gl.attachShader(program, shader)
      gl.deleteShader(shader)
    }
    gl.linkProgram(program)
    if (!gl.getProgramParameter(program, gl.LINK_STATUS))
      throw new Error(gl.getProgramInfoLog(program) || '背景着色器链接失败')
    gl.useProgram(program)
    const uniform = (name: string) => gl.getUniformLocation(program, name)
    const motion = uniform('motion')
    const appearance = uniform('appearance')
    const aspect = uniform('aspect')
    const progress = uniform('progress')
    const target = gl.TEXTURE_2D_ARRAY
    // 半浮点纹理可保留缩小、插值时的中间色阶。无浮点渲染能力时沿用 RGBA8。
    let halfFloat = Boolean(gl.getExtension('EXT_color_buffer_float'))
    const values = new Float32Array(FLOW_SIZE * FLOW_SIZE * 4 * 2)
    function writeTexture(data: Uint8Array): void {
      if (!gl) return
      if (halfFloat) {
        for (let i = 0; i < data.length; i++) values[i] = data[i]! / 255
        gl.texImage3D(target, 0, gl.RGBA16F, FLOW_SIZE, FLOW_SIZE, 2, 0, gl.RGBA, gl.FLOAT, values)
        gl.generateMipmap(target)
        if (gl.getError() === gl.NO_ERROR) return
        halfFloat = false
      }
      gl.texImage3D(
        target,
        0,
        gl.RGBA8,
        FLOW_SIZE,
        FLOW_SIZE,
        2,
        0,
        gl.RGBA,
        gl.UNSIGNED_BYTE,
        data,
      )
      gl.generateMipmap(target)
    }
    for (const name of ['previousCover', 'currentCover']) {
      const texture = gl.createTexture()
      if (!texture) throw new Error('无法创建背景纹理')
      const index = textures.length
      textures.push(texture)
      gl.activeTexture(gl.TEXTURE0 + index)
      gl.bindTexture(target, texture)
      gl.texParameteri(target, gl.TEXTURE_WRAP_S, gl.MIRRORED_REPEAT)
      gl.texParameteri(target, gl.TEXTURE_WRAP_T, gl.MIRRORED_REPEAT)
      gl.texParameteri(target, gl.TEXTURE_MAG_FILTER, gl.LINEAR)
      gl.texParameteri(target, gl.TEXTURE_MIN_FILTER, gl.LINEAR_MIPMAP_LINEAR)
      gl.uniform1i(uniform(name), index)
    }
    return {
      upload(from, to) {
        for (const [index, data] of [from, to].entries()) {
          gl.activeTexture(gl.TEXTURE0 + index)
          writeTexture(data)
        }
        if (gl.getError() !== gl.NO_ERROR) throw new Error('无法载入背景纹理')
      },
      draw(frame, settings, amount) {
        gl.viewport(0, 0, canvas.width, canvas.height)
        gl.uniform1f(aspect, Math.min(2.4, Math.max(0.42, canvas.width / canvas.height)))
        gl.uniform1f(progress, amount)
        gl.uniform4f(motion, frame.time, frame.pulse, frame.energy, frame.sheen)
        gl.uniform4f(
          appearance,
          (settings.blur - 45) / 85,
          settings.texture,
          settings.saturation,
          settings.brightness,
        )
        gl.drawArrays(gl.TRIANGLES, 0, 3)
      },
      dispose,
    }
  } catch (error) {
    dispose()
    if (import.meta.env.DEV) console.warn('流光背景不可用，已回退到经典封面', error)
    return null
  }
}
