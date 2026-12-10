// SPDX-License-Identifier: MIT
import assert from 'node:assert/strict';
import test from 'node:test';
import { buildPrCheckTemporalConnectOptions } from './dist/pr-check-worker-factory.js';

test('buildPrCheckTemporalConnectOptions handles local plaintext and Temporal Cloud TLS + API key', () => {
  assert.deepEqual(
    buildPrCheckTemporalConnectOptions({ address: '127.0.0.1:7233', namespace: 'default' }),
    { address: '127.0.0.1:7233' },
  );
  assert.deepEqual(
    buildPrCheckTemporalConnectOptions({ address: '10.42.0.26:7233', namespace: 'default', tls: false, apiKey: '  ' }),
    { address: '10.42.0.26:7233' },
  );
  assert.deepEqual(
    buildPrCheckTemporalConnectOptions({
      address: 'qa-army-prcheck.b1fua.tmprl.cloud:7233',
      namespace: 'qa-army-prcheck.b1fua',
      apiKey: '  test-api-key  ',
    }),
    {
      address: 'qa-army-prcheck.b1fua.tmprl.cloud:7233',
      tls: true,
      apiKey: 'test-api-key',
    },
  );
  assert.deepEqual(
    buildPrCheckTemporalConnectOptions({
      address: 'qa-army-prcheck.b1fua.tmprl.cloud:7233',
      namespace: 'qa-army-prcheck.b1fua',
    }),
    {
      address: 'qa-army-prcheck.b1fua.tmprl.cloud:7233',
      tls: true,
    },
  );
  assert.deepEqual(
    buildPrCheckTemporalConnectOptions({
      address: 'custom.temporal.internal:7233',
      namespace: 'default',
      tls: true,
    }),
    {
      address: 'custom.temporal.internal:7233',
      tls: true,
    },
  );
  assert.throws(
    () => buildPrCheckTemporalConnectOptions({ address: '   ', namespace: 'default' }),
    /TEMPORAL_ADDRESS/,
  );
});
