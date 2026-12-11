import { Component, type ErrorInfo, lazy, type ReactNode, Suspense, useEffect, useState } from 'react';
import type { ShatterPhase } from './FacetGlassStage';

const LazyFacetGlassStage = lazy(() => import('./FacetGlassStage'));

function hasWebGL(): boolean {
  if (typeof window === 'undefined' || typeof document === 'undefined') return false;
  if (typeof navigator !== 'undefined' && navigator.userAgent.includes('jsdom')) return false;
  try {
    const c = document.createElement('canvas');
    return Boolean(window.WebGLRenderingContext && (c.getContext('webgl2') || c.getContext('webgl')));
  } catch {
    return false;
  }
}

class GlassBoundary extends Component<{ fallback: ReactNode; children: ReactNode }, { failed: boolean }> {
  state = { failed: false };
  static getDerivedStateFromError() {
    return { failed: true };
  }
  componentDidCatch(_e: Error, _i: ErrorInfo) {
    // Graceful static HTML/CSS smoked-glass fallback
  }
  render() {
    return this.state.failed ? this.props.fallback : this.props.children;
  }
}

function StaticShardBackdrop() {
  return (
    <div className="facet-static-backdrop" aria-hidden="true">
      <div className="facet-static-shard shard-a" />
      <div className="facet-static-shard shard-b" />
      <div className="facet-static-shard shard-c" />
      <div className="facet-static-shard shard-d" />
      <div className="facet-static-shard shard-e" />
    </div>
  );
}

export function FacetGlassBackdrop({
  pageTitle,
  pageEyebrow,
  pageSubtitle,
  shatterPhase,
  shatterToken,
  reducedMotion,
  prefer2D,
  sidebarOffsetPx = 0,
  onShatterComplete
}: {
  pageTitle: string;
  pageEyebrow: string;
  pageSubtitle: string;
  shatterPhase: ShatterPhase;
  shatterToken: number;
  reducedMotion: boolean;
  prefer2D: boolean;
  sidebarOffsetPx?: number;
  onShatterComplete?: () => void;
}) {
  const [webglReady, setWebglReady] = useState(false);

  useEffect(() => {
    setWebglReady(hasWebGL());
  }, []);

  const fallback = <StaticShardBackdrop />;
  if (!webglReady || prefer2D) {
    return fallback;
  }

  return (
    <GlassBoundary fallback={fallback}>
      <Suspense fallback={fallback}>
        <LazyFacetGlassStage
          pageTitle={pageTitle}
          pageEyebrow={pageEyebrow}
          pageSubtitle={pageSubtitle}
          shatterPhase={shatterPhase}
          shatterToken={shatterToken}
          reducedMotion={reducedMotion}
          sidebarOffsetPx={sidebarOffsetPx}
          onShatterComplete={onShatterComplete}
        />
      </Suspense>
    </GlassBoundary>
  );
}
