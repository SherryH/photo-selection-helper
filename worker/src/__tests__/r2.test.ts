import { describe, it, expect, beforeEach, vi } from 'vitest';

const sendMock = vi.fn();

vi.mock('@aws-sdk/client-s3', async () => {
  const actual = await vi.importActual<typeof import('@aws-sdk/client-s3')>(
    '@aws-sdk/client-s3',
  );
  return {
    ...actual,
    S3Client: vi.fn().mockImplementation(() => ({ send: sendMock })),
  };
});

beforeEach(async () => {
  process.env.R2_ACCOUNT_ID = 'test-account';
  process.env.R2_ACCESS_KEY_ID = 'test-key';
  process.env.R2_SECRET_ACCESS_KEY = 'test-secret';
  process.env.R2_BUCKET = 'test-bucket';
  process.env.R2_ENDPOINT = 'https://test.r2.cloudflarestorage.com';
  sendMock.mockReset();
  const mod = await import('../r2.js');
  mod.__resetClientForTests();
});

describe('uploadToR2', () => {
  it('sends PutObjectCommand with bucket, key, body, content-type', async () => {
    const { uploadToR2 } = await import('../r2.js');
    sendMock.mockResolvedValueOnce({});
    const buf = Buffer.from('hello');
    await uploadToR2('sessions/abc/foo.txt', buf, 'text/plain');
    expect(sendMock).toHaveBeenCalledOnce();
    const cmd = sendMock.mock.calls[0][0];
    expect(cmd.constructor.name).toBe('PutObjectCommand');
    expect(cmd.input).toMatchObject({
      Bucket: 'test-bucket',
      Key: 'sessions/abc/foo.txt',
      Body: buf,
      ContentType: 'text/plain',
    });
  });
});

describe('listSessionKeys', () => {
  it('paginates and returns all keys under sessions/{id}/', async () => {
    const { listSessionKeys } = await import('../r2.js');
    sendMock
      .mockResolvedValueOnce({
        Contents: [{ Key: 'sessions/s1/photos/a.jpg' }, { Key: 'sessions/s1/photos/b.jpg' }],
        IsTruncated: true,
        NextContinuationToken: 'token-1',
      })
      .mockResolvedValueOnce({
        Contents: [{ Key: 'sessions/s1/photos/c.jpg' }],
        IsTruncated: false,
      });

    const keys = await listSessionKeys('s1');
    expect(keys).toEqual([
      'sessions/s1/photos/a.jpg',
      'sessions/s1/photos/b.jpg',
      'sessions/s1/photos/c.jpg',
    ]);
    expect(sendMock).toHaveBeenCalledTimes(2);
    const firstCmd = sendMock.mock.calls[0][0];
    expect(firstCmd.input).toMatchObject({
      Bucket: 'test-bucket',
      Prefix: 'sessions/s1/',
      ContinuationToken: undefined,
    });
    const secondCmd = sendMock.mock.calls[1][0];
    expect(secondCmd.input.ContinuationToken).toBe('token-1');
  });

  it('honors subPrefix to scope listing', async () => {
    const { listSessionKeys } = await import('../r2.js');
    sendMock.mockResolvedValueOnce({ Contents: [], IsTruncated: false });
    await listSessionKeys('s1', 'thumbs/');
    const cmd = sendMock.mock.calls[0][0];
    expect(cmd.input.Prefix).toBe('sessions/s1/thumbs/');
  });
});

describe('getR2Config', () => {
  it('throws when a required env var is missing', async () => {
    delete process.env.R2_BUCKET;
    const { getR2Config } = await import('../config.js');
    expect(() => getR2Config()).toThrow(/R2_BUCKET/);
  });
});
