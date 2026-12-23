import React from 'react';
import ReactDOM from 'react-dom/client';
import App from './App';
import './index.css';
import { ensureStorageSchema } from '@core/utils/storage';
import { reloadOnceForChunkError } from '@core/utils/lazyWithRetry';

// Auto-recover when Vite fails to preload a stale chunk after a new deploy.
try {
    window.addEventListener('vite:preloadError', (event) => {
        event?.preventDefault?.();
        reloadOnceForChunkError();
    });
} catch {
    // Ignore in non-browser environments
}

// Wipe legacy persisted blobs from previous schema versions on the very first
// load after a deploy. Runs synchronously before React mounts so no component
// can ever read stale state from a bumped schema version.
ensureStorageSchema();

// Enforce light theme and opt-out of forced browser auto-darkening across all client devices
try {
    document.documentElement.classList.remove('dark');
    document.documentElement.setAttribute('data-theme', 'light');
    document.documentElement.style.colorScheme = 'only light';
    if (document.body) {
        document.body.classList.remove('dark');
        document.body.style.colorScheme = 'only light';
    }
} catch {
    // Ignore in non-browser environments
}

ReactDOM.createRoot(document.getElementById('root')).render(
    <React.StrictMode>
        <App />
    </React.StrictMode>
);

// Tell the boot watchdog in index.html that the bundle parsed and React started.
try {
    window.__meatynsBooted?.();
} catch {
    // ignore
}
