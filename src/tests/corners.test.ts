import { describe, expect, it } from 'vitest'
import { cornerVariables, sanitizeCornerRadii } from '../core/theme/corners'

describe('player corner radii', () => {
  it('retains the layout presets for legacy settings', () => {
    const radii = sanitizeCornerRadii()
    expect(radii).toEqual({ cover: null, button: 50, progress: 50, panel: null, card: null })
    expect(cornerVariables(radii)['--player-cover-radius']).toBeUndefined()
    expect(cornerVariables(radii)['--player-cover-shape']).toBeUndefined()
    expect(cornerVariables(radii)['--player-panel-radius']).toBeUndefined()
    expect(cornerVariables(radii)['--player-card-radius']).toBeUndefined()
    expect(cornerVariables(radii)['--player-control-scale']).toBe(1)
  })

  it('clamps persisted values and rejects malformed fields independently', () => {
    expect(sanitizeCornerRadii({ cover: -3, button: Infinity, panel: 91, card: 5.7 })).toEqual({
      cover: 0,
      button: 50,
      progress: 50,
      panel: 40,
      card: 6,
    })
    expect(sanitizeCornerRadii(JSON.parse('{"cover":"9","progress":null,"panel":null}'))).toEqual(
      sanitizeCornerRadii(),
    )
  })

  it('keeps square corners and scales the track radius with the track height', () => {
    expect(cornerVariables({ cover: 0, button: 12, progress: 25, panel: 0, card: 6 })).toEqual({
      '--player-cover-radius': '0%',
      '--player-cover-shape': 'round',
      '--player-button-radius': '12%',
      '--player-control-scale': 0.24,
      '--player-progress-roundness': 0.25,
      '--player-panel-radius': '0px',
      '--player-card-radius': '6px',
    })
  })
})
