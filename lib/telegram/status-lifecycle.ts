import type { Env } from '../runtime/config';
import { getReplyStatus, statusTimings } from './reply-status';
import type { Source } from './response-reference';
import { TelegramService } from './service';

function waitUntil(wake:number,signal:AbortSignal) {
  return new Promise<void>(resolve=>{
    const finish=()=>{clearTimeout(timer);signal.removeEventListener('abort',finish);resolve();};
    const timer=setTimeout(finish,Math.max(1,wake-Date.now()));
    signal.addEventListener('abort',finish,{once:true});
    if(signal.aborted) finish();
  });
}
export async function maintainReplyStatus(env:Env,source:Source,acceptedAt:number,deadline:number,signal:AbortSignal) {
  const {delay,timeout}=statusTimings(env);
  const preparesAt=acceptedAt+delay, expiresAt=acceptedAt+timeout;
  let nextTyping=Date.now();
  while(!signal.aborted&&Date.now()<deadline) {
    const row=await getReplyStatus(env,source);
    const now=Date.now();
    if(row?.state==='uncertain'&&row.lock_until>now) {
      await waitUntil(Math.min(deadline,now+1000),signal);
      continue;
    }
    if(!row||row.state!=='pending'||row.banner_stage==='failed') return;
    const telegram=new TelegramService(env,Math.min(now+5000,deadline));
    if(now>=expiresAt) {
      await telegram.publishStatus(source,'unconfirmed').catch(()=>{});
      return;
    }
    if(now>=preparesAt&&!row.attempted) {
      await telegram.publishStatus(source,'preparing').catch(()=>{});
    }
    if(signal.aborted) return;
    const ready=await getReplyStatus(env,source);
    if(!ready||ready.state==='complete'||ready.state==='no_reply') return;
    if(ready.state==='pending'&&now>=nextTyping) {
      await telegram.typing(source).catch(()=>{});
      nextTyping=Date.now()+4000;
    }
    const wake=Math.min(expiresAt,nextTyping,now<preparesAt?preparesAt:Infinity);
    await waitUntil(ready.state==='uncertain'?Math.min(deadline,Date.now()+1000):wake,signal);
  }
}
