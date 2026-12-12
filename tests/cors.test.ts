import test from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import app from '../api';
import { testOrigin } from '../api/utils';

const safariOrigin =
  'safari-web-extension://e0b5d7c7-c079-484b-8825-44d261383cb6';

test('origin allowlist accepts Safari UUIDs and rejects other sites', () => {
  assert.equal(testOrigin(safariOrigin), true);
  assert.equal(testOrigin(safariOrigin.toUpperCase()), true);
  assert.equal(testOrigin('https://example.com'), false);
  assert.equal(testOrigin('safari-web-extension://not-a-uuid'), false);
});

test('Safari extension CORS preflight succeeds', async (t) => {
  const server = app.listen(0);
  t.after(async () => {
    await new Promise<void>((resolve, reject) => {
      server.close((error) => (error ? reject(error) : resolve()));
    });
  });
  await once(server, 'listening');

  const address = server.address();
  assert.ok(address && typeof address === 'object');
  const response = await fetch(`http://127.0.0.1:${address.port}/api/status`, {
    method: 'OPTIONS',
    headers: {
      Origin: safariOrigin,
      'Access-Control-Request-Method': 'GET',
      'Access-Control-Request-Headers': 'authorization,content-type',
    },
  });

  assert.equal(response.status, 204);
  assert.equal(
    response.headers.get('access-control-allow-origin'),
    safariOrigin,
  );
  assert.equal(
    response.headers.get('access-control-allow-headers'),
    'Authorization,Content-Type',
  );
  assert.match(
    response.headers.get('access-control-allow-methods') ?? '',
    /GET/,
  );
});
