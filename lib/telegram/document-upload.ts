import { Failure } from '../runtime/config';
import { MAX_TELEGRAM_DOCUMENT_BYTES } from './media';

export function documentUpload(source: Response, filename: string, fields: Record<string,string>) {
  const length=Number(source.headers.get('Content-Length'));
  if(!Number.isSafeInteger(length)||length<1||length>MAX_TELEGRAM_DOCUMENT_BYTES||!source.body) {
    void source.body?.cancel().catch(()=>{});
    throw new Failure(length>MAX_TELEGRAM_DOCUMENT_BYTES?'file_too_large':'file_size_unavailable');
  }
  const boundary=`dotagram-${crypto.randomUUID()}`;
  const encode=new TextEncoder();
  const head=encode.encode(Object.entries(fields).map(([field,value])=>
    `--${boundary}\r\nContent-Disposition: form-data; name="${field}"\r\n\r\n${value}\r\n`).join('')+
    `--${boundary}\r\nContent-Disposition: form-data; name="document"; filename="${filename}"\r\nContent-Type: application/octet-stream\r\n\r\n`);
  const tail=encode.encode(`\r\n--${boundary}--\r\n`);
  const fixed=new FixedLengthStream(head.length+length+tail.length);
  const writer=fixed.writable.getWriter();
  const reader=source.body.getReader();
  const pipe=(async()=>{
    try {
      await writer.write(head);
      let uploaded=0;
      for(;;) {
        const {done,value}=await reader.read();
        if(done) break;
        uploaded+=value.byteLength;
        if(uploaded>length) throw new Failure('file_size_changed');
        await writer.write(value);
      }
      if(uploaded!==length) throw new Failure('file_size_changed');
      await writer.write(tail);
      await writer.close();
    } catch(error) {
      void writer.abort(error).catch(()=>{});
      throw error;
    } finally { reader.releaseLock(); }
  })();
  // Keep the rejection handled while the transport consumes the native stream.
  void pipe.catch(()=>{});
  return {body:fixed.readable,headers:{'Content-Type':`multipart/form-data; boundary=${boundary}`},pipe,
    cancel:()=>{void reader.cancel().catch(()=>{});void writer.abort().catch(()=>{});}};
}
