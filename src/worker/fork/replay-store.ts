import type { Env } from '../env';

/**
 * Recordings live in an R2 bucket of another Cloudflare account, which a Worker binding can't reach, so they go
 * through R2's S3 API with a key limited to that bucket. All three are Worker secrets.
 */
export interface ReplayEnv extends Env {
  /** https://<account id>.r2.cloudflarestorage.com/<bucket> */
  REPLAY_S3_URL?: string;
  REPLAY_S3_KEY_ID?: string;
  REPLAY_S3_SECRET?: string;
}

export const storageReady = (env: ReplayEnv) => !!(env.REPLAY_S3_URL && env.REPLAY_S3_KEY_ID && env.REPLAY_S3_SECRET);

const enc = new TextEncoder();
const hex = (b: ArrayBuffer) => Array.from(new Uint8Array(b), (x) => x.toString(16).padStart(2, '0')).join('');
const sha256 = async (s: string) => hex(await crypto.subtle.digest('SHA-256', enc.encode(s)));
async function hmac(key: ArrayBuffer | Uint8Array<ArrayBuffer>, data: string) {
  const k = await crypto.subtle.importKey('raw', key, { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  return crypto.subtle.sign('HMAC', k, enc.encode(data));
}

/** AWS Signature V4 headers. Keys here only hold [A-Za-z0-9_./-], so the path needs no further encoding. */
export async function signedHeaders(env: ReplayEnv, method: string, url: URL, now = new Date()): Promise<Record<string, string>> {
  const time = now.toISOString().replace(/[-:]|\.\d{3}/g, '');
  const day = time.slice(0, 8);
  const scope = `${day}/auto/s3/aws4_request`;
  const payload = 'UNSIGNED-PAYLOAD'; // the connection is already TLS
  const names = 'host;x-amz-content-sha256;x-amz-date';
  const canonical = [method, url.pathname, '', `host:${url.host}`, `x-amz-content-sha256:${payload}`, `x-amz-date:${time}`, '', names, payload].join('\n');
  const toSign = ['AWS4-HMAC-SHA256', time, scope, await sha256(canonical)].join('\n');
  let key: ArrayBuffer | Uint8Array<ArrayBuffer> = new Uint8Array(enc.encode(`AWS4${env.REPLAY_S3_SECRET}`));
  for (const part of [day, 'auto', 's3', 'aws4_request']) key = await hmac(key, part);
  const signature = hex(await hmac(key, toSign));
  return {
    'x-amz-content-sha256': payload,
    'x-amz-date': time,
    Authorization: `AWS4-HMAC-SHA256 Credential=${env.REPLAY_S3_KEY_ID}/${scope}, SignedHeaders=${names}, Signature=${signature}`,
  };
}

async function call(env: ReplayEnv, method: 'PUT' | 'GET' | 'DELETE', key: string, body?: ArrayBuffer): Promise<Response> {
  const url = new URL(`${env.REPLAY_S3_URL!.replace(/\/+$/, '')}/${key}`);
  return fetch(url, { method, headers: await signedHeaders(env, method, url), body });
}

export const partKey = (siteId: string, sessionId: string, part: string) => `replays/${siteId}/${sessionId}/${part}`;

export async function putPart(env: ReplayEnv, key: string, body: ArrayBuffer) {
  const res = await call(env, 'PUT', key, body);
  await res.body?.cancel();
  if (!res.ok) throw new Error(`replay storage: PUT answered ${res.status}`);
}

/** null when the recording has already been deleted. */
export async function getPart(env: ReplayEnv, key: string): Promise<ReadableStream | null> {
  const res = await call(env, 'GET', key);
  if (res.ok) return res.body;
  await res.body?.cancel();
  if (res.status === 404) return null;
  throw new Error(`replay storage: GET answered ${res.status}`);
}

export async function deletePart(env: ReplayEnv, key: string) {
  const res = await call(env, 'DELETE', key);
  await res.body?.cancel();
  if (!res.ok && res.status !== 404) throw new Error(`replay storage: DELETE answered ${res.status}`);
}
