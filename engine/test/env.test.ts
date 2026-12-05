import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { expect, test } from 'vitest';
import { readEnv } from '../src/env';

test('without a .env file the process environment is used (a container gets its settings this way)', () => {
  const missing = new URL(`file://${mkdtempSync(`${tmpdir()}/env-`)}/.env`);
  expect(readEnv(missing, { HEDERA_OPERATOR_ID: '0.0.5', API_URL: 'http://x:1' })).toMatchObject({ HEDERA_OPERATOR_ID: '0.0.5', API_URL: 'http://x:1' });
});

test('the process environment overrides the .env file', () => {
  const file = `${mkdtempSync(`${tmpdir()}/env-`)}/.env`;
  writeFileSync(file, '# comment\nAPI_URL=http://a:1\nSEPOLIA_RPC_URL=https://rpc\n');
  expect(readEnv(new URL(`file://${file}`), { API_URL: 'http://b:2' })).toMatchObject({ API_URL: 'http://b:2', SEPOLIA_RPC_URL: 'https://rpc' });
});
