import { S3Client, GetObjectCommand, PutObjectCommand } from '@aws-sdk/client-s3';
import { getSignedUrl } from '@aws-sdk/s3-request-presigner';
import {
  getR2Config,
  R2_REGION,
  UPLOAD_URL_EXPIRES_SECONDS,
  DOWNLOAD_URL_EXPIRES_SECONDS,
  SESSION_PREFIX,
} from './config';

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

export function uploadKeyForSession(sessionId: string): string {
  return `${SESSION_PREFIX}/${sessionId}/upload.zip`;
}

export async function generateUploadUrl(sessionId: string): Promise<{ url: string; key: string }> {
  const cfg = getR2Config();
  const key = uploadKeyForSession(sessionId);
  const command = new PutObjectCommand({
    Bucket: cfg.bucket,
    Key: key,
    ContentType: 'application/zip',
  });
  const url = await getSignedUrl(getS3Client(), command, {
    expiresIn: UPLOAD_URL_EXPIRES_SECONDS,
  });
  return { url, key };
}

export async function generateDownloadUrl(key: string): Promise<string> {
  const cfg = getR2Config();
  const command = new GetObjectCommand({
    Bucket: cfg.bucket,
    Key: key,
  });
  return getSignedUrl(getS3Client(), command, {
    expiresIn: DOWNLOAD_URL_EXPIRES_SECONDS,
  });
}

export function __resetClientForTests(): void {
  cachedClient = null;
}
