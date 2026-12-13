import type { Env } from '../runtime/config';
import type { TelegramEvent } from './normalize';
import { TelegramService } from './service';
import { retryButton } from './retry';
export async function typing(env:Env,deadline:number) { await new TelegramService(env,deadline).typing(); }
export async function failureReply(env:Env,event:TelegramEvent,text:string,deadline:number,retry:boolean) {
  const id=event.data.message_id;
  const markup=retry?{inline_keyboard:[[{text:'Повторить',callback_data:retryButton(env,id)}]]}:undefined;
  await new TelegramService(env,deadline).send({text,reply_to_message_id:id},env.OWNER_USER_ID,markup);
}
