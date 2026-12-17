import {AwsClient} from 'aws4fetch';
import {ZipWriter} from '@zip.js/zip.js/index-native.js';

// Only this module knows the S3 credentials. Signed length and MD5 bind each
// upload to its reservation; allHeaders is essential (length is otherwise omitted).
export async function signPart(env,file,number,md5,length) {
  if (!/^[a-f0-9]{32}$/.test(env.R2_ACCOUNT_ID||'') || !env.R2_ACCESS_KEY_ID || !env.R2_SECRET_ACCESS_KEY || !/^[a-z0-9-]+$/.test(env.R2_BUCKET||'')) throw new Error('r2_signer_unconfigured');
  const url=new URL(`https://${env.R2_ACCOUNT_ID}.r2.cloudflarestorage.com/${env.R2_BUCKET}/${file.object_key.split('/').map(encodeURIComponent).join('/')}`);
  url.searchParams.set('uploadId',file.upload_id);url.searchParams.set('partNumber',String(number));url.searchParams.set('X-Amz-Expires','300');
  const client=new AwsClient({accessKeyId:env.R2_ACCESS_KEY_ID,secretAccessKey:env.R2_SECRET_ACCESS_KEY,service:'s3',region:'auto'});
  const signed=await client.sign(url,{method:'PUT',headers:{'Content-Length':String(length),'Content-MD5':md5},aws:{signQuery:true,allHeaders:true}});
  return {url:signed.url,headers:{'Content-MD5':md5},expires_in:300};
}

// Backpressure bounds memory to stream chunks; STORE preserves original bytes.
// No temporary objects, compression, Web Workers or entire-file buffers.
export function zipStream(files,getObject,checkAccess,onFailure) {
  let controller;
  const output=new TransformStream({start(c){controller=c;}});
  const writer=new ZipWriter(output.writable,{zip64:true,level:0,useWebWorkers:false,useCompressionStream:false,bufferedWrite:false});
  const task=(async()=>{
    try {
      for(const file of files){
        await checkAccess();
        const object=await getObject(file);
        if(!object?.body || Number(object.size)!==Number(file.bytes))throw new Error('zip_object_unavailable');
        // UUID prefix prevents duplicate names and traversal. User names never form paths.
        const safe=file.filename.replace(/[\x00-\x1f\x7f/\\:]/g,'_');
        await writer.add(`${file.id}_${safe}`,object.body,{zip64:true,level:0});
      }
      await writer.close();
    }catch(error){
      // Abort rather than deliver a valid-looking incomplete archive.
      controller.error(error);
      onFailure();
    }
  })();
  return {body:output.readable,task};
}
