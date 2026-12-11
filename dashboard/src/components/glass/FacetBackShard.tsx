import { useEffect, useRef, useState } from 'react';
import * as THREE from 'three';
import { RoomEnvironment } from 'three/examples/jsm/environments/RoomEnvironment.js';

function canUseWebGL(): boolean {
  if (typeof window === 'undefined' || typeof document === 'undefined') return false;
  if (typeof navigator !== 'undefined' && navigator.userAgent.includes('jsdom')) return false;
  try {
    const c = document.createElement('canvas');
    return Boolean(window.WebGLRenderingContext && (c.getContext('webgl2') || c.getContext('webgl')));
  } catch {
    return false;
  }
}

export function FacetBackShard({
  visible,
  label = '← Back',
  reducedMotion = false,
  prefer2D = false,
  onClick
}: {
  visible: boolean;
  label?: string;
  reducedMotion?: boolean;
  prefer2D?: boolean;
  onClick: () => void;
}) {
  const mountRef = useRef<HTMLDivElement | null>(null);
  const [hovered, setHovered] = useState(false);
  const hoveredRef = useRef(false);
  const pointerOffsetRef = useRef({ x: 0, y: 0 });
  const [webgl] = useState(() => canUseWebGL());

  hoveredRef.current = hovered;

  useEffect(() => {
    const container = mountRef.current;
    if (!container || !visible || !webgl || prefer2D) return;

    let renderer: THREE.WebGLRenderer;
    try {
      renderer = new THREE.WebGLRenderer({ antialias: true, alpha: true });
    } catch {
      return;
    }

    const w = 196;
    const h = 112;
    renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
    renderer.setSize(w, h);
    renderer.toneMapping = THREE.ACESFilmicToneMapping;
    renderer.outputColorSpace = THREE.SRGBColorSpace;
    container.innerHTML = '';
    container.appendChild(renderer.domElement);

    const scene = new THREE.Scene();
    scene.environmentIntensity = 0.48;
    const pmrem = new THREE.PMREMGenerator(renderer);
    const room = new RoomEnvironment();
    const envRT = pmrem.fromScene(room, 0.04);
    scene.environment = envRT.texture;

    const camera = new THREE.PerspectiveCamera(28, w / h, 1, 1000);
    camera.position.set(0, 0, 260);

    const key = new THREE.DirectionalLight(0xdbeafe, 1.5);
    key.position.set(-110, 120, 220);
    scene.add(key);

    // Outline scaled from Facet spec (.147,.243) (.252,.169) (.287,.277) (.151,.258)
    const rawPts = [
      { x: -0.072, y: 0.008 },
      { x: 0.033, y: 0.072 },
      { x: 0.068, y: -0.036 },
      { x: -0.068, y: -0.017 }
    ];
    const scale = 920;
    const pts = rawPts.map((p) => ({ x: p.x * scale, y: p.y * scale }));

    const shape = new THREE.Shape();
    for (let i = 0; i < pts.length; i++) {
      const prev = pts[(i - 1 + pts.length) % pts.length];
      const curr = pts[i];
      const next = pts[(i + 1) % pts.length];
      const v1x = prev.x - curr.x;
      const v1y = prev.y - curr.y;
      const v2x = next.x - curr.x;
      const v2y = next.y - curr.y;
      const l1 = Math.hypot(v1x, v1y) || 1;
      const l2 = Math.hypot(v2x, v2y) || 1;
      const r = Math.min(12, l1 * 0.3, l2 * 0.3);
      const p1x = curr.x + (v1x / l1) * r;
      const p1y = curr.y + (v1y / l1) * r;
      const p2x = curr.x + (v2x / l2) * r;
      const p2y = curr.y + (v2y / l2) * r;
      if (i === 0) shape.moveTo(p1x, p1y);
      else shape.lineTo(p1x, p1y);
      shape.quadraticCurveTo(curr.x, curr.y, p2x, p2y);
    }
    shape.closePath();

    const geo = new THREE.ExtrudeGeometry(shape, {
      depth: 10,
      bevelEnabled: true,
      bevelThickness: 2.2,
      bevelSize: 2.2,
      bevelSegments: 3
    });
    geo.center();

    const mat = new THREE.MeshPhysicalMaterial({
      color: new THREE.Color('#17171b'),
      roughness: 0.34,
      metalness: 0.1,
      clearcoat: 0.78,
      clearcoatRoughness: 0.1,
      specularIntensity: 0.85,
      iridescence: 0.35,
      iridescenceIOR: 1.3,
      iridescenceThicknessRange: [250, 650]
    });

    const mesh = new THREE.Mesh(geo, mat);
    mesh.rotation.y = -0.16;
    mesh.rotation.x = 0.08;
    scene.add(mesh);

    let rafId = 0;
    const start = performance.now();

    const renderLoop = (now: number) => {
      const t = (now - start) / 1000;
      const wobbleX = reducedMotion ? 0 : Math.sin(t * Math.PI * 2 * 0.9) * 0.035;
      const wobbleY = reducedMotion ? 0 : Math.cos(t * Math.PI * 2 * 0.7) * 0.032;
      const tipY = hoveredRef.current ? pointerOffsetRef.current.x * 0.14 : 0;
      const tipX = hoveredRef.current ? -pointerOffsetRef.current.y * 0.14 : 0;

      mesh.rotation.y += (-0.16 + wobbleY + tipY - mesh.rotation.y) * 0.15;
      mesh.rotation.x += (0.08 + wobbleX + tipX - mesh.rotation.x) * 0.15;
      mat.iridescence = hoveredRef.current ? 0.85 : 0.35;

      renderer.render(scene, camera);
      if (!reducedMotion) {
        rafId = requestAnimationFrame(renderLoop);
      }
    };

    if (reducedMotion) {
      renderLoop(performance.now());
    } else {
      rafId = requestAnimationFrame(renderLoop);
    }

    return () => {
      cancelAnimationFrame(rafId);
      geo.dispose();
      mat.dispose();
      envRT.dispose();
      room.dispose();
      pmrem.dispose();
      renderer.dispose();
    };
  }, [visible, webgl, prefer2D, reducedMotion]);

  if (!visible) return null;

  return (
    <button
      type="button"
      className={`facet-back-shard ${hovered ? 'hovered' : ''}`}
      onClick={onClick}
      onMouseEnter={() => setHovered(true)}
      onMouseLeave={() => {
        setHovered(false);
        pointerOffsetRef.current = { x: 0, y: 0 };
      }}
      onMouseMove={(e) => {
        const rect = e.currentTarget.getBoundingClientRect();
        pointerOffsetRef.current = {
          x: ((e.clientX - rect.left) / rect.width) * 2 - 1,
          y: ((e.clientY - rect.top) / rect.height) * 2 - 1
        };
      }}
      aria-label="Back to Overview"
    >
      {webgl && !prefer2D ? (
        <div ref={mountRef} className="facet-back-canvas" aria-hidden="true" />
      ) : (
        <span className="facet-back-fallback" aria-hidden="true" />
      )}
      <span className="facet-back-label">{label}</span>
    </button>
  );
}
