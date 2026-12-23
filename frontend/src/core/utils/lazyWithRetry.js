import { lazy } from "react";

const CHUNK_RELOAD_STORAGE_KEY = "meatyns_chunk_reload_at";
const CHUNK_RELOAD_COOLDOWN_MS = 15000;

export function isChunkLoadError(error) {
  if (!error) return false;
  const name = String(error.name || "");
  const message = String(error.message || error || "");
  return (
    name === "ChunkLoadError" ||
    /Failed to fetch dynamically imported module|Importing a module script failed|error loading dynamically imported module|Loading chunk [\w-]+ failed|Unable to preload CSS/i.test(
      message,
    )
  );
}

/**
 * Triggers a single hard reload when a stale deployment chunk fails to load.
 * Returns true if a reload was initiated, false if cooled down (e.g. offline).
 */
export function reloadOnceForChunkError() {
  try {
    const last = Number(sessionStorage.getItem(CHUNK_RELOAD_STORAGE_KEY) || 0);
    const now = Date.now();
    if (last && now - last < CHUNK_RELOAD_COOLDOWN_MS) {
      return false;
    }
    sessionStorage.setItem(CHUNK_RELOAD_STORAGE_KEY, String(now));
    window.location.reload();
    return true;
  } catch {
    return false;
  }
}

/**
 * Drop-in replacement for React.lazy that automatically reloads the page once
 * when a stale hashed JS/CSS chunk disappears after a new deployment.
 */
export function lazyWithRetry(importer) {
  return lazy(() =>
    importer().catch((error) => {
      if (isChunkLoadError(error) && reloadOnceForChunkError()) {
        // Keep Suspense pending while the browser reloads fresh index.html
        return new Promise(() => {});
      }
      throw error;
    }),
  );
}

export default lazyWithRetry;
