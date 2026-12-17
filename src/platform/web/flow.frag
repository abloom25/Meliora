#version 300 es
precision highp float;
precision highp sampler2DArray;

in vec2 uv;
out vec4 pixel;

uniform sampler2DArray previousCover;
uniform sampler2DArray currentCover;
uniform float progress;
// time, pulse, sustained energy, treble
uniform vec4 motion;
// softness, texture, saturation, brightness
uniform vec4 appearance;
uniform float aspect;

vec3 sampleCover(sampler2DArray cover, vec2 point, vec2 detail, float lod) {
  vec3 field = textureLod(cover, vec3(point, 0.), 2.7 * appearance.x).rgb;
  vec3 image = textureLod(cover, vec3(detail, 1.), lod).rgb;
  return mix(field, image, appearance.y * (0.76 + 0.18 * motion.y));
}

// Bend the sampling coordinates twice at different scales. Keep the broad
// currents continuous when the music softens or the track changes.
void main() {
  float t = motion.x * 0.245;
  float pulse = motion.y;
  float energy = motion.z;
  float treble = motion.w;
  vec2 p = uv - 0.5;
  vec2 space = p * vec2(sqrt(aspect), inversesqrt(aspect));
  vec2 tide = sin(vec2(3.6, 3.1) * space.yx + vec2(0.87, -0.71) * t + vec2(0.5, 2.3));
  vec2 eddy = cos(4.1 * space + 1.7 * tide.yx + vec2(1.21, 0.93) * t);
  vec2 drift = sin(space.yx * 5.2 + 1.25 * eddy + vec2(-0.75, 1.08) * t);
  vec2 center = vec2(0.24 * cos(0.68 * t), 0.18 * sin(0.91 * t));
  vec2 delta = p - center;
  float local = exp(-5.5 * dot(delta, delta));
  vec2 wave = (0.134 * tide + 0.082 * drift + 0.06 * eddy) * (1. + 0.45 * energy);
  // Sustained bass moves the field. A short hit lights the existing currents
  // without pulling the artwork in and out on every kick.
  wave -= delta * local * (0.12 * energy);
  float wash = 0.5 + 0.5 * (0.6 * tide.y + 0.4 * drift.x);
  float hit = pulse * (0.16 + 0.4 * local + 0.44 * wash);
  vec2 pos = p * 0.94 + wave + 0.5;
  vec2 detail = p * 0.78 + wave * 0.56 + 0.5;
  float lod = 1.4 + appearance.x * 2.18 - 0.65 * hit;
  vec3 color = sampleCover(currentCover, pos, detail, lod);
  if (progress < 1.) {
    color = mix(sampleCover(previousCover, pos, detail, lod), color, progress);
  }

  // Low-frequency shading gives even a black sleeve depth. Only high-energy
  // passages reveal the narrower, pearlescent highlights along a fold.
  float fold = sin(5.3 * space.x - 4.9 * space.y + 1.6 * tide.x + 1.1 * eddy.y - 0.72 * t);
  float mist = 0.5 + 0.5 * (0.64 * fold + 0.36 * drift.y);
  float ridge = pow(max(0., fold), 4.);
  float silk = ridge * (0.04 + 0.35 * energy);
  const vec3 weights = vec3(0.213, 0.715, 0.072);
  float luma = dot(color, weights);
  float sat = appearance.z * (1.13 + 0.26 * hit);
  color = max(vec3(0.), mix(vec3(luma), color, sat));
  float light = 0.46 + 0.61 * mist + 0.13 * eddy.x;
  float dark = 1. - smoothstep(0.07, 0.39, luma);
  color = color * light + (0.018 + mist * (0.066 + 0.115 * dark) + silk * 0.42) * (1. - luma);
  color *= appearance.w;
  // Compress highlights by luminance rather than clipping the brightest channel.
  float y = dot(color, weights);
  color /= 1. + 0.94 * y * y;
  // Light after tone mapping so the attack survives compression. Spend only
  // the available luminance and channel headroom, including on pale covers.
  float response = hit + energy * (0.12 + 0.21 * mist) + treble * 0.36 * ridge;
  float headroom = max(0., 0.54 - dot(color, weights));
  vec3 tint = color + 0.075 * appearance.w;
  vec3 room = clamp(2. * (1. - color), 0., 1.);
  color += tint * room * headroom * (1.65 * min(response, 1.));
  float grain = fract(52.982 * fract(dot(gl_FragCoord.xy, vec2(0.06711, 0.00584)))) - 0.5;
  pixel = vec4(color + grain * (2.4 / 255.), 1.);
}
