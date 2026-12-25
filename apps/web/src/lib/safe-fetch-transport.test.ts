/**
 * Тесты реального транспорта `nodeHttpRequest` из `safe-fetch.ts`:
 * против локального `node:http`-сервера на 127.0.0.1 (случайный порт),
 * без внешней сети. Приватность проверяет `resolvePublicTarget`
 * (см. `safe-fetch.test.ts`), а транспорт лишь подключается к pin.
 */

import http from 'node:http';
import type { AddressInfo, Socket } from 'node:net';

import { describe, expect, it } from 'vitest';

import { nodeHttpRequest, type DnsAddress } from './safe-fetch';

interface LocalServer {
  readonly url: URL;
  close(): Promise<void>;
}

/**
 * Вспомогательный сервер на 127.0.0.1: слушает произвольный порт,
 * отслеживает сокеты, чтобы `close()` гарантированно завершился даже
 * с keep-alive соединениями (иначе тесты могут висеть на teardown).
 */
async function startLocalServer(
  onRequest: (req: http.IncomingMessage, res: http.ServerResponse) => void,
): Promise<LocalServer> {
  const sockets = new Set<Socket>();
  const server = http.createServer(onRequest);
  server.on('connection', (socket) => {
    sockets.add(socket);
    socket.on('close', () => sockets.delete(socket));
  });
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => resolve());
  });
  const { port } = server.address() as AddressInfo;
  return {
    url: new URL(`http://127.0.0.1:${port}/`),
    close: async () => {
      for (const socket of sockets) {
        socket.destroy();
      }
      await new Promise<void>((resolve) => server.close(() => resolve()));
    },
  };
}

const LOOPBACK_PIN: DnsAddress = { address: '127.0.0.1', family: 4 };

describe('nodeHttpRequest (реальный транспорт против 127.0.0.1)', () => {
  it('тело больше maxBytes → truncated:true, префикс ровно до лимита, без зависания', async () => {
    const payload = Buffer.alloc(64 * 1024, 0x61); // 'a' * 65536
    const server = await startLocalServer((_req, res) => {
      res.writeHead(200, { 'content-type': 'application/octet-stream' });
      res.end(payload);
    });
    try {
      const raw = await nodeHttpRequest(server.url, {
        method: 'GET',
        headers: {},
        pin: LOOPBACK_PIN,
        signal: AbortSignal.timeout(5000),
        maxBytes: 1000,
      });
      expect(raw.status).toBe(200);
      expect(raw.truncated).toBe(true);
      expect(Buffer.byteLength(raw.body, 'utf8')).toBe(1000);
      expect(Buffer.from(raw.body, 'utf8')).toEqual(payload.subarray(0, 1000));
    } finally {
      await server.close();
    }
  });

  it('тело не больше maxBytes → truncated:false, тело целиком', async () => {
    const server = await startLocalServer((_req, res) => {
      res.writeHead(200, { 'content-type': 'text/plain' });
      res.end('hello world');
    });
    try {
      const raw = await nodeHttpRequest(server.url, {
        method: 'GET',
        headers: {},
        pin: LOOPBACK_PIN,
        signal: AbortSignal.timeout(5000),
        maxBytes: 1024,
      });
      expect(raw.status).toBe(200);
      expect(raw.truncated).toBe(false);
      expect(raw.body).toBe('hello world');
    } finally {
      await server.close();
    }
  });

  it('обрыв тела до завершения (без превышения лимита) → reject', async () => {
    const server = await startLocalServer((_req, res) => {
      res.writeHead(200, { 'content-length': '1000' });
      res.write('partial');
      res.socket?.destroy();
    });
    try {
      let resolved = false;
      let caught: unknown;
      try {
        await nodeHttpRequest(server.url, {
          method: 'GET',
          headers: {},
          pin: LOOPBACK_PIN,
          signal: AbortSignal.timeout(5000),
          maxBytes: 1024,
        });
        resolved = true;
      } catch (err) {
        caught = err;
      }
      expect(resolved).toBe(false);
      expect(caught).toBeInstanceOf(Error);
    } finally {
      await server.close();
    }
  });
});
