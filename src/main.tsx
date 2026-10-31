import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import './index.css';
import { App } from './ui/App';
import { ErrorBoundary } from './ui/ErrorBoundary';

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <ErrorBoundary resetKey="root" onHome={() => window.location.reload()}>
      <App />
    </ErrorBoundary>
  </StrictMode>,
);

// After a redeploy, an open tab may ask for lazy chunks that no longer exist. Reload once to pick up
// the new build instead of showing an error (at most once a minute, so a genuinely missing chunk cannot loop).
window.addEventListener('vite:preloadError', (e) => {
  try {
    const last = Number(sessionStorage.getItem('al.reloadedForChunk') ?? 0);
    if (Date.now() - last < 60_000) return;
    sessionStorage.setItem('al.reloadedForChunk', String(Date.now()));
  } catch {
    return;
  }
  e.preventDefault();
  window.location.reload();
});

// Dev-only handle for debugging and end-to-end scripts.
if (import.meta.env.DEV) {
  void Promise.all([import('./state/designStore'), import('./state/simStore'), import('./state/gameStore'), import('./scenarios')]).then(([d, s, g, sc]) => {
    (window as unknown as Record<string, unknown>).__al = { useDesign: d.useDesign, useSim: s.useSim, useGame: g.useGame, scenarios: sc };
  });
}
