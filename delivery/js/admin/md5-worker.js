// Compute MD5 over exactly one Blob per request, off the main thread.
import { md5Base64 } from './md5.js';

self.onmessage = async ({ data }) => {
  const { requestId, blob } = data || {};
  try {
    if (!Number.isSafeInteger(requestId) || !(blob instanceof Blob)) throw new Error('Invalid MD5 request');
    const md5 = md5Base64(new Uint8Array(await blob.arrayBuffer()));
    self.postMessage({ type: 'done', requestId, md5 });
  } catch (error) {
    self.postMessage({ type: 'error', requestId, message: String(error?.message || error) });
  }
};
