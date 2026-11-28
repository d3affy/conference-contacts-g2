import type { Pairing } from './beforehi-client';

const ticket=/^[0-9a-f]{32}_[A-Za-z0-9_-]{22}$/;

export function launchTicket(initData:string) {
  const param=new URLSearchParams(initData).get('start_param')??'';
  const token=param.slice(5);
  return param.startsWith('pair_')&&ticket.test(token)?token:'';
}

export function pairingLink(pair:Pairing,bot:string) {
  if(!pair.link_token||!ticket.test(pair.link_token))return '';
  const param='pair_'+pair.link_token;
  if(pair.telegram_url) {
    try {
      const url=new URL(pair.telegram_url);
      if(url.origin==='https://t.me'&&/^\/[a-z0-9_]{5,32}$/i.test(url.pathname)&&!url.username&&!url.password
        &&url.searchParams.get('startapp')===param)return url.origin+url.pathname+'?startapp='+param;
    } catch { /* Fall back to the configured bot. */ }
  }
  const username=bot.replace(/^@/,'');
  return /^[a-z0-9_]{5,32}$/i.test(username)?'https://t.me/'+username+'?startapp='+param:'';
}

export function activeInvitation(pair?:Pairing) {
  return !!(pair?.code||pair?.link_token)&&!pair.snapshot&&Date.parse(pair.expires_at??'')>Date.now();
}
