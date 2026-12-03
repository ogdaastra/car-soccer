/** Per-effect graphics options, and the presets the Fast / Balanced / High buttons apply. */

export type FxLevel = 'off' | 'low' | 'high';
export type TextureLevel = 'low' | 'medium' | 'high';
export type QualityPreset = 'performance' | 'balanced' | 'high';

export interface GraphicsDetail {
  rays: FxLevel;
  bloom: FxLevel;
  reflections: FxLevel;
  shadows: FxLevel;
  textures: TextureLevel;
}

export type TimeOfDay = 'dawn' | 'day' | 'sunset' | 'night';
export const TIMES_OF_DAY: readonly TimeOfDay[] = ['dawn', 'day', 'sunset', 'night'];

export function detailForPreset(q: QualityPreset): GraphicsDetail {
  if (q === 'performance') return { rays: 'off', bloom: 'off', reflections: 'off', shadows: 'off', textures: 'low' };
  if (q === 'balanced') return { rays: 'low', bloom: 'low', reflections: 'low', shadows: 'off', textures: 'medium' };
  return { rays: 'high', bloom: 'high', reflections: 'high', shadows: 'high', textures: 'high' };
}

const FX: readonly FxLevel[] = ['off', 'low', 'high'];
const TEX: readonly TextureLevel[] = ['low', 'medium', 'high'];

export function sanitizeDetail(v: unknown, fallback: GraphicsDetail): GraphicsDetail {
  const o = (v && typeof v === 'object' ? v : {}) as Record<string, unknown>;
  const fx = (k: keyof GraphicsDetail) => (FX.includes(o[k] as FxLevel) ? (o[k] as FxLevel) : (fallback[k] as FxLevel));
  return {
    rays: fx('rays'),
    bloom: fx('bloom'),
    reflections: fx('reflections'),
    shadows: fx('shadows'),
    textures: TEX.includes(o.textures as TextureLevel) ? (o.textures as TextureLevel) : fallback.textures,
  };
}

/** The time of day each map looks like by default. */
export function nativeTimeOfDay(theme: 'day' | 'night' | 'neon' | 'snow'): TimeOfDay {
  return theme === 'night' || theme === 'neon' ? 'night' : 'day';
}
