import { createHash } from 'node:crypto';
import { createServer, type Server } from 'node:net';

function listen(pipe: string): Promise<Server> {
  return new Promise((resolve, reject) => {
    const server = createServer((socket) => socket.destroy());
    server.once('error', reject);
    server.listen(pipe, () => resolve(server));
  });
}

/**
 * Serialises syncs across processes (the app and any number of agent CLIs).
 * Windows releases a named pipe when its owner dies, so the lock cannot go stale.
 */
export async function withSyncLock<T>(repositoryPath: string, action: () => Promise<T>, timeoutMs = 60_000): Promise<T> {
  const id = createHash('sha256').update(repositoryPath.toLocaleLowerCase('en-US')).digest('hex').slice(0, 16);
  const deadline = Date.now() + timeoutMs;
  let server: Server;
  for (;;) {
    try {
      server = await listen(`\\\\.\\pipe\\clankerskills-${id}`);
      break;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'EADDRINUSE') throw error;
      if (Date.now() >= deadline) {
        throw Object.assign(new Error('Another Clankerskills sync is still running. Try again shortly.'), { statusCode: 409 });
      }
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
  }
  try {
    return await action();
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
}
