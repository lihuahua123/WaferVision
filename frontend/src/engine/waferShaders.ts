import * as THREE from 'three'

/**
 * Custom GLSL Shaders for GPU-accelerated Wafer Die InstancedMesh & Million-Point Cloud rendering.
 * Offloads color palette lookup, heatmap thermal gradient, pulsing defect highlights,
 * die filtering, and cross-section clipping directly to the GPU fragment/vertex stages.
 */

export function createWaferInstancedShaderMaterial(): THREE.ShaderMaterial {
  return new THREE.ShaderMaterial({
    uniforms: {
      uTime: { value: 0 },
      uMode: { value: 0 }, // 0=WaferMap, 1=DefectScatter, 2=Heatmap
      uFilter: { value: 0 }, // 0=All, 1=PassOnly, 2=FailOnly
      uClipX: { value: 12.0 }, // Cross-section clipping plane X coordinate
      uLightDir: { value: new THREE.Vector3(0.45, 0.85, 0.35).normalize() },
    },
    vertexShader: /* glsl */ `
      attribute float aStatus;     // 1.0 = pass, 2.0 = fail
      attribute float aDensity;    // 0.0 .. 1.0 local defect density
      attribute float aHighlight;  // 0.0 = normal, 1.0 = box-selected, 2.0 = active picked

      uniform float uTime;
      uniform int uMode;
      uniform int uFilter;

      varying float vStatus;
      varying float vDensity;
      varying float vHighlight;
      varying vec3 vNormal;
      varying vec3 vWorldPos;
      varying float vVisible;

      void main() {
        vStatus = aStatus;
        vDensity = aDensity;
        vHighlight = aHighlight;

        float vis = 1.0;
        if (uFilter == 1 && aStatus > 1.5) vis = 0.0;
        if (uFilter == 2 && aStatus < 1.5) vis = 0.0;
        if (uMode == 1 && aStatus < 1.5) vis = 0.0;
        vVisible = vis;

        vec3 pos = position;
        // Elevate failed dies slightly in WaferMap / Scatter / Heatmap modes for 3D depth relief
        float yScale = 1.0;
        if (uMode == 2) {
          yScale = 1.0 + aDensity * 5.2;
        } else if (aStatus > 1.5) {
          yScale = 2.4 + 0.35 * sin(uTime * 4.5);
        }
        if (aHighlight > 1.5) {
          yScale += 1.8;
        }
        pos.y *= yScale * vis;

        vec4 worldPosition = modelMatrix * instanceMatrix * vec4(pos, 1.0);
        vWorldPos = worldPosition.xyz;
        vNormal = normalize(mat3(modelMatrix) * mat3(instanceMatrix) * normal);

        gl_Position = projectionMatrix * viewMatrix * worldPosition;
      }
    `,
    fragmentShader: /* glsl */ `
      uniform float uTime;
      uniform int uMode;
      uniform float uClipX;
      uniform vec3 uLightDir;

      varying float vStatus;
      varying float vDensity;
      varying float vHighlight;
      varying vec3 vNormal;
      varying vec3 vWorldPos;
      varying float vVisible;

      vec3 thermalPalette(float t) {
        vec3 c0 = vec3(0.05, 0.24, 0.48); // deep cool blue
        vec3 c1 = vec3(0.04, 0.72, 0.65); // cyan-emerald
        vec3 c2 = vec3(0.96, 0.78, 0.14); // amber
        vec3 c3 = vec3(0.96, 0.18, 0.30); // critical crimson
        if (t < 0.33) return mix(c0, c1, t / 0.33);
        if (t < 0.66) return mix(c1, c2, (t - 0.33) / 0.33);
        return mix(c2, c3, clamp((t - 0.66) / 0.34, 0.0, 1.0));
      }

      void main() {
        if (vVisible < 0.5) discard;
        if (vWorldPos.x > uClipX) discard;

        vec3 baseColor;
        if (uMode == 2) {
          baseColor = thermalPalette(clamp(vDensity, 0.0, 1.0));
        } else if (vStatus > 1.5) {
          float pulse = 0.85 + 0.15 * sin(uTime * 5.0 + vWorldPos.x * 0.8);
          baseColor = vec3(0.96, 0.21, 0.36) * pulse;
        } else {
          baseColor = vec3(0.08, 0.68, 0.58);
        }

        // Highlight overrides (box select = cyan glow, active picked = bright gold)
        if (vHighlight > 1.5) {
          baseColor = vec3(0.99, 0.88, 0.28);
        } else if (vHighlight > 0.5) {
          baseColor = mix(baseColor, vec3(0.20, 0.88, 0.98), 0.55);
        }

        // Cross-section glowing cut line
        float edgeDist = abs(uClipX - vWorldPos.x);
        if (edgeDist < 0.09) {
          baseColor = mix(baseColor, vec3(0.22, 0.92, 1.0), 0.85);
        }

        // Simple industrial directional + ambient lighting
        vec3 n = normalize(vNormal);
        float diff = max(dot(n, uLightDir), 0.0);
        float rim = pow(1.0 - max(dot(n, vec3(0.0, 1.0, 0.0)), 0.0), 2.0) * 0.22;
        vec3 lit = baseColor * (0.42 + 0.68 * diff) + vec3(0.12, 0.24, 0.36) * rim;

        gl_FragColor = vec4(lit, 1.0);
      }
    `,
    side: THREE.DoubleSide,
  })
}

export function createWaferPointsShaderMaterial(): THREE.ShaderMaterial {
  return new THREE.ShaderMaterial({
    uniforms: {
      uTime: { value: 0 },
      uMode: { value: 0 },
      uPointSize: { value: 4.5 },
      uClipX: { value: 100.0 },
    },
    vertexShader: /* glsl */ `
      attribute float aStatus;
      attribute float aDensity;

      uniform float uTime;
      uniform int uMode;
      uniform float uPointSize;

      varying float vStatus;
      varying float vDensity;
      varying vec3 vWorldPos;

      void main() {
        vStatus = aStatus;
        vDensity = aDensity;

        vec3 pos = position;
        if (aStatus > 1.5) {
          pos.y += 0.08;
        }

        vec4 worldPosition = modelMatrix * vec4(pos, 1.0);
        vWorldPos = worldPosition.xyz;
        vec4 mvPosition = viewMatrix * worldPosition;
        gl_Position = projectionMatrix * mvPosition;

        float dist = max(1.0, -mvPosition.z);
        float boost = aStatus > 1.5 ? 1.35 : 1.0;
        gl_PointSize = clamp((uPointSize * boost * 22.0) / dist, 1.5, 14.0);
      }
    `,
    fragmentShader: /* glsl */ `
      uniform float uTime;
      uniform int uMode;
      uniform float uClipX;

      varying float vStatus;
      varying float vDensity;
      varying vec3 vWorldPos;

      vec3 thermalPalette(float t) {
        vec3 c0 = vec3(0.05, 0.28, 0.56);
        vec3 c1 = vec3(0.06, 0.78, 0.68);
        vec3 c2 = vec3(0.98, 0.78, 0.16);
        vec3 c3 = vec3(0.98, 0.18, 0.32);
        if (t < 0.33) return mix(c0, c1, t / 0.33);
        if (t < 0.66) return mix(c1, c2, (t - 0.33) / 0.33);
        return mix(c2, c3, clamp((t - 0.66) / 0.34, 0.0, 1.0));
      }

      void main() {
        if (vWorldPos.x > uClipX) discard;
        // Crisp rounded square die sprite
        vec2 uv = gl_PointCoord - vec2(0.5);
        if (max(abs(uv.x), abs(uv.y)) > 0.46) discard;

        vec3 color;
        if (uMode == 2) {
          color = thermalPalette(clamp(vDensity, 0.0, 1.0));
        } else if (vStatus > 1.5) {
          float pulse = 0.88 + 0.12 * sin(uTime * 5.0);
          color = vec3(0.98, 0.24, 0.38) * pulse;
        } else {
          color = vec3(0.08, 0.72, 0.62);
        }
        gl_FragColor = vec4(color, 1.0);
      }
    `,
  })
}
