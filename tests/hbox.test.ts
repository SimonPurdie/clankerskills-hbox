import { expect, it, vi } from 'vitest';
import { createApp } from '../src/server/app';
import type { AppService } from '../src/server/service';

it('checks the attached instance and keeps the sync shutdown guard', async () => {
  const onShutdown = vi.fn();
  const isSyncing = vi.fn(() => true);
  const app = await createApp({
    service: { isSyncing } as unknown as AppService, projectRoot: process.cwd(),
    csrfToken: 'test', port: 43127, onShutdown,
  });
  try {
    const host = '127.0.0.1:43127';
    const health = await app.inject({ url: '/health', headers: { host } });
    expect(health.headers['hbox-app-id']).toBe('clankerskills');
    const instance = String(health.headers['hbox-instance-id']);
    const stop = (id: string) => app.inject({
      method: 'POST', url: '/health',
      headers: { host, 'hbox-app-id': 'clankerskills', 'hbox-instance-id': id, 'hbox-action': 'stop' },
    });
    expect((await stop('other')).statusCode).toBe(403);
    expect((await stop(instance)).statusCode).toBe(409);
    expect(onShutdown).not.toHaveBeenCalled();
    isSyncing.mockReturnValue(false);
    expect((await stop(instance)).statusCode).toBe(202);
    await vi.waitFor(() => expect(onShutdown).toHaveBeenCalledOnce());
  } finally {
    await app.close();
  }
});
