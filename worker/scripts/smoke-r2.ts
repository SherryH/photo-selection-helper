import { uploadToR2, listSessionKeys, downloadToFile } from '../src/r2.js';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { readFile, unlink } from 'node:fs/promises';
import { DeleteObjectCommand } from '@aws-sdk/client-s3';
import { getS3Client } from '../src/r2.js';
import { getR2Config } from '../src/config.js';

const SESSION = `smoke-${Date.now()}`;
const KEY = `sessions/${SESSION}/hello.txt`;
const PAYLOAD = `smoke-test ${new Date().toISOString()}`;

async function main() {
  console.log('1. uploadToR2 →', KEY);
  await uploadToR2(KEY, Buffer.from(PAYLOAD), 'text/plain');

  console.log('2. listSessionKeys →');
  const keys = await listSessionKeys(SESSION);
  console.log('   keys:', keys);
  if (!keys.includes(KEY)) throw new Error(`uploaded key not in list: ${keys.join(',')}`);

  const dest = join(tmpdir(), `smoke-${Date.now()}.txt`);
  console.log('3. downloadToFile →', dest);
  await downloadToFile(KEY, dest);
  const got = (await readFile(dest, 'utf8')).toString();
  if (got !== PAYLOAD) throw new Error(`payload mismatch: ${got}`);
  console.log('   payload roundtrip OK');
  await unlink(dest);

  console.log('4. cleanup');
  const cfg = getR2Config();
  await getS3Client().send(new DeleteObjectCommand({ Bucket: cfg.bucket, Key: KEY }));
  console.log('SMOKE TEST PASSED');
}

main().catch((e) => {
  console.error('SMOKE TEST FAILED:', e);
  process.exit(1);
});
