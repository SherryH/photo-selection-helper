import { describe, it, expect, beforeEach, vi } from 'vitest';

const getSignedUrlMock = vi.fn();

vi.mock('@aws-sdk/s3-request-presigner', () => ({
  getSignedUrl: getSignedUrlMock,
}));

beforeEach(async () => {
  process.env.R2_ACCOUNT_ID = 'test-account';
  process.env.R2_ACCESS_KEY_ID = 'test-key';
  process.env.R2_SECRET_ACCESS_KEY = 'test-secret';
  process.env.R2_BUCKET = 'test-bucket';
  process.env.R2_ENDPOINT = 'https://test.r2.cloudflarestorage.com';
  getSignedUrlMock.mockReset();
  const mod = await import('../r2');
  mod.__resetClientForTests();
});

describe('generateUploadUrl', () => {
  it('returns presigned PUT URL and key for sessions/{id}/upload.zip', async () => {
    getSignedUrlMock.mockResolvedValueOnce('https://signed.example/put');
    const { generateUploadUrl } = await import('../r2');
    const result = await generateUploadUrl('abc-123');
    expect(result).toEqual({
      url: 'https://signed.example/put',
      key: 'sessions/abc-123/upload.zip',
    });

    const [, command, opts] = getSignedUrlMock.mock.calls[0];
    expect(command.constructor.name).toBe('PutObjectCommand');
    expect(command.input).toMatchObject({
      Bucket: 'test-bucket',
      Key: 'sessions/abc-123/upload.zip',
      ContentType: 'application/zip',
    });
    expect(opts.expiresIn).toBe(15 * 60);
  });
});

describe('generateDownloadUrl', () => {
  it('returns presigned GET URL for any key', async () => {
    getSignedUrlMock.mockResolvedValueOnce('https://signed.example/get');
    const { generateDownloadUrl } = await import('../r2');
    const url = await generateDownloadUrl('sessions/abc/thumbs/1.jpg');
    expect(url).toBe('https://signed.example/get');

    const [, command, opts] = getSignedUrlMock.mock.calls[0];
    expect(command.constructor.name).toBe('GetObjectCommand');
    expect(command.input).toMatchObject({
      Bucket: 'test-bucket',
      Key: 'sessions/abc/thumbs/1.jpg',
    });
    expect(opts.expiresIn).toBe(60 * 60);
  });
});

describe('getR2Config', () => {
  it('throws when a required env var is missing', async () => {
    delete process.env.R2_ENDPOINT;
    const { getR2Config } = await import('../config');
    expect(() => getR2Config()).toThrow(/R2_ENDPOINT/);
  });
});
