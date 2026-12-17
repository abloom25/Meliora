// 封面、方形按钮和进度条按短边比例取值，面板和卡片使用像素。
// null 保留各布局自己的圆角，避免用户只调整一项时其他项也跟着改变。
export const CORNER_LIMITS = { cover: 50, button: 50, progress: 50, panel: 40, card: 24 } as const

export interface CornerRadii {
  cover: number | null
  button: number
  progress: number
  panel: number | null
  card: number | null
}

export function sanitizeCornerRadii(saved?: Partial<CornerRadii> | null): CornerRadii {
  function read(key: keyof CornerRadii) {
    const value = saved?.[key]
    return typeof value === 'number' && Number.isFinite(value)
      ? Math.max(0, Math.min(CORNER_LIMITS[key], Math.round(value)))
      : null
  }
  return {
    cover: read('cover'),
    button: read('button') ?? 50,
    progress: read('progress') ?? 50,
    panel: read('panel'),
    card: read('card'),
  }
}

export function cornerVariables(radii: CornerRadii) {
  return {
    '--player-cover-radius': radii.cover === null ? undefined : `${radii.cover}%`,
    '--player-cover-shape': radii.cover === null ? undefined : 'round',
    '--player-button-radius': `${radii.button}%`,
    // 长条控件按原有半径等比缩放，直接用百分比会把标签和输入框拉成椭圆。
    '--player-control-scale': radii.button / CORNER_LIMITS.button,
    '--player-progress-roundness': radii.progress / 100,
    '--player-panel-radius': radii.panel === null ? undefined : `${radii.panel}px`,
    '--player-card-radius': radii.card === null ? undefined : `${radii.card}px`,
  }
}
