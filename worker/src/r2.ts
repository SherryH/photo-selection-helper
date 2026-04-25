import { createWriteStream } from 'node:fs';
import { mkdir } from 'node:fs/promises';
import { dirname } from 'node:path';
import { pipeline } from 'node:stream/promises';
import { Readable } from 'node:stream';
import {
  S3Client,
  GetObjectCommand,
  PutObjectCommand,
  ListObjectsV2Command,
} from '@aws-sdk/client-s3';
import { getR2Config, R2_REGION, SESSION_PREFIX } from './config.js';

let cachedClient: S3Client | null = null;

export function getS3Client(): S3Client {
  if (cachedClient) return cachedClient;
  const cfg = getR2Config();
  cachedClient = new S3Client({
    region: R2_REGION,
    endpoint: cfg.endpoint,
    credentials: {
      accessKeyId: cfg.accessKeyId,
      secretAccessKey: cfg.secretAccessKey,
    },
  });
  return cachedClient;
}

export async function uploadToR2(
  key: string,
  body: Buffer | Uint8Array,
  contentType?: string,
): Promise<void> {
  const cfg = getR2Config();
  await getS3Client().send(
    new PutObjectCommand({
      Bucket: cfg.bucket,
      Key: key,
      Body: body,
      ContentType: contentType,
    }),
  );
}

export async function downloadToFile(key: string, destPath: string): Promise<void> {
  const cfg = getR2Config();
  const response = await getS3Client().send(
    new GetObjectCommand({ Bucket: cfg.bucket, Key: key }),
  );
  if (!response.Body) {
    throw new Error(`R2 object ${key} has empty body`);
  }
  await mkdir(dirname(destPath), { recursive: true });
  const stream = response.Body as Readable;
  await pipeline(stream, createWriteStream(destPath));
}

export async function listSessionKeys(sessionId: string, subPrefix = ''): Promise<string[]> {
  const cfg = getR2Config();
  const prefix = subPrefix
    ? `${SESSION_PREFIX}/${sessionId}/${subPrefix}`
    : `${SESSION_PREFIX}/${sessionId}/`;
  const keys: string[] = [];
  let continuationToken: string | undefined;
  do {
    const response = await getS3Client().send(
      new ListObjectsV2Command({
        Bucket: cfg.bucket,
        Prefix: prefix,
        ContinuationToken: continuationToken,
      }),
    );
    for (const obj of response.Contents ?? []) {
      if (obj.Key) keys.push(obj.Key);
    }
    continuationToken = response.IsTruncated ? response.NextContinuationToken : undefined;
  } while (continuationToken);
  return keys;
}

export function __resetClientForTests(): void {
  cachedClient = null;
}
