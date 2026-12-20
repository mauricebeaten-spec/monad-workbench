import type {SyncClient} from './sync-client';

// Leave five seconds of the one-minute delivery budget for transport and application.
export const IDLE_PULL_MS = 55_000;
export const PENDING_RETRY_MS = 2_500;
export const SYNC_DEBOUNCE_MS = 1_000;

export function scheduleSync(client: SyncClient, spaces: () => string[], onError: () => void) {
  let stopped = false;
  let checking = false;
  let idle: ReturnType<typeof setTimeout>;
  let wake: ReturnType<typeof setTimeout> | undefined;
  let lastStart = -Infinity;

  function dispatch() {
    if (stopped || document.hidden || client.running) return false;
    lastStart = Date.now();
    clearTimeout(idle);
    idle = setTimeout(onIdle, IDLE_PULL_MS);
    void client.sync(spaces()).catch(onError);
    return true;
  }

  function onIdle() {
    if (stopped || document.hidden) return;
    if (wake !== undefined) return;
    if (!dispatch()) idle = setTimeout(onIdle, PENDING_RETRY_MS);
  }

  function onWake() {
    wake = undefined;
    if (stopped || document.hidden) return;
    // An earlier request cannot contain local changes committed while it was in flight.
    if (!dispatch()) wake = setTimeout(onWake, 100);
  }

  function request() {
    if (!stopped && !document.hidden && wake === undefined) {
      wake = setTimeout(onWake, SYNC_DEBOUNCE_MS);
    }
  }

  function disconnect() {
    client.disconnected();
    onError();
  }

  function reconnect() {
    disconnect();
    request();
  }

  async function retryPending() {
    if (stopped || document.hidden || client.running || checking) return;
    checking = true;
    const previousStart = lastStart;
    try {
      if (await client.hasPending() && previousStart === lastStart && dispatch()) {
        // This run serves an outstanding wake, including a just-committed local operation.
        clearTimeout(wake);
        wake = undefined;
      }
    } catch {
      if (!stopped) onError();
    } finally {
      checking = false;
    }
  }

  document.addEventListener('visibilitychange', request);
  window.addEventListener('focus', request);
  window.addEventListener('offline', disconnect);
  window.addEventListener('online', reconnect);
  const retry = setInterval(() => void retryPending(), PENDING_RETRY_MS);
  dispatch();
  return {
    request,
    stop() {
      stopped = true;
      clearTimeout(wake);
      clearTimeout(idle);
      clearInterval(retry);
      document.removeEventListener('visibilitychange', request);
      window.removeEventListener('focus', request);
      window.removeEventListener('offline', disconnect);
      window.removeEventListener('online', reconnect);
    },
  };
}
