import React from 'react';
import { createRoot } from 'react-dom/client';
import App, { ErrorBoundary } from './App';

// service worker: cache the app shell so the page survives NAS hiccups
if ('serviceWorker' in navigator && import.meta.env.PROD) {
  navigator.serviceWorker.register('/sw.js').catch(() => {});
}

createRoot(document.getElementById('root')!).render(
  <React.StrictMode>
    <ErrorBoundary>
      <App />
    </ErrorBoundary>
  </React.StrictMode>
);
