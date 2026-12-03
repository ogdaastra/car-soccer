import * as THREE from 'three';

/**
 * Materials for the boost pads: energy-core orbs, rotating dashed rings, machined pad plates
 * with glowing grooves and soft light columns over the big pads. All work with InstancedMesh.
 */

/** Shared clock for every pad material; advanced by the arena each frame. */
export const PAD_TIME = { value: 0 };

const INSTANCE_POS = /* glsl */ `
  vec4 lp = vec4(position, 1.0);
  #ifdef USE_INSTANCING
    vec4 wp = modelMatrix * instanceMatrix * lp;
    vec3 wn = normalize(mat3(modelMatrix) * mat3(instanceMatrix) * normal);
  #else
    vec4 wp = modelMatrix * lp;
    vec3 wn = normalize(mat3(modelMatrix) * normal);
  #endif
`;

/** Glowing energy core: hot centre, bright fresnel rim, slow bands flowing up through it. */
export function createOrbMaterial(deep: number, hot: number, seed = 0): THREE.ShaderMaterial {
  return new THREE.ShaderMaterial({
    uniforms: {
      uTime: PAD_TIME,
      uDeep: { value: new THREE.Color(deep) },
      uHot: { value: new THREE.Color(hot) },
      uSeed: { value: seed },
    },
    vertexShader: /* glsl */ `
      varying vec3 vN;
      varying vec3 vW;
      varying vec3 vL;
      void main() {
        ${INSTANCE_POS}
        vN = wn;
        vW = wp.xyz;
        vL = position;
        gl_Position = projectionMatrix * viewMatrix * wp;
      }
    `,
    fragmentShader: /* glsl */ `
      uniform float uTime;
      uniform vec3 uDeep;
      uniform vec3 uHot;
      uniform float uSeed;
      varying vec3 vN;
      varying vec3 vW;
      varying vec3 vL;
      void main() {
        vec3 v = normalize(cameraPosition - vW);
        float nv = abs(dot(normalize(vN), v));
        float fres = pow(1.0 - nv, 2.4);
        float ang = atan(vL.z, vL.x);
        float flow = sin(vL.y * 0.22 - uTime * 3.2 + ang * 3.0 + uSeed)
                   * sin(vL.y * 0.11 + uTime * 1.7 - ang * 2.0);
        float bands = smoothstep(0.15, 0.85, flow * 0.5 + 0.5);
        vec3 col = mix(uDeep, uHot, nv * nv * 0.85 + bands * 0.3);
        col *= 0.75 + bands * 0.35;
        col += uHot * fres * 1.6;
        col += vec3(1.0, 0.97, 0.88) * pow(nv, 6.0) * 0.55;
        gl_FragColor = vec4(col, 1.0);
        #include <tonemapping_fragment>
        #include <colorspace_fragment>
      }
    `,
  });
}

/** Ring around a pad: soft edges and dashes that chase around it, tinted by instance colour. */
export function createRingMaterial(inner: number, outer: number, dashes: number): THREE.ShaderMaterial {
  return new THREE.ShaderMaterial({
    uniforms: {
      uTime: PAD_TIME,
      uInner: { value: inner },
      uOuter: { value: outer },
      uDashes: { value: dashes },
    },
    transparent: true,
    depthWrite: false,
    side: THREE.DoubleSide,
    vertexShader: /* glsl */ `
      varying vec3 vL;
      varying vec3 vC;
      void main() {
        ${INSTANCE_POS}
        vL = position;
        #ifdef USE_INSTANCING_COLOR
          vC = instanceColor;
        #else
          vC = vec3(1.0);
        #endif
        gl_Position = projectionMatrix * viewMatrix * wp;
      }
    `,
    fragmentShader: /* glsl */ `
      uniform float uTime;
      uniform float uInner;
      uniform float uOuter;
      uniform float uDashes;
      varying vec3 vL;
      varying vec3 vC;
      void main() {
        float r = length(vL.xz);
        float t = clamp((r - uInner) / (uOuter - uInner), 0.0, 1.0);
        float edge = smoothstep(0.0, 0.18, t) * smoothstep(1.0, 0.7, t);
        float ang = atan(vL.z, vL.x) / 6.2831853 + 0.5;
        float d = fract(ang * uDashes - uTime * 0.35);
        float dash = smoothstep(0.0, 0.08, d) * smoothstep(0.62, 0.5, d);
        float thin = smoothstep(0.42, 0.5, t) * smoothstep(0.62, 0.54, t);
        float a = edge * (0.35 + dash * 0.65) + thin * 0.5;
        vec3 col = vC * (0.8 + dash * 0.7);
        gl_FragColor = vec4(col, clamp(a, 0.0, 1.0));
        #include <tonemapping_fragment>
        #include <colorspace_fragment>
      }
    `,
  });
}

/**
 * Machined metal pad plate. The top face gets glowing concentric grooves and spokes
 * (radius in object units).
 */
export function createPadBaseMaterial(radius: number, glow: number): THREE.MeshStandardMaterial {
  const mat = new THREE.MeshStandardMaterial({ color: 0x232c38, metalness: 0.72, roughness: 0.34 });
  mat.onBeforeCompile = (shader) => {
    shader.uniforms.uPadR = { value: radius };
    shader.uniforms.uPadGlow = { value: new THREE.Color(glow) };
    shader.uniforms.uTime = PAD_TIME;
    shader.vertexShader = shader.vertexShader
      .replace('#include <common>', '#include <common>\nvarying vec3 vPadL;\nvarying float vPadUp;')
      .replace('#include <begin_vertex>', '#include <begin_vertex>\nvPadL = position;\nvPadUp = normal.y;');
    shader.fragmentShader = shader.fragmentShader
      .replace(
        '#include <common>',
        '#include <common>\nvarying vec3 vPadL;\nvarying float vPadUp;\nuniform float uPadR;\nuniform vec3 uPadGlow;\nuniform float uTime;'
      )
      .replace(
        '#include <emissivemap_fragment>',
        `#include <emissivemap_fragment>
        {
          float rr = length(vPadL.xz) / uPadR;
          float top = step(0.5, vPadUp);
          float g1 = smoothstep(0.035, 0.0, abs(rr - 0.86));
          float g2 = smoothstep(0.025, 0.0, abs(rr - 0.58));
          float ang = atan(vPadL.z, vPadL.x);
          float spokes = smoothstep(0.06, 0.0, abs(sin(ang * 3.0))) * step(0.6, rr) * step(rr, 0.84);
          float pulse = 0.75 + 0.25 * sin(uTime * 2.4 - rr * 6.0);
          totalEmissiveRadiance += uPadGlow * top * (g1 * 1.1 + g2 * 0.7 + spokes * 0.5) * pulse;
          // darker inset dish in the middle
          diffuseColor.rgb *= mix(1.0, 0.55, top * smoothstep(0.6, 0.5, rr));
        }`
      );
  };
  return mat;
}

/** Soft vertical light column for active big pads. */
export function createBeamMaterial(color: number): THREE.ShaderMaterial {
  return new THREE.ShaderMaterial({
    uniforms: { uTime: PAD_TIME, uColor: { value: new THREE.Color(color) } },
    transparent: true,
    depthWrite: false,
    blending: THREE.AdditiveBlending,
    side: THREE.DoubleSide,
    vertexShader: /* glsl */ `
      varying float vH;
      varying vec3 vN;
      varying vec3 vW;
      void main() {
        ${INSTANCE_POS}
        vH = uv.y;
        vN = wn;
        vW = wp.xyz;
        gl_Position = projectionMatrix * viewMatrix * wp;
      }
    `,
    fragmentShader: /* glsl */ `
      uniform float uTime;
      uniform vec3 uColor;
      varying float vH;
      varying vec3 vN;
      varying vec3 vW;
      void main() {
        vec3 v = normalize(cameraPosition - vW);
        float edge = pow(abs(dot(normalize(vN), v)), 1.5);
        float fade = pow(1.0 - vH, 2.2);
        float rise = 0.75 + 0.25 * sin(vH * 24.0 - uTime * 4.0);
        float a = edge * fade * rise * 0.28;
        gl_FragColor = vec4(uColor * a, 1.0);
      }
    `,
  });
}
