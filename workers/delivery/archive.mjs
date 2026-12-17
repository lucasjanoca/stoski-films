import { ZipWriter } from '@zip.js/zip.js/index-native.js';

// Adapted from PR #7 (a697138). STORE with ZIP64 and backpressure.
// The caller enforces the measured release limit before starting the stream.
export function zipStream(files, getObject, checkAccess, onFailure) {
  let controller;
  const output = new TransformStream({ start(c) { controller = c; } });
  const writer = new ZipWriter(output.writable, {
    zip64: true, level: 0, useWebWorkers: false, useCompressionStream: false, bufferedWrite: false,
  });
  const task = (async () => {
    try {
      for (const file of files) {
        await checkAccess();
        const object = await getObject(file);
        if (!object?.body || Number(object.size) !== Number(file.bytes)) {
          await object?.body?.cancel();
          throw Error('zip_object_unavailable');
        }
        let remaining = Number(file.bytes);
        const checked = object.body.pipeThrough(new TransformStream({
          transform(chunk, stream) {
            remaining -= chunk.byteLength;
            if (remaining < 0) throw Error('zip_size_mismatch');
            stream.enqueue(chunk);
          },
          flush() { if (remaining !== 0) throw Error('zip_truncated'); },
        }));
        const safe = file.name.replace(/[\x00-\x1f\x7f/\\:*?"<>|]/g, '_').slice(0,180).toWellFormed();
        await writer.add(file.id + '_' + safe, checked, { zip64: true, level: 0 });
      }
      await checkAccess();
      await writer.close();
    } catch (error) {
      controller.error(error);
      onFailure();
    }
  })();
  return { body: output.readable, task };
}
