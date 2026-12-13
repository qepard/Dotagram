import { GrammyError } from 'grammy';
import type { InlineKeyboardMarkup, ReactionTypeEmoji } from 'grammy/types';
import { z } from 'zod';
import { Failure, type Env } from '../runtime/config';
import { binding, botInfoSchema, decimalId, encryptionKey, numericId } from './config';
import { createBot, telegramClientOptions, type TelegramFetch } from './client';
import { eventNames, messageId } from './normalize';
import { issueReference, readReference } from './message-reference';
import { readImageReference } from './image-reference';
import { replyFields, replyParameters, validQuote } from './quote';
import { captionSchema, chatGptFileUrl, detectedImageMime, downloadBytes, downloadResponse, fileSchema,
  mimeType, MAX_PHOTO_BYTES, MAX_IMAGE_BYTES, MAX_TELEGRAM_DOWNLOAD_BYTES, MAX_TELEGRAM_DOCUMENT_BYTES,
  readFileChunk, readFileSchema, readImageSchema } from './media';
import { documentUpload } from './document-upload';
import { markResponse } from './response-status';

// Telegram counts Unicode characters, not UTF-16 code units. Reject unpaired
// surrogates, whose replacement during transport would change supplied text.
export const textSchema=z.string().min(1).max(8192).refine(s=>Array.from(s).length<=4096 && s.isWellFormed(), 'Use 1–4096 Unicode characters').meta({maxLength:4096});
export const sendSchema=z.object({text:textSchema,reply_to_message_id:messageId.optional(),...replyFields}).strict().refine(validQuote);
export const sendMediaSchema=z.object({
  file:fileSchema,caption:captionSchema.optional(),reply_to_message_id:messageId.optional(),...replyFields,
}).strict().refine(validQuote);
export const targetSchema=z.object({message_reference:z.string().min(1).max(2048)}).strict();
export const editSchema=targetSchema.extend({text:textSchema}).strict();
export const reactionEmoji=z.enum(['👍','👎','❤','🔥','🥰','👏','😁','🤔','🤯','😱','🤬','😢','🎉','🤩','🤮','💩','🙏','👌','🕊','🤡','🥱','🥴','😍','🐳','❤‍🔥','🌚','🌭','💯','🤣','⚡','🍌','🏆','💔','🤨','😐','🍓','🍾','💋','🖕','😈','😴','😭','🤓','👻','👨‍💻','👀','🎃','🙈','😇','😨','🤝','✍','🤗','🫡','🎅','🎄','☃','💅','🤪','🗿','🆒','💘','🙉','🦄','😘','💊','🙊','😎','👾','🤷‍♂','🤷','🤷‍♀','😡']);
export const reactionSchema=z.object({message_id:messageId,emoji:reactionEmoji.nullable()}).strict();
export const sentSchema=z.object({message_id:messageId,chat_id:decimalId,sent_at:z.iso.datetime(),reply_to_message_id:messageId.nullable(),message_reference:z.string()}).strict();
export const targetResultSchema=z.object({message_id:messageId,chat_id:decimalId,confirmed:z.literal(true)}).strict();
export const reactionResultSchema=targetResultSchema.extend({emoji:reactionEmoji.nullable()}).strict();
export const connectionSchema=z.object({bot_id:decimalId,bot_username:z.string(),owner_user_id:decimalId,tools:z.array(z.string()),event_types:z.array(z.string()),replay:z.literal(false),history:z.literal(false),delivery:z.string()}).strict();
export const toolNames=['telegram_get_connection_info','telegram_send_message','telegram_edit_message','telegram_delete_message',
  'telegram_set_reaction','telegram_read_image','telegram_read_file','telegram_send_photo','telegram_send_file'] as const;
const confirmedMessage=z.object({message_id:messageId,date:z.number().int().positive().max(253402300799),
  from:z.object({id:numericId,is_bot:z.literal(true)}),chat:z.object({id:numericId,type:z.literal('private')}),
  text:z.string().optional(),photo:z.array(z.object({file_id:z.string()})).min(1).optional(),
  document:z.object({file_id:z.string()}).optional(),caption:z.string().optional(),
  reply_to_message:z.object({message_id:messageId}).optional(),quote:z.object({text:z.string()}).optional()});
const mediaResult=z.discriminatedUnion('ok',[
  z.object({ok:z.literal(true),result:z.unknown()}),
  z.object({ok:z.literal(false),error_code:z.number().int(),
    parameters:z.object({retry_after:z.number().optional()}).optional()}),
]);

function telegramFailure(code:number,write:boolean,retryAfter?:number) {
  return new Failure(code===429?'rate_limited':code===401?'installation_revoked':code===403?'telegram_forbidden':
    code>=500?(write?'ambiguous_write':'telegram_unavailable'):'telegram_rejected',retryAfter);
}

export class TelegramService {
  private bot;
  constructor(private env:Env,private deadline=Infinity,
    private transport:TelegramFetch=(url,init)=>globalThis.fetch(url,init)) {
    this.bot=createBot(env,deadline,transport);
  }
  private async call<T>(operation:()=>Promise<T>,write=false):Promise<T> {
    try { return await operation(); }
    catch(e) {
      if(e instanceof GrammyError) {
        throw telegramFailure(e.error_code,write,e.parameters.retry_after);
      }
      throw new Failure(write?'ambiguous_write':'telegram_unavailable');
    }
  }
  async identity() {
    const raw=await this.call(()=>this.bot.api.getMe());
    const checked=botInfoSchema.safeParse(raw), {botId,ownerId}=binding(this.env);
    if(!checked.success || String(checked.data.id)!==botId) throw new Failure('installation_mismatch');
    return {bot_id:botId,bot_username:checked.data.username,owner_user_id:ownerId};
  }
  async connection() { return {...await this.identity(),tools:[...toolNames],event_types:[...eventNames],replay:false as const,history:false as const,
    delivery:'Bounded request waitUntil; no replay. Callback receipt is not Dot completion.'}; }
  private confirmed(raw:unknown,target?:number) {
    const parsed=confirmedMessage.safeParse(raw), {botId,ownerId}=binding(this.env);
    if(!parsed.success || String(parsed.data.from.id)!==botId || String(parsed.data.chat.id)!==ownerId ||
      (target!==undefined && parsed.data.message_id!==target)) throw new Failure('ambiguous_write');
    return parsed.data;
  }
  private sentResult(message:z.infer<typeof confirmedMessage>,principal:string,replyTo?:number,quote?:string) {
    const {ownerId}=binding(this.env);
    if((replyTo!==undefined && message.reply_to_message?.message_id!==replyTo) ||
      (quote!==undefined && message.quote?.text!==quote)) throw new Failure('ambiguous_write');
    const sentAt=new Date(message.date*1000).toISOString();
    return {message_id:message.message_id,chat_id:ownerId,sent_at:sentAt,reply_to_message_id:message.reply_to_message?.message_id??null,
      message_reference:issueReference(this.env,principal,message.message_id,sentAt)};
  }
  async send(value:unknown,principal:string,markup?:InlineKeyboardMarkup) {
    const input=sendSchema.parse(value);
    if(principal!==this.env.OWNER_USER_ID) throw new Failure('unauthorized');
    encryptionKey(this.env); // Detect invalid signing configuration before sending.
    await this.identity();
    const {ownerId}=binding(this.env);
    const raw=await this.call(()=>this.bot.api.sendMessage(Number(ownerId),input.text,
      {reply_parameters:replyParameters(input),reply_markup:markup}),true);
    const message=this.confirmed(raw);
    if(message.text!==input.text) throw new Failure('ambiguous_write');
    const result=this.sentResult(message,principal,input.reply_to_message_id,input.quote?.text);
    await markResponse(this.env,input.reply_to_message_id);
    return result;
  }
  private async telegramFile(reference:string,principal:string,max:number) {
    const fileId=readImageReference(this.env,principal,reference,Date.now());
    await this.identity();
    const file=await this.call(()=>this.bot.api.getFile(fileId));
    if(file.file_size!==undefined && file.file_size>max) throw new Failure('file_too_large');
    const path=file.file_path;
    if(file.file_id!==fileId || !path ||
      !path.split('/').every(part=>/^[A-Za-z0-9._-]+$/.test(part) && part!=='.' && part!=='..')) {
      throw new Failure('invalid_telegram_file');
    }
    return `https://api.telegram.org/file/bot${this.env.TELEGRAM_BOT_TOKEN}/${path}`;
  }
  async readImage(value:unknown,principal:string) {
    const {image_reference}=readImageSchema.parse(value);
    const url=await this.telegramFile(image_reference,principal,MAX_IMAGE_BYTES);
    const bytes=await downloadBytes(url,MAX_IMAGE_BYTES,this.transport,this.deadline);
    return {type:'image' as const,data:bytes.toString('base64'),mimeType:detectedImageMime(bytes)};
  }
  async readFile(value:unknown,principal:string) {
    const {file_reference,offset=0}=readFileSchema.parse(value);
    const url=await this.telegramFile(file_reference,principal,MAX_TELEGRAM_DOWNLOAD_BYTES);
    const source=await downloadResponse(url,MAX_TELEGRAM_DOWNLOAD_BYTES,this.transport,this.deadline,20000);
    const {bytes,next}=await readFileChunk(source,offset);
    const declared=mimeType.safeParse(source.headers.get('Content-Type')?.split(';')[0]);
    const contentType=declared.success?declared.data:'application/octet-stream';
    const uri=`telegram-file://attachment/${offset}`;
    const textual=contentType.startsWith('text/')||pathIsText(url);
    return {metadata:{offset,bytes:bytes.length,next_offset:next},resource:textual&&offset===0&&next===null?
      {uri,mimeType:'text/plain',text:new TextDecoder().decode(bytes)}:
      {uri,mimeType:contentType,blob:bytes.toString('base64')}};
  }
  async sendMedia(value:unknown,principal:string,kind:'photo'|'document') {
    const input=sendMediaSchema.parse(value);
    if(principal!==this.env.OWNER_USER_ID) throw new Failure('unauthorized');
    encryptionKey(this.env);
    const url=chatGptFileUrl(input.file.download_url);
    await this.identity();
    const name=input.file.file_name?.replace(/[\\/"\x00-\x1f\x7f]/g,'_').trim();
    const filename=name && name!=='.' && name!=='..'?name:undefined;
    const {ownerId}=binding(this.env);
    const fields:Record<string,string>={chat_id:ownerId};
    if(input.caption!==undefined) fields.caption=input.caption;
    const reply=replyParameters(input);
    if(reply) fields.reply_parameters=JSON.stringify(reply);
    let upload:ReturnType<typeof documentUpload>|undefined;
    let request:RequestInit;
    if(kind==='photo') {
      const bytes=await downloadBytes(url,MAX_PHOTO_BYTES,this.transport,this.deadline);
      const mime=detectedImageMime(bytes);
      const form=new FormData();
      for(const [field,value] of Object.entries(fields)) form.set(field,value);
      form.set(kind,new Blob([new Uint8Array(bytes)],{type:mime}),filename??`image.${mime==='image/jpeg'?'jpg':mime.slice(6)}`);
      request={method:'POST',body:form};
    } else {
      const source=await downloadResponse(url,MAX_TELEGRAM_DOCUMENT_BYTES,this.transport,this.deadline,50000);
      upload=documentUpload(source,filename??'attachment',fields);
      request={method:'POST',body:upload.body,headers:upload.headers};
    }
    const method=kind==='photo'?'sendPhoto':'sendDocument';
    const fetchTelegram=telegramClientOptions(this.deadline,this.transport,kind==='document'?50000:undefined).fetch;
    const result=await this.call(async()=>{
      try {
        const response=await fetchTelegram(`https://api.telegram.org/bot${this.env.TELEGRAM_BOT_TOKEN}/${method}`,request);
        const result=mediaResult.parse(await response.json());
        if(result.ok) await upload?.pipe;
        return result;
      } finally {upload?.cancel();}
    },true);
    if(!result.ok) throw telegramFailure(result.error_code,true,result.parameters?.retry_after);
    const message=this.confirmed(result.result);
    if(!message[kind] || (message.caption??'')!==(input.caption??'')) throw new Failure('ambiguous_write');
    const sent=this.sentResult(message,principal,input.reply_to_message_id,input.quote?.text);
    await markResponse(this.env,input.reply_to_message_id);
    return sent;
  }
  async edit(value:unknown,principal:string) {
    const input=editSchema.parse(value), ref=readReference(this.env,principal,input.message_reference);
    await this.identity();
    const raw=await this.call(()=>this.bot.api.editMessageText(Number(ref.chat_id),ref.message_id,input.text),true);
    if(this.confirmed(raw,ref.message_id).text!==input.text) throw new Failure('ambiguous_write');
    return {message_id:ref.message_id,chat_id:ref.chat_id,confirmed:true as const};
  }
  async delete(value:unknown,principal:string) {
    const input=targetSchema.parse(value), ref=readReference(this.env,principal,input.message_reference);
    await this.identity();
    const result=await this.call(()=>this.bot.api.deleteMessage(Number(ref.chat_id),ref.message_id),true);
    if(result!==true) throw new Failure('ambiguous_write');
    return {message_id:ref.message_id,chat_id:ref.chat_id,confirmed:true as const};
  }
  async reaction(value:unknown) {
    const input=reactionSchema.parse(value), {ownerId}=binding(this.env);
    await this.identity();
    const result=await this.call(()=>this.bot.api.setMessageReaction(Number(ownerId),input.message_id,
      input.emoji===null?[]:[{type:'emoji',emoji:input.emoji as ReactionTypeEmoji['emoji']}]),true);
    if(result!==true) throw new Failure('ambiguous_write');
    return {message_id:input.message_id,chat_id:ownerId,confirmed:true as const,emoji:input.emoji};
  }
  async typing() {
    await this.identity();
    const {ownerId}=binding(this.env);
    await this.call(()=>this.bot.api.sendChatAction(Number(ownerId),'typing'),true);
  }
  async acknowledgeRetry(callbackId:string) {
    await this.call(()=>this.bot.api.answerCallbackQuery(callbackId),true);
  }
}
const pathIsText=(url:string)=>/\.(?:txt|csv|tsv|md|log|json|xml)$/i.test(url);
