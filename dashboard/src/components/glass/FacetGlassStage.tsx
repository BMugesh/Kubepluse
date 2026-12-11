import { useEffect, useRef } from 'react';
import * as THREE from 'three';
import { RoomEnvironment } from 'three/examples/jsm/environments/RoomEnvironment.js';

export type ShatterPhase = 'idle' | 'entering' | 'shattering' | 'reassembling';

export interface FacetGlassStageProps {
  pageTitle: string;
  pageEyebrow: string;
  pageSubtitle: string;
  shatterPhase: ShatterPhase;
  shatterToken: number;
  reducedMotion: boolean;
  sidebarOffsetPx?: number;
  onShatterComplete?: () => void;
  onSelectHeroAction?: (action: 'primary' | 'secondary') => void;
}

interface Point2D {
  x: number;
  y: number;
}

interface ShardSpring {
  z: number;
  vz: number;
  rx: number;
  vrx: number;
  ry: number;
  vry: number;
  hover: number;
}

interface ShatterMotion {
  vx: number;
  vy: number;
  vz: number;
  axis: THREE.Vector3;
  angle: number;
  delay: number;
}

interface AnimatedPoint {
  baseX: number;
  baseY: number;
  freqX: number;
  freqY: number;
  phaseX: number;
  phaseY: number;
  ampX: number;
  ampY: number;
}

const CELL_NAMES = ['A', 'B', 'C', 'D', 'E'] as const;

function makeAnimatedPoint(baseX: number, baseY: number, isJunction: boolean, seed: number): AnimatedPoint {
  return {
    baseX,
    baseY,
    freqX: (Math.PI * 2) / (11 + (seed % 9)),
    freqY: (Math.PI * 2) / (13 + ((seed * 3) % 8)),
    phaseX: seed * 1.37,
    phaseY: seed * 2.11,
    ampX: 0.03,
    ampY: isJunction ? 0.05 : 0
  };
}

function createRoundedPolygonShape(pts: Point2D[], radius: number): THREE.Shape {
  const shape = new THREE.Shape();
  if (pts.length < 3) return shape;

  for (let i = 0; i < pts.length; i++) {
    const prev = pts[(i - 1 + pts.length) % pts.length];
    const curr = pts[i];
    const next = pts[(i + 1) % pts.length];

    const v1x = prev.x - curr.x;
    const v1y = prev.y - curr.y;
    const v2x = next.x - curr.x;
    const v2y = next.y - curr.y;

    const len1 = Math.hypot(v1x, v1y) || 1;
    const len2 = Math.hypot(v2x, v2y) || 1;
    const r = Math.min(radius, len1 * 0.35, len2 * 0.35);

    const p1x = curr.x + (v1x / len1) * r;
    const p1y = curr.y + (v1y / len1) * r;
    const p2x = curr.x + (v2x / len2) * r;
    const p2y = curr.y + (v2y / len2) * r;

    if (i === 0) {
      shape.moveTo(p1x, p1y);
    } else {
      shape.lineTo(p1x, p1y);
    }
    shape.quadraticCurveTo(curr.x, curr.y, p2x, p2y);
  }
  shape.closePath();
  return shape;
}

function insetPolygon(pts: Point2D[], inset: number): Point2D[] {
  const cx = pts.reduce((s, p) => s + p.x, 0) / pts.length;
  const cy = pts.reduce((s, p) => s + p.y, 0) / pts.length;
  return pts.map((p) => {
    const dx = p.x - cx;
    const dy = p.y - cy;
    const len = Math.hypot(dx, dy) || 1;
    const scale = Math.max(0.2, (len - inset) / len);
    return { x: cx + dx * scale, y: cy + dy * scale };
  });
}

export default function FacetGlassStage({
  shatterPhase,
  shatterToken,
  reducedMotion,
  sidebarOffsetPx = 0,
  onShatterComplete
}: FacetGlassStageProps) {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const shatterStateRef = useRef<{
    phase: ShatterPhase;
    startedAt: number;
    token: number;
  }>({ phase: shatterPhase, startedAt: performance.now(), token: shatterToken });

  const sidebarOffsetRef = useRef(sidebarOffsetPx);
  sidebarOffsetRef.current = sidebarOffsetPx;

  const onCompleteRef = useRef(onShatterComplete);
  onCompleteRef.current = onShatterComplete;

  useEffect(() => {
    shatterStateRef.current = {
      phase: shatterPhase,
      startedAt: performance.now(),
      token: shatterToken
    };
  }, [shatterPhase, shatterToken]);

  useEffect(() => {
    const container = containerRef.current;
    if (!container) return;

    let renderer: THREE.WebGLRenderer;
    try {
      renderer = new THREE.WebGLRenderer({
        antialias: true,
        alpha: true,
        powerPreference: 'high-performance'
      });
    } catch {
      return;
    }

    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    renderer.setPixelRatio(dpr);
    renderer.toneMapping = THREE.ACESFilmicToneMapping;
    renderer.toneMappingExposure = 1.08;
    renderer.outputColorSpace = THREE.SRGBColorSpace;
    renderer.setClearColor(0x050507, 1);

    const width = container.clientWidth || window.innerWidth || 1440;
    const height = container.clientHeight || window.innerHeight || 960;
    renderer.setSize(width, height);
    container.innerHTML = '';
    container.appendChild(renderer.domElement);

    const scene = new THREE.Scene();
    scene.environmentIntensity = 0.56;

    const pmrem = new THREE.PMREMGenerator(renderer);
    const roomEnv = new RoomEnvironment();
    const envRT = pmrem.fromScene(roomEnv, 0.04);
    scene.environment = envRT.texture;

    const fov = 30;
    const camera = new THREE.PerspectiveCamera(fov, width / height, 10, 6000);
    const updateCameraForSize = (w: number, h: number) => {
      camera.aspect = w / h;
      camera.position.set(0, 0, h / 2 / Math.tan((fov * Math.PI) / 360));
      camera.lookAt(0, 0, 0);
      camera.updateProjectionMatrix();
    };
    updateCameraForSize(width, height);

    // Soft white-blue key light from top-left
    const keyLight = new THREE.DirectionalLight(0xdbeafe, 1.35);
    keyLight.position.set(-width * 0.45, height * 0.65, 950);
    scene.add(keyLight);

    const rimLight = new THREE.DirectionalLight(0x8b5cf6, 0.45);
    rimLight.position.set(width * 0.5, -height * 0.4, 500);
    scene.add(rimLight);

    const slabGroup = new THREE.Group();
    scene.add(slabGroup);

    // Shared shader uniforms for Facet lavender cursor glow
    const shaderUniforms = {
      uCursorWorld: { value: new THREE.Vector3(0, 0, 0) },
      uGlowStrength: { value: 0 },
      uScale: { value: Math.max(0.45, width / 1730) }
    };

    const createGlassMaterial = () => {
      const mat = new THREE.MeshPhysicalMaterial({
        color: new THREE.Color('#17171b'),
        roughness: 0.36,
        metalness: 0.08,
        clearcoat: 0.7,
        clearcoatRoughness: 0.12,
        specularIntensity: 0.7,
        iridescence: 0.55,
        iridescenceIOR: 1.3,
        iridescenceThicknessRange: [250, 650],
        envMapIntensity: 1.0
      });

      mat.onBeforeCompile = (shader) => {
        shader.uniforms.uCursorWorld = shaderUniforms.uCursorWorld;
        shader.uniforms.uGlowStrength = shaderUniforms.uGlowStrength;
        shader.uniforms.uScale = shaderUniforms.uScale;

        shader.vertexShader = shader.vertexShader
          .replace(
            '#include <common>',
            `#include <common>
             varying vec3 vFacetWorldPos;`
          )
          .replace(
            '#include <worldpos_vertex>',
            `#include <worldpos_vertex>
             vFacetWorldPos = (modelMatrix * vec4(transformed, 1.0)).xyz;`
          );

        shader.fragmentShader = shader.fragmentShader
          .replace(
            '#include <common>',
            `#include <common>
             uniform vec3 uCursorWorld;
             uniform float uGlowStrength;
             uniform float uScale;
             varying vec3 vFacetWorldPos;`
          )
          .replace(
            '#include <emissivemap_fragment>',
            `#include <emissivemap_fragment>
             float dCursor = distance(vFacetWorldPos.xy, uCursorWorld.xy);
             float sigma = max(120.0, 300.0 * uScale);
             float glow = 0.16 * uGlowStrength * exp(-1.6 * pow(dCursor / sigma, 2.0));
             totalEmissiveRadiance += vec3(0.42, 0.37, 0.62) * glow;`
          );
      };
      return mat;
    };

    // 6 pure smoked-glass pieces: nav + 5 cells (A, B, C, D, E) — no duplicate ghost text
    const pieceIds = ['nav', ...CELL_NAMES] as const;
    const pieceGroups = new Map<string, THREE.Group>();
    const glassMeshes = new Map<string, THREE.Mesh>();
    const materials = new Map<string, THREE.MeshPhysicalMaterial>();
    const springs = new Map<string, ShardSpring>();
    const shatterMotions = new Map<string, ShatterMotion>();

    pieceIds.forEach((id, idx) => {
      const grp = new THREE.Group();
      const mat = createGlassMaterial();
      const gMesh = new THREE.Mesh(new THREE.BufferGeometry(), mat);
      gMesh.userData = { shardId: id };
      grp.add(gMesh);
      slabGroup.add(grp);

      pieceGroups.set(id, grp);
      glassMeshes.set(id, gMesh);
      materials.set(id, mat);
      springs.set(id, { z: 0, vz: 0, rx: 0, vrx: 0, ry: 0, vry: 0, hover: 0 });

      const angle = (idx / pieceIds.length) * Math.PI * 2 + 0.4;
      shatterMotions.set(id, {
        vx: Math.cos(angle) * (240 + idx * 55),
        vy: Math.sin(angle) * 140 - 180,
        vz: 420 + idx * 68,
        axis: new THREE.Vector3(Math.sin(idx + 1), Math.cos(idx * 2), 0.6).normalize(),
        angle: 2.0 + (idx % 3) * 0.65,
        delay: idx === 0 ? 0 : idx * 0.03
      });
    });

    // Live cut-pattern animated control points
    const pts = {
      tAB: makeAnimatedPoint(0.22, 0, false, 1),
      tBC: makeAnimatedPoint(0.515, 0, false, 2),
      tCE: makeAnimatedPoint(0.84, 0, false, 3),
      bAD: makeAnimatedPoint(0.34, 1, false, 4),
      bDE: makeAnimatedPoint(0.865, 1, false, 5),
      J0: makeAnimatedPoint(0.385, 0.72, true, 6),
      J1: makeAnimatedPoint(0.48, 0.62, true, 7),
      J2: makeAnimatedPoint(0.716, 0.49, true, 8)
    };

    const pointerNdc = new THREE.Vector2(-99, -99);
    const pointerPanelNorm = { x: 0.5, y: 0.5, inside: false };
    let targetTiltX = 0;
    let targetTiltY = 0;
    let currentTiltX = 0.8 * (Math.PI / 180);
    let currentTiltY = -1.2 * (Math.PI / 180);
    let hoveredShardId: string | null = null;
    let pointerClientX = 0;
    let pointerClientY = 0;

    const raycaster = new THREE.Raycaster();

    const rebuildGeometry = (elapsedSec: number) => {
      const fullW = container.clientWidth || window.innerWidth || 1440;
      const h = container.clientHeight || window.innerHeight || 960;
      const offsetPx = fullW < 860 ? 0 : sidebarOffsetRef.current;
      const w = Math.max(320, fullW - offsetPx);
      const isPhone = fullW < 640;
      const sideMargin = isPhone ? 14 : 24;
      const topMargin = isPhone ? 14 : 18;
      const blockW = Math.max(280, w - sideMargin * 2);
      const blockH = Math.max(320, h - topMargin * 2);
      const S = Math.max(0.42, blockW / 1730);
      shaderUniforms.uScale.value = S;

      // Center slab inside the main content viewport (right of sidebar)
      slabGroup.position.x = offsetPx / 2;

      const navH = 56;
      const gap = 14;
      const panelW = blockW;
      const panelH = Math.max(200, blockH - navH - gap);

      const panelCenterY = -navH / 2 - gap / 2;
      const navCenterY = blockH / 2 - navH / 2;

      const cornerR = 18 * Math.max(0.75, S);
      const depth = 13 * Math.max(0.75, S);
      const bevel = 2.6 * Math.max(0.75, S);
      const halfGap = 7 * Math.max(0.75, S);

      // Build Nav slab geometry
      const navOutline: Point2D[] = [
        { x: -panelW / 2, y: navH / 2 },
        { x: panelW / 2, y: navH / 2 },
        { x: panelW / 2, y: -navH / 2 },
        { x: -panelW / 2, y: -navH / 2 }
      ];
      const navShape = createRoundedPolygonShape(insetPolygon(navOutline, halfGap * 0.35), cornerR * 0.75);
      const navGeo = new THREE.ExtrudeGeometry(navShape, {
        depth,
        bevelEnabled: true,
        bevelThickness: bevel,
        bevelSize: bevel,
        bevelSegments: 3,
        curveSegments: 8
      });
      navGeo.translate(0, navCenterY, -depth / 2);

      const navMesh = glassMeshes.get('nav');
      if (navMesh) {
        navMesh.geometry.dispose();
        navMesh.geometry = navGeo;
      }

      // Evaluate animated cut points
      const evalPt = (ap: AnimatedPoint, isEdgeXOnly: boolean): Point2D => {
        let nx = ap.baseX + (reducedMotion ? 0 : Math.sin(elapsedSec * ap.freqX + ap.phaseX) * ap.ampX);
        let ny = ap.baseY + (reducedMotion || isEdgeXOnly ? 0 : Math.cos(elapsedSec * ap.freqY + ap.phaseY) * ap.ampY);

        if (pointerPanelNorm.inside && !reducedMotion) {
          const dx = nx - pointerPanelNorm.x;
          const dy = ny - pointerPanelNorm.y;
          const dist = Math.hypot(dx, dy);
          if (dist < 0.6 && dist > 0.001) {
            const push = ((0.6 - dist) / 0.6) * 0.05;
            nx += (dx / dist) * push;
            if (!isEdgeXOnly) ny += (dy / dist) * push;
          }
        }

        nx = Math.max(0.06, Math.min(0.94, nx));
        if (!isEdgeXOnly) ny = Math.max(0.12, Math.min(0.88, ny));
        return { x: nx, y: ny };
      };

      const isPortrait = w < h;
      const mapNormToPanel = (pt: Point2D): Point2D => {
        const px = isPortrait ? pt.y : pt.x;
        const py = isPortrait ? pt.x : pt.y;
        return {
          x: (px - 0.5) * panelW,
          y: panelCenterY + (0.5 - py) * panelH
        };
      };

      const TL: Point2D = { x: 0, y: 0 };
      const TR: Point2D = { x: 1, y: 0 };
      const BL: Point2D = { x: 0, y: 1 };
      const BR: Point2D = { x: 1, y: 1 };
      const tAB = evalPt(pts.tAB, true);
      const tBC = evalPt(pts.tBC, true);
      const tCE = evalPt(pts.tCE, true);
      const bAD = evalPt(pts.bAD, true);
      const bDE = evalPt(pts.bDE, true);
      const J0 = evalPt(pts.J0, false);
      const J1 = evalPt(pts.J1, false);
      const J2 = evalPt(pts.J2, false);

      const cellPolys: Record<(typeof CELL_NAMES)[number], Point2D[]> = {
        A: [TL, tAB, J0, bAD, BL],
        B: [tAB, tBC, J1, J0],
        C: [tBC, tCE, J2, J1],
        D: [J0, J1, J2, bDE, bAD],
        E: [tCE, TR, BR, bDE, J2]
      };

      for (const name of CELL_NAMES) {
        const worldPts = cellPolys[name].map(mapNormToPanel);
        const insetPts = insetPolygon(worldPts, halfGap);
        const shape = createRoundedPolygonShape(insetPts, cornerR);

        const extrudeGeo = new THREE.ExtrudeGeometry(shape, {
          depth,
          bevelEnabled: true,
          bevelThickness: bevel,
          bevelSize: bevel,
          bevelSegments: 3,
          curveSegments: 8
        });
        extrudeGeo.translate(0, 0, -depth / 2);

        const gMesh = glassMeshes.get(name);
        if (gMesh) {
          gMesh.geometry.dispose();
          gMesh.geometry = extrudeGeo;
        }
      }
    };

    const handlePointerMove = (ev: PointerEvent) => {
      const w = container.clientWidth || window.innerWidth || 1440;
      const h = container.clientHeight || window.innerHeight || 960;
      const nx = (ev.clientX / w) * 2 - 1;
      const ny = -(ev.clientY / h) * 2 + 1;
      pointerNdc.set(nx, ny);
      pointerClientX = ev.clientX;
      pointerClientY = ev.clientY;
      pointerPanelNorm.x = Math.max(0, Math.min(1, ev.clientX / w));
      pointerPanelNorm.y = Math.max(0, Math.min(1, ev.clientY / h));
      pointerPanelNorm.inside = true;

      if (!reducedMotion) {
        targetTiltY = (nx * 4.5 - 0.6) * (Math.PI / 180);
        targetTiltX = (-ny * 3.5 + 0.4) * (Math.PI / 180);
      }
    };

    const handlePointerLeave = () => {
      pointerPanelNorm.inside = false;
      hoveredShardId = null;
      targetTiltY = -0.6 * (Math.PI / 180);
      targetTiltX = 0.4 * (Math.PI / 180);
    };

    window.addEventListener('pointermove', handlePointerMove, { passive: true });
    window.addEventListener('pointerleave', handlePointerLeave);

    const resizeObserver = new ResizeObserver(() => {
      const w = container.clientWidth || window.innerWidth || 1440;
      const h = container.clientHeight || window.innerHeight || 960;
      renderer.setSize(w, h);
      updateCameraForSize(w, h);
      keyLight.position.set(-w * 0.45, h * 0.65, 950);
      rebuildGeometry(0);
    });
    resizeObserver.observe(container);

    rebuildGeometry(0);

    let rafId = 0;
    let lastTime = performance.now();
    let lastGeoRebuild = 0;
    let completionNotifiedToken = -1;

    const tick = (now: number) => {
      const dt = Math.min(0.05, (now - lastTime) / 1000);
      lastTime = now;
      const elapsedSec = now / 1000;
      const w = container.clientWidth || window.innerWidth || 1440;
      const h = container.clientHeight || window.innerHeight || 960;
      const S = Math.max(0.42, (w * 0.89) / 1730);

      // Rebuild cut geometry at ~45 Hz
      if (!reducedMotion && now - lastGeoRebuild >= 22) {
        lastGeoRebuild = now;
        rebuildGeometry(elapsedSec);
      }

      // Global slab exponential tilt smoothing (tau = 0.3s)
      const smoothAlpha = 1 - Math.exp(-dt / 0.3);
      currentTiltX += (targetTiltX - currentTiltX) * smoothAlpha;
      currentTiltY += (targetTiltY - currentTiltY) * smoothAlpha;
      slabGroup.rotation.x = currentTiltX;
      slabGroup.rotation.y = currentTiltY;

      // Update cursor world position & glow strength
      const targetGlow = pointerPanelNorm.inside ? 1 : 0;
      shaderUniforms.uGlowStrength.value +=
        (targetGlow - shaderUniforms.uGlowStrength.value) * Math.min(1, dt * 8);

      if (pointerPanelNorm.inside) {
        shaderUniforms.uCursorWorld.value.set(
          pointerClientX - w / 2,
          h / 2 - pointerClientY,
          0
        );
      }

      // Raycast hovered shard
      if (pointerPanelNorm.inside) {
        raycaster.setFromCamera(pointerNdc, camera);
        const hits = raycaster.intersectObjects(Array.from(glassMeshes.values()), false);
        hoveredShardId = hits.length > 0 ? (hits[0].object.userData.shardId as string) : null;
      }

      // Shatter / Reassemble / Enter animation factor
      const sState = shatterStateRef.current;
      const sElapsed = (now - sState.startedAt) / 1000;
      const shatterDuration = 0.72;

      if (sState.phase === 'shattering' && sElapsed >= shatterDuration && completionNotifiedToken !== sState.token) {
        completionNotifiedToken = sState.token;
        onCompleteRef.current?.();
      }
      if ((sState.phase === 'reassembling' || sState.phase === 'entering') && sElapsed >= shatterDuration && completionNotifiedToken !== sState.token) {
        completionNotifiedToken = sState.token;
        onCompleteRef.current?.();
      }

      // Update spring physics & shatter transforms per piece
      for (const id of pieceIds) {
        const grp = pieceGroups.get(id);
        const sp = springs.get(id);
        const mat = materials.get(id);
        const mot = shatterMotions.get(id);
        if (!grp || !sp || !mat || !mot) continue;

        const isHovered = hoveredShardId === id && sState.phase === 'idle';
        const liftTarget = isHovered ? (id === 'nav' ? 32 * S : 50 * S) : 0;
        const tipX = isHovered && !reducedMotion ? (pointerNdc.y * 0.24) : 0;
        const tipY = isHovered && !reducedMotion ? (-pointerNdc.x * 0.24) : 0;

        // Damped spring k=170, c=19
        const k = 170;
        const c = 19;
        sp.vz += ((liftTarget - sp.z) * k - sp.vz * c) * dt;
        sp.z += sp.vz * dt;
        sp.vrx += ((tipX - sp.rx) * k - sp.vrx * c) * dt;
        sp.rx += sp.vrx * dt;
        sp.vry += ((tipY - sp.ry) * k - sp.vry * c) * dt;
        sp.ry += sp.vry * dt;

        // Material iridescence & env reflection boost on hover
        const hoverTarget = isHovered ? 1 : 0;
        sp.hover += (hoverTarget - sp.hover) * Math.min(1, dt * 10);
        mat.iridescence = 0.55 + sp.hover * 0.45;
        mat.envMapIntensity = 1.0 + sp.hover * 0.9;

        // Apply shatter or fly-in offset
        let tx = 0;
        let ty = 0;
        let tz = sp.z;
        let tumbleAngle = 0;

        if (!reducedMotion && sState.phase !== 'idle') {
          const localT = Math.max(0, Math.min(1, (sElapsed - mot.delay) / shatterDuration));
          if (sState.phase === 'shattering') {
            // Ease-in cubic
            const p = localT * localT * localT;
            tx = mot.vx * S * p;
            ty = (mot.vy * p - 220 * p * p) * S;
            tz += mot.vz * S * p;
            tumbleAngle = mot.angle * p;
          } else if (sState.phase === 'reassembling' || sState.phase === 'entering') {
            // Ease-out-back (slight overshoot)
            const c1 = 1.70158;
            const c3 = c1 + 1;
            const inv = 1 - localT;
            const easeOutBack = 1 + c3 * Math.pow(localT - 1, 3) + c1 * Math.pow(localT - 1, 2);
            const rem = 1 - easeOutBack;
            if (inv > 0.001) {
              tx = mot.vx * S * rem;
              ty = mot.vy * S * rem;
              tz += mot.vz * S * rem;
              tumbleAngle = mot.angle * rem;
            }
          }
        }

        grp.position.set(tx, ty, tz);
        grp.rotation.set(sp.rx, sp.ry, 0);
        if (Math.abs(tumbleAngle) > 0.0001) {
          grp.rotateOnAxis(mot.axis, tumbleAngle);
        }
      }

      renderer.render(scene, camera);
      if (!reducedMotion) {
        rafId = requestAnimationFrame(tick);
      }
    };

    if (reducedMotion) {
      tick(performance.now());
    } else {
      rafId = requestAnimationFrame(tick);
    }

    return () => {
      cancelAnimationFrame(rafId);
      resizeObserver.disconnect();
      window.removeEventListener('pointermove', handlePointerMove);
      window.removeEventListener('pointerleave', handlePointerLeave);

      glassMeshes.forEach((m) => m.geometry.dispose());
      materials.forEach((m) => m.dispose());
      envRT.dispose();
      roomEnv.dispose();
      pmrem.dispose();
      renderer.dispose();
    };
  }, [reducedMotion]);

  return (
    <div
      ref={containerRef}
      className="facet-webgl-backdrop"
      aria-hidden="true"
    />
  );
}
