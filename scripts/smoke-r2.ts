import { generateUploadUrl, generateDownloadUrl } from '../src/lib/r2.ts';
import { getR2Config } from '../src/lib/config.ts';
import { S3Client, DeleteObjectCommand } from '@aws-sdk/client-s3';

const SESSION = `vercel-smoke-${Date.now()}`;
const PAYLOAD = `vercel-smoke ${new Date().toISOString()}`;

async function main() {
  console.log('1. generateUploadUrl');
  const { url: putUrl, key } = await generateUploadUrl(SESSION);
  console.log('   key:', key);
  console.log('   host:', new URL(putUrl).host);
  console.log('   signed:', putUrl.includes('X-Amz-Signature'));

  console.log('2. PUT payload via presigned URL');
  const putRes = await fetch(putUrl, {
    method: 'PUT',
    headers: { 'Content-Type': 'application/zip' },
    body: PAYLOAD,
  });
  if (!putRes.ok) throw new Error(`PUT failed ${putRes.status}: ${await putRes.text()}`);
  console.log('   PUT', putRes.status);

  console.log('3. generateDownloadUrl + GET');
  const getUrl = await generateDownloadUrl(key);
  const getRes = await fetch(getUrl);
  if (!getRes.ok) throw new Error(`GET failed ${getRes.status}`);
  const body = await getRes.text();
  if (body !== PAYLOAD) throw new Error(`body mismatch: ${body}`);
  console.log('   GET roundtrip OK');

  console.log('4. cleanup');
  const cfg = getR2Config();
  const cleanup = new S3Client({
    region: 'auto',
    endpoint: cfg.endpoint,
    credentials: { accessKeyId: cfg.accessKeyId, secretAccessKey: cfg.secretAccessKey },
  });
  await cleanup.send(new DeleteObjectCommand({ Bucket: cfg.bucket, Key: key }));
  console.log('VERCEL SMOKE TEST PASSED');
}

main().catch((e) => {
  console.error('FAIL:', e);
  process.exit(1);
});
