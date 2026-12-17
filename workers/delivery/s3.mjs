const encoder = new TextEncoder();
const encode = value => encodeURIComponent(value).replace(/[!'()*]/g,
  char => '%' + char.charCodeAt(0).toString(16).toUpperCase());
export const hex = buffer => Array.from(new Uint8Array(buffer), byte =>
  byte.toString(16).padStart(2, '0')).join('');
export const digest = async value => hex(await crypto.subtle.digest('SHA-256', encoder.encode(value)));
export async function hmac(key, value) {
  const secret = await crypto.subtle.importKey('raw', typeof key === 'string' ? encoder.encode(key) : key,
    { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  return crypto.subtle.sign('HMAC', secret, encoder.encode(value));
}

async function signedUrl(env, file, method, params, extraHeaders, now = new Date()) {
  if (![env.R2_ACCESS_KEY_ID, env.R2_SECRET_ACCESS_KEY, env.R2_ACCOUNT_ID, env.R2_BUCKET_NAME]
    .every(value => typeof value === 'string' && value.trim())) throw new Error('R2 signer unavailable');
  const host = env.R2_ACCOUNT_ID + '.r2.cloudflarestorage.com';
  const path = '/' + [env.R2_BUCKET_NAME, ...file.object_key.split('/')].map(encode).join('/');
  const timestamp = now.toISOString().replace(/[:-]|\.\d{3}/g, '');
  const date = timestamp.slice(0, 8);
  const scope = date + '/auto/s3/aws4_request';
  const headers = { ...extraHeaders, host };
  const names = Object.keys(headers).join(';');
  const query = new URLSearchParams({
    'X-Amz-Algorithm': 'AWS4-HMAC-SHA256',
    'X-Amz-Credential': env.R2_ACCESS_KEY_ID + '/' + scope,
    'X-Amz-Date': timestamp,
    'X-Amz-Expires': '300',
    'X-Amz-SignedHeaders': names,
    uploadId: file.upload_id,
    ...params,
  });
  query.sort();
  const canonical = [...query].map(([key, value]) => encode(key) + '=' + encode(value)).join('&');
  const canonicalHeaders = Object.entries(headers).map(([key, value]) => key + ':' + value + '\n').join('');
  const request = [method, path, canonical, canonicalHeaders, names, 'UNSIGNED-PAYLOAD'].join('\n');
  const signing = await hmac(await hmac(await hmac(await hmac('AWS4' + env.R2_SECRET_ACCESS_KEY, date),
    'auto'), 's3'), 'aws4_request');
  const signature = hex(await hmac(signing, 'AWS4-HMAC-SHA256\n' + timestamp + '\n' + scope + '\n' + await digest(request)));
  return 'https://' + host + path + '?' + canonical + '&X-Amz-Signature=' + signature;
}

export async function uploadUrl(env, file, part, size, md5) {
  const url = await signedUrl(env, file, 'PUT', { partNumber: String(part) },
    { 'content-length': String(size), 'content-md5': md5 });
  return { url, headers: { 'Content-MD5': md5 }, expiresIn: 300 };
}

export async function listParts(env, file, after) {
  const url = await signedUrl(env, file, 'GET', {
    'max-parts': '100', 'part-number-marker': String(after),
  }, {});
  const response = await fetch(url, { redirect: 'error' });
  if (!response.ok) throw new Error('R2 ListParts failed');
  const xml = await response.text();
  // R2 controls this XML. Extract only numbers and hexadecimal entity tags.
  const parts = [...xml.matchAll(/<Part>([\s\S]*?)<\/Part>/g)].map(([, part]) => {
    const number = part.match(/<PartNumber>(\d+)<\/PartNumber>/)?.[1];
    const size = part.match(/<Size>(\d+)<\/Size>/)?.[1];
    const etag = part.match(/<ETag>(?:"|&quot;)?([a-f\d]{32})(?:"|&quot;)?<\/ETag>/i)?.[1];
    if (!number || !size || !etag) throw new Error('Unexpected R2 ListParts response');
    return { partNumber: Number(number), bytes: Number(size), etag };
  });
  const nextAfter = xml.match(/<NextPartNumberMarker>(\d+)<\/NextPartNumberMarker>/)?.[1];
  return { parts, nextAfter: nextAfter ? Number(nextAfter) : null };
}
