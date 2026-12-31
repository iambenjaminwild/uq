import React from 'react';
import { createRoot } from 'react-dom/client';
import App, { ErrorBoundary } from './App';
import { reportError } from './diag';
import { initUqCore, benchCore, wasmCoreWanted } from './uqCore';
import { parseUltClient } from './chartUtils';

const CHUNK_RELOAD_KEY = 'uq-chunk-reload-at';
export function isChunkLoadError(err: unknown): boolean {
  const msg = String((err as { message?: unknown })?.message ?? err ?? '');
  return /ChunkLoadError|Failed to fetch dynamically imported module|Importing a module script failed|Loading (CSS )?chunk \S+ failed/i.test(msg);
}
export function reloadOnceForChunkError(err: unknown): boolean {
  if (!isChunkLoadError(err)) return false;
  try {
    const last = Number(sessionStorage.getItem(CHUNK_RELOAD_KEY) || 0);
    if (Date.now() - last < 30_000) return false;
    sessionStorage.setItem(CHUNK_RELOAD_KEY, String(Date.now()));
  } catch { /* proceed with reload */ }
  location.reload();
  return true;
}

window.addEventListener('vite:preloadError', e => {
  if (reloadOnceForChunkError(e.payload ?? 'Failed to fetch dynamically imported module')) {
    e.preventDefault();
  }
});
window.addEventListener('error', e => reportError('window', e.error ?? e.message));
window.addEventListener('unhandledrejection', e => {
  if (reloadOnceForChunkError(e.reason)) return;
  reportError('unhandledrejection', e.reason);
});

// service worker: cache the app shell so the page survives NAS hiccups
if ('serviceWorker' in navigator && import.meta.env.PROD) {
  navigator.serviceWorker.register('/sw.js').catch(() => {});
  // offline mode: quietly re-warm the library + cover cache on each launch
  if (localStorage.getItem('uq-offline-mode') === '1') {
    navigator.serviceWorker.ready
      .then(reg => (reg.active ?? reg.waiting ?? reg.installing)?.postMessage({ type: 'PRECACHE' }))
      .catch(() => {});
  }
}

// Rust uq-core WASM — opt-in via ?core=wasm; &bench logs TS-vs-wasm timings.
if (wasmCoreWanted()) {
  initUqCore().then(w => {
    if (w && new URLSearchParams(location.search).has('bench')) benchCore(parseUltClient);
  });
}

createRoot(document.getElementById('root')!).render(
  <React.StrictMode>
    <ErrorBoundary>
      <App />
    </ErrorBoundary>
  </React.StrictMode>
);
