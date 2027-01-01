import { once } from 'node:events';
import { createConnection } from 'node:net';
import { setTimeout as delay } from 'node:timers/promises';

// During a watchexec restart the listening socket disappears while Cargo builds.
// Wait before forwarding, so we never replay a form submission or buffer uploads.
async function connect(host, port, signal) {
  const socket = createConnection({ host, port });
  try {
    await once(socket, 'connect', { signal });
  } finally {
    socket.destroy();
  }
}

export function backendReady(host, port, shutdown, probe = connect) {
  let pending;
  async function wait() {
    const signal = AbortSignal.any([shutdown, AbortSignal.timeout(120_000)]);
    while (!signal.aborted) {
      try {
        await probe(host, port, signal);
        return true;
      } catch (error) {
        if (error.code !== 'ECONNREFUSED') return false;
        await delay(200, undefined, { signal }).catch(() => {});
      }
    }
    return false;
  }
  return () => pending ??= wait().finally(() => { pending = undefined; });
}
