import test from 'node:test';
import assert from 'node:assert/strict';

import { createApp } from '../src/app.js';

test('GET /healthz returns status ok', async () => {
  const server = createApp();

  await new Promise((resolve) => {
    server.listen(0, resolve);
  });

  const address = server.address();
  const url = `http://127.0.0.1:${address.port}/healthz`;
  const response = await fetch(url);
  const body = await response.json();

  assert.equal(response.status, 200);
  assert.deepEqual(body, { status: 'ok' });

  await new Promise((resolve, reject) => {
    server.close((error) => {
      if (error) reject(error);
      else resolve();
    });
  });
});
