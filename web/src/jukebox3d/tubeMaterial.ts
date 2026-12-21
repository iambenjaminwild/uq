/**
 * tubeMaterial — the glitter glass-tube shader. One ShaderMaterial per tube
 * core; a fresnel glass rim over a pink→violet ramp that runs along the tube
 * (uv.x = path direction for TubeGeometry), a chase band that rides it while
 * playing, hash-noise glitter at ~6Hz and a soft 1.9Hz pulse. Output is
 * pre-tonemap and brighter than 1 so only the cores bloom.
 */
import * as THREE from 'three';

export const TUBE_VERT = /* glsl */ `
  varying vec2 vUv;
  varying vec3 vN;
  varying vec3 vV;
  void main() {
    vUv = uv;
    vN = normalize(normalMatrix * normal);
    vec4 mv = modelViewMatrix * vec4(position, 1.0);
    vV = normalize(-mv.xyz);
    gl_Position = projectionMatrix * mv;
  }
`;

export const TUBE_FRAG = /* glsl */ `
  uniform float uTime;
  uniform float uPlaying;   // damped 0→1
  uniform float uBeat;      // soft 1.9Hz pulse (or analyser level with ?jbaudio=1)
  uniform float uAnim;      // 0 under prefers-reduced-motion (static glow)
  varying vec2 vUv;
  varying vec3 vN;
  varying vec3 vV;

  vec3 ramp(float t) {
    vec3 c0 = vec3(1.00, 0.30, 0.55); // pink
    vec3 c1 = vec3(1.00, 0.55, 0.15); // orange
    vec3 c2 = vec3(1.00, 0.85, 0.25); // yellow
    vec3 c3 = vec3(0.25, 0.95, 0.45); // green
    vec3 c4 = vec3(0.15, 0.75, 1.00); // cyan
    vec3 c5 = vec3(0.62, 0.35, 1.00); // violet
    if (t < 0.2) return mix(c0, c1, t / 0.2);
    if (t < 0.4) return mix(c1, c2, (t - 0.2) / 0.2);
    if (t < 0.6) return mix(c2, c3, (t - 0.4) / 0.2);
    if (t < 0.8) return mix(c3, c4, (t - 0.6) / 0.2);
    return mix(c4, c5, (t - 0.8) / 0.2);
  }

  float hash(vec2 p) { return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453); }

  void main() {
    vec3 col = ramp(fract(vUv.x));
    // chase band travels along the tube while playing
    float chase = uAnim * smoothstep(0.10, 0.0, abs(fract(vUv.x + uTime * 0.30) - 0.5));
    // glitter: tiny cells that blink at ~6Hz
    vec2 cell = floor(vUv * vec2(240.0, 48.0));
    float sp = step(0.982, hash(cell + floor(uTime * 6.0) * 0.113)) * uAnim;
    // gentle 1.9Hz pulse, stronger while playing — brightness only, no hue shift
    float pulse = 1.0 + uBeat * (0.18 + 0.30 * uPlaying);
    float intensity = (1.15 + 0.55 * uPlaying + chase * (0.5 + 0.8 * uPlaying) + sp * 1.6) * pulse;
    vec3 rgb = col * intensity;
    // fresnel glass rim
    float fres = pow(1.0 - abs(dot(normalize(vN), normalize(vV))), 2.2);
    rgb += vec3(1.0, 0.98, 0.92) * fres * 0.9;
    gl_FragColor = vec4(rgb, 0.96);
  }
`;

export function makeTubeMaterial(): THREE.ShaderMaterial {
  return new THREE.ShaderMaterial({
    vertexShader: TUBE_VERT,
    fragmentShader: TUBE_FRAG,
    uniforms: {
      uTime: { value: 0 },
      uPlaying: { value: 0 },
      uBeat: { value: 0 },
      uAnim: { value: 1 },
    },
    transparent: true,
    depthWrite: false,
    toneMapped: false,
  });
}
