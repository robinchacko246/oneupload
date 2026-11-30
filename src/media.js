// Media files on Cloudflare R2 (S3-compatible, no charge for downloads).
// Stored file links look like "r2:<key>"; older links are Vercel Blob URLs and still work while that store does.
import { DeleteObjectsCommand, GetObjectCommand, ListObjectsV2Command, PutObjectCommand, S3Client } from '@aws-sdk/client-s3';
import { Upload } from '@aws-sdk/lib-storage';
import { getSignedUrl } from '@aws-sdk/s3-request-presigner';

const env = process.env;
export const r2On = Boolean(env.R2_BUCKET && env.R2_ACCESS_KEY_ID && env.R2_SECRET_ACCESS_KEY && (env.R2_ACCOUNT_ID || env.R2_ENDPOINT));
const bucket = env.R2_BUCKET;

let client = null;
function s3() {
  if (!r2On) throw new Error('Cloudflare R2 is not set up (R2_* settings missing)');
  client ||= new S3Client({
    region: 'auto',
    endpoint: env.R2_ENDPOINT || `https://${env.R2_ACCOUNT_ID}.r2.cloudflarestorage.com`,
    forcePathStyle: Boolean(env.R2_ENDPOINT),
    credentials: { accessKeyId: env.R2_ACCESS_KEY_ID, secretAccessKey: env.R2_SECRET_ACCESS_KEY },
  });
  return client;
}

export const isR2Url = (u) => typeof u === 'string' && u.startsWith('r2:');
export const r2Key = (u) => String(u).slice(3);
export const r2Url = (key) => `r2:${key}`;

// A link the browser can PUT one file to (the size and type are part of the signature).
export function r2PutUrl(key, contentType, size) {
  return getSignedUrl(s3(), new PutObjectCommand({ Bucket: bucket, Key: key, ContentType: contentType, ContentLength: size }), {
    expiresIn: 3600,
    signableHeaders: new Set(['content-type', 'content-length']),
  });
}

// A short-lived download link (Instagram / Facebook fetch posts from it).
export function r2GetUrl(url, seconds = 2 * 60 * 60) {
  return getSignedUrl(s3(), new GetObjectCommand({ Bucket: bucket, Key: r2Key(url) }), { expiresIn: seconds });
}

// body: Buffer, Node stream or web ReadableStream (any size; large files go up in parts).
export async function r2Put(key, body, contentType) {
  await new Upload({ client: s3(), params: { Bucket: bucket, Key: key, Body: body, ContentType: contentType }, partSize: 10 * 1024 * 1024, queueSize: 3 }).done();
  return r2Url(key);
}

// { stream (web ReadableStream), contentType } or null.
export async function r2Get(url) {
  try {
    const r = await s3().send(new GetObjectCommand({ Bucket: bucket, Key: r2Key(url) }));
    return { stream: r.Body.transformToWebStream(), contentType: r.ContentType };
  } catch (err) {
    if (err?.name === 'NoSuchKey' || err?.$metadata?.httpStatusCode === 404) return null;
    throw err;
  }
}

export async function r2Del(urls) {
  const keys = [].concat(urls).filter(isR2Url).map(r2Key);
  for (let i = 0; i < keys.length; i += 1000) {
    await s3().send(new DeleteObjectsCommand({ Bucket: bucket, Delete: { Objects: keys.slice(i, i + 1000).map((Key) => ({ Key })), Quiet: true } }));
  }
}

// [{ url, key, size, uploadedAt }]
export async function r2List(prefix) {
  const out = [];
  let token;
  do {
    const r = await s3().send(new ListObjectsV2Command({ Bucket: bucket, Prefix: prefix, ContinuationToken: token }));
    for (const o of r.Contents || []) out.push({ url: r2Url(o.Key), key: o.Key, size: o.Size, uploadedAt: o.LastModified });
    token = r.IsTruncated ? r.NextContinuationToken : undefined;
  } while (token);
  return out;
}
