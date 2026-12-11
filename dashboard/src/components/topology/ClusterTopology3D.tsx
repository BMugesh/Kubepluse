import { useEffect, useRef, useState } from 'react';
import * as THREE from 'three';
import type { ClusterNodeInfo, MonitoredDeployment, MonitoredPod } from '../../types/kubepulse';

export interface TopologySelectedNode {
  kind: 'Node' | 'Deployment' | 'Pod';
  name: string;
  namespace?: string;
  podUid?: string;
  status: string;
  detail: string;
}

interface ClusterTopology3DProps {
  nodes: ClusterNodeInfo[];
  deployments: MonitoredDeployment[];
  pods: MonitoredPod[];
  connected: boolean;
  reducedMotion: boolean;
  onSelectNode?: (node: TopologySelectedNode) => void;
}

interface GraphItem {
  id: string;
  kind: 'Node' | 'Deployment' | 'Pod';
  name: string;
  namespace?: string;
  podUid?: string;
  status: string;
  detail: string;
  color: number;
  basePos: THREE.Vector3;
  radius: number;
  parentIdx: number | null;
}

function getColorForPod(pod: MonitoredPod): number {
  if (pod.ready && pod.state === 'Ready') return 0x36d67e;
  if (pod.state === 'Failed' || pod.lastTerminationReason === 'OOMKilled' || pod.lastTerminationExitCode === 137) {
    return 0xf05252;
  }
  const hasCrash = pod.containerStates?.some(
    (c) => c.reason === 'CrashLoopBackOff' || c.reason === 'ImagePullBackOff' || c.reason === 'ErrImagePull'
  );
  if (hasCrash) return 0xf05252;
  return 0xf5b942;
}

function getColorForDeployment(dep: MonitoredDeployment): number {
  if (dep.desiredReplicas > 0 && dep.readyReplicas >= dep.desiredReplicas) return 0x36d67e;
  if (dep.readyReplicas === 0 && dep.desiredReplicas > 0) return 0xf05252;
  return 0xf5b942;
}

export default function ClusterTopology3D({
  nodes,
  deployments,
  pods,
  connected,
  reducedMotion,
  onSelectNode
}: ClusterTopology3DProps) {
  const mountRef = useRef<HTMLDivElement | null>(null);
  const [hoverInfo, setHoverInfo] = useState<{
    x: number;
    y: number;
    item: TopologySelectedNode;
  } | null>(null);
  const onSelectRef = useRef(onSelectNode);
  onSelectRef.current = onSelectNode;

  useEffect(() => {
    const container = mountRef.current;
    if (!container) return;

    let renderer: THREE.WebGLRenderer;
    try {
      renderer = new THREE.WebGLRenderer({ antialias: true, alpha: true, powerPreference: 'high-performance' });
    } catch {
      return;
    }

    renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
    renderer.toneMapping = THREE.ACESFilmicToneMapping;
    renderer.toneMappingExposure = 1.15;
    renderer.outputColorSpace = THREE.SRGBColorSpace;
    renderer.setSize(container.clientWidth || 560, container.clientHeight || 290);
    container.innerHTML = '';
    container.appendChild(renderer.domElement);

    const scene = new THREE.Scene();
    const camera = new THREE.PerspectiveCamera(
      42,
      (container.clientWidth || 560) / (container.clientHeight || 290),
      0.1,
      100
    );
    camera.position.set(0, 1.8, 9.2);
    camera.lookAt(0, 0, 0);

    // Lighting setup
    const ambient = new THREE.AmbientLight(0x9cb8e8, 0.9);
    scene.add(ambient);

    const keyLight = new THREE.DirectionalLight(0xffffff, 1.4);
    keyLight.position.set(5, 7, 6);
    scene.add(keyLight);

    const rimBlue = new THREE.PointLight(0x398bff, 2.2, 18);
    rimBlue.position.set(-4.5, 2.5, 3);
    scene.add(rimBlue);

    const rimViolet = new THREE.PointLight(0x8b5cf6, 1.5, 16);
    rimViolet.position.set(4.5, -2, -2);
    scene.add(rimViolet);

    const rootGroup = new THREE.Group();
    scene.add(rootGroup);

    // Subtle background orbital ring
    const ringGeo = new THREE.RingGeometry(2.65, 2.68, 64);
    const ringMat = new THREE.MeshBasicMaterial({
      color: 0x398bff,
      transparent: true,
      opacity: 0.16,
      side: THREE.DoubleSide
    });
    const orbitRing = new THREE.Mesh(ringGeo, ringMat);
    orbitRing.rotation.x = Math.PI / 2.25;
    rootGroup.add(orbitRing);

    const graphItems: GraphItem[] = [];

    // 1. Cluster / Node hub at center
    const primaryNode = nodes[0];
    const hubColor = !connected
      ? 0xf05252
      : primaryNode && !primaryNode.ready
        ? 0xf05252
        : 0x398bff;

    graphItems.push({
      id: `node-${primaryNode?.name ?? 'cluster'}`,
      kind: 'Node',
      name: primaryNode?.name ?? (connected ? 'Kubernetes Cluster' : 'Cluster Disconnected'),
      status: primaryNode?.status ?? (connected ? 'Connected' : 'Disconnected'),
      detail: primaryNode
        ? `${primaryNode.kubeletVersion ?? 'k8s'} · CPU ${primaryNode.cpuUsagePercent ?? '—'}% · Mem ${primaryNode.memoryUsagePercent ?? '—'}%`
        : connected
          ? 'Kubernetes API connected'
          : 'Telemetry Hub disconnected',
      color: hubColor,
      basePos: new THREE.Vector3(0, 0, 0),
      radius: 0.62,
      parentIdx: null
    });

    // 2. Deployments around inner orbit
    const visibleDeps = deployments.slice(0, 8);
    const depIndexByKey = new Map<string, number>();
    visibleDeps.forEach((dep, idx) => {
      const angle = (idx / Math.max(1, visibleDeps.length)) * Math.PI * 2;
      const r = 2.65;
      const yOffset = Math.sin(idx * 1.4) * 0.45;
      const itemIdx = graphItems.length;
      depIndexByKey.set(`${dep.namespace}/${dep.name}`, itemIdx);
      graphItems.push({
        id: `dep-${dep.namespace}-${dep.name}`,
        kind: 'Deployment',
        name: dep.name,
        namespace: dep.namespace,
        status: `${dep.readyReplicas}/${dep.desiredReplicas} Ready`,
        detail: `ns=${dep.namespace} · available=${dep.availableReplicas}`,
        color: getColorForDeployment(dep),
        basePos: new THREE.Vector3(Math.cos(angle) * r, yOffset, Math.sin(angle) * r * 0.72),
        radius: 0.34,
        parentIdx: 0
      });
    });

    // 3. Pods orbiting their Deployment (or cluster center)
    const visiblePods = pods.slice(0, 24);
    visiblePods.forEach((pod, idx) => {
      const parentIdx = depIndexByKey.get(`${pod.namespace}/${pod.deploymentName}`) ?? 0;
      const parentPos = graphItems[parentIdx]?.basePos ?? new THREE.Vector3(0, 0, 0);
      const localAngle = (idx * 2.39996) % (Math.PI * 2);
      const localR = parentIdx === 0 ? 3.6 : 1.08;
      const x = parentPos.x + Math.cos(localAngle) * localR;
      const z = parentPos.z + Math.sin(localAngle) * localR * 0.85;
      const y = parentPos.y + Math.cos(idx * 1.7) * 0.48;
      graphItems.push({
        id: `pod-${pod.podUid}`,
        kind: 'Pod',
        name: pod.name,
        namespace: pod.namespace,
        podUid: pod.podUid,
        status: pod.state,
        detail: `${pod.namespace} · restarts=${pod.restartCount}${pod.nodeName ? ` · ${pod.nodeName}` : ''}`,
        color: getColorForPod(pod),
        basePos: new THREE.Vector3(x, y, z),
        radius: 0.19,
        parentIdx
      });
    });

    const nodeGeo = new THREE.OctahedronGeometry(1, 1);
    const podGeo = new THREE.IcosahedronGeometry(1, 0);
    const meshes: THREE.Mesh[] = [];
    const disposables: Array<{ dispose: () => void }> = [ringGeo, ringMat, nodeGeo, podGeo];

    const linePositions: number[] = [];
    const lineColors: number[] = [];

    graphItems.forEach((item, idx) => {
      const mat = new THREE.MeshPhysicalMaterial({
        color: item.color,
        emissive: item.color,
        emissiveIntensity: item.kind === 'Node' ? 0.35 : 0.45,
        roughness: 0.18,
        metalness: 0.12,
        transmission: 0.42,
        transparent: true,
        opacity: 0.92,
        clearcoat: 0.9
      });
      disposables.push(mat);

      const mesh = new THREE.Mesh(item.kind === 'Pod' ? podGeo : nodeGeo, mat);
      mesh.position.copy(item.basePos);
      mesh.scale.setScalar(item.radius);
      mesh.userData = { index: idx };
      rootGroup.add(mesh);
      meshes.push(mesh);

      if (item.parentIdx !== null) {
        const parent = graphItems[item.parentIdx];
        linePositions.push(
          parent.basePos.x,
          parent.basePos.y,
          parent.basePos.z,
          item.basePos.x,
          item.basePos.y,
          item.basePos.z
        );
        const c = new THREE.Color(item.color);
        lineColors.push(c.r, c.g, c.b, c.r, c.g, c.b);
      }
    });

    if (linePositions.length > 0) {
      const lineGeo = new THREE.BufferGeometry();
      lineGeo.setAttribute('position', new THREE.Float32BufferAttribute(linePositions, 3));
      lineGeo.setAttribute('color', new THREE.Float32BufferAttribute(lineColors, 3));
      const lineMat = new THREE.LineBasicMaterial({
        vertexColors: true,
        transparent: true,
        opacity: 0.32
      });
      disposables.push(lineGeo, lineMat);
      rootGroup.add(new THREE.LineSegments(lineGeo, lineMat));
    }

    const raycaster = new THREE.Raycaster();
    const pointer = new THREE.Vector2(-99, -99);
    let pointerTargetX = 0;
    let pointerTargetY = 0;
    let hoveredIndex: number | null = null;

    const handlePointerMove = (ev: PointerEvent) => {
      const rect = renderer.domElement.getBoundingClientRect();
      const nx = ((ev.clientX - rect.left) / rect.width) * 2 - 1;
      const ny = -((ev.clientY - rect.top) / rect.height) * 2 + 1;
      pointer.set(nx, ny);
      pointerTargetX = nx * 0.22;
      pointerTargetY = ny * 0.14;

      raycaster.setFromCamera(pointer, camera);
      const hits = raycaster.intersectObjects(meshes, false);
      if (hits.length > 0) {
        const idx = hits[0].object.userData.index as number;
        hoveredIndex = idx;
        const item = graphItems[idx];
        renderer.domElement.style.cursor = 'pointer';
        setHoverInfo({
          x: Math.min(rect.width - 200, Math.max(12, ev.clientX - rect.left + 12)),
          y: Math.max(12, ev.clientY - rect.top - 16),
          item: {
            kind: item.kind,
            name: item.name,
            namespace: item.namespace,
            podUid: item.podUid,
            status: item.status,
            detail: item.detail
          }
        });
      } else {
        hoveredIndex = null;
        renderer.domElement.style.cursor = 'default';
        setHoverInfo(null);
      }
    };

    const handlePointerLeave = () => {
      hoveredIndex = null;
      pointerTargetX = 0;
      pointerTargetY = 0;
      renderer.domElement.style.cursor = 'default';
      setHoverInfo(null);
    };

    const handleClick = () => {
      if (hoveredIndex !== null) {
        const item = graphItems[hoveredIndex];
        onSelectRef.current?.({
          kind: item.kind,
          name: item.name,
          namespace: item.namespace,
          podUid: item.podUid,
          status: item.status,
          detail: item.detail
        });
      }
    };

    renderer.domElement.addEventListener('pointermove', handlePointerMove);
    renderer.domElement.addEventListener('pointerleave', handlePointerLeave);
    renderer.domElement.addEventListener('click', handleClick);

    const resizeObserver = new ResizeObserver(() => {
      const w = container.clientWidth || 560;
      const h = container.clientHeight || 290;
      camera.aspect = w / h;
      camera.updateProjectionMatrix();
      renderer.setSize(w, h);
      renderer.render(scene, camera);
    });
    resizeObserver.observe(container);
    renderer.render(scene, camera);

    let rafId = 0;
    const startTime = performance.now();

    const renderFrame = (now: number) => {
      const elapsed = (now - startTime) * 0.001;

      if (!reducedMotion) {
        rootGroup.rotation.y += (pointerTargetX - rootGroup.rotation.y) * 0.04 + 0.0014;
        rootGroup.rotation.x += (-pointerTargetY - rootGroup.rotation.x) * 0.04;
        meshes.forEach((mesh, idx) => {
          const base = graphItems[idx].basePos;
          mesh.position.y = base.y + Math.sin(elapsed * 1.4 + idx * 0.7) * 0.07;
          mesh.rotation.y = elapsed * 0.4 + idx * 0.2;
        });
      } else {
        rootGroup.rotation.y = 0.25;
        rootGroup.rotation.x = 0.08;
      }

      renderer.render(scene, camera);
      if (!reducedMotion) {
        rafId = requestAnimationFrame(renderFrame);
      }
    };

    if (reducedMotion) {
      renderFrame(performance.now());
    } else {
      rafId = requestAnimationFrame(renderFrame);
    }

    return () => {
      cancelAnimationFrame(rafId);
      resizeObserver.disconnect();
      renderer.domElement.removeEventListener('pointermove', handlePointerMove);
      renderer.domElement.removeEventListener('pointerleave', handlePointerLeave);
      renderer.domElement.removeEventListener('click', handleClick);
      disposables.forEach((d) => d.dispose());
      renderer.dispose();
    };
  }, [nodes, deployments, pods, connected, reducedMotion]);

  return (
    <div style={{ position: 'relative', width: '100%', height: '100%' }}>
      <div ref={mountRef} style={{ width: '100%', height: '100%' }} />
      {hoverInfo && (
        <div
          className="topology-tooltip"
          style={{ left: hoverInfo.x, top: hoverInfo.y }}
        >
          <div style={{ fontWeight: 700, color: 'var(--text)' }}>
            {hoverInfo.item.kind}: {hoverInfo.item.name}
          </div>
          <div style={{ color: 'var(--accent-blue)', fontSize: '0.72rem' }}>
            Status: {hoverInfo.item.status}
          </div>
          <div style={{ color: 'var(--text-secondary)', fontSize: '0.7rem' }}>
            {hoverInfo.item.detail}
          </div>
        </div>
      )}
    </div>
  );
}
