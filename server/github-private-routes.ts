import { createHash, createHmac, timingSafeEqual } from 'node:crypto';
import type { FastifyInstance,FastifyRequest } from 'fastify';
import type { Pool } from 'pg';
import { lockPrincipal,telegramOnly,type Principal } from './accounts.ts';
import { newToken } from './auth-telegram.ts';
import { allowUsage,digest,transaction } from './db.ts';
import type { BeforehiConfig } from './config.ts';
import { field,fields,problem } from './input.ts';
import { choosePrivateRepos,exchangeGithubToken,githubPrivateEnabled,listPrivateRepos,storeGithubAuthorization } from './github-private.ts';

export function registerGithubPrivatePublic(app:FastifyInstance,db:Pool,c:BeforehiConfig){
  app.get<{Querystring:{state?:string;code?:string;error?:string}}>('/profile/github-private/callback',async(req,reply)=>{
    if(!githubPrivateEnabled(c))throw problem(503,'Private GitHub projects are unavailable.');
    const {state,code,error}=req.query;
    if(typeof state!=='string'||!/^[-\w]{43}$/u.test(state))throw problem(400,'Invalid authorization.');
    const {rows:[record]}=await db.query(`DELETE FROM oauth_states o USING telegram_sessions s WHERE o.hash=$1
      AND o.provider='github_private' AND o.expires_at>now() AND s.token_hash=o.session_hash AND s.account_id=o.owner
      AND s.expires_at>now() RETURNING o.owner,o.session_hash,o.verifier,o.github_login`,[digest(state)]);
    if(!record)throw problem(400,'This authorization has expired.');
    if(!error){
      const tokens=await exchangeGithubToken(c,{code:field(code,2048,'GitHub authorization'),code_verifier:record.verifier,redirect_uri:c.githubAppRedirectUri!});
      await storeGithubAuthorization(db,record.owner,c,tokens,record.session_hash,record.github_login||undefined);
    }
    return reply.header('Cache-Control','no-store').header('Referrer-Policy','no-referrer').type('text/html; charset=utf-8')
      .send('<meta name="viewport" content="width=device-width"><title>BeforeHi · GitHub</title><p>'+
        (error?'Connection cancelled.':'GitHub connected. Return to BeforeHi and choose your repositories.')+'</p>');
  });
  // The signature covers the original bytes. Keep the Buffer parser scoped to this endpoint.
  app.register(async hooks=>{
    hooks.removeContentTypeParser('application/json');
    hooks.addContentTypeParser('application/json',{parseAs:'buffer'},(_req,body,done)=>done(null,body));
    hooks.post('/profile/github-private/webhook',{bodyLimit:1_000_000},async(req,reply)=>{
      const raw=req.body,signature=req.headers['x-hub-signature-256'];
      if(!c.githubAppWebhookSecret||!Buffer.isBuffer(raw)||typeof signature!=='string'||!/^sha256=[a-f0-9]{64}$/u.test(signature))throw problem(403,'Invalid signature.');
      const expected=createHmac('sha256',c.githubAppWebhookSecret).update(raw).digest();
      if(!timingSafeEqual(expected,Buffer.from(signature.slice(7),'hex')))throw problem(403,'Invalid signature.');
      const data=JSON.parse(raw.toString('utf8')),event=req.headers['x-github-event'];
      if(event==='github_app_authorization'&&data.action==='revoked'&&Number.isSafeInteger(data.sender?.id)){
        await transaction(db,async tx=>{
          const {rows}=await tx.query('DELETE FROM github_private_oauth WHERE github_id=$1 RETURNING owner',[data.sender.id]);
          for(const row of rows)await tx.query("DELETE FROM profile_sources WHERE provider='github_private' AND owner=$1",[row.owner]);
        });
      }
      if(Number.isSafeInteger(data.installation?.id)){
        const all=event==='installation'&&['deleted','suspend'].includes(data.action);
        const ids=event==='installation_repositories'&&Array.isArray(data.repositories_removed)
          ?data.repositories_removed.map((r:{id:number})=>r.id).filter(Number.isSafeInteger):[];
        if(all||ids.length)await db.query(`DELETE FROM profile_sources s USING github_private_repos r WHERE s.id=r.source_id
          AND r.installation_id=$1 AND ($2 OR r.repo_id=ANY($3::bigint[]))`,[data.installation.id,all,ids]);
      }
      return reply.code(204).send();
    });
  });
}

export function registerGithubPrivateApi(api:FastifyInstance,db:Pool,c:BeforehiConfig,principal:(req:FastifyRequest)=>Principal){
  const owner=(req:FastifyRequest)=>{
    const p=principal(req);telegramOnly(p);
    if(!githubPrivateEnabled(c))throw problem(503,'Private GitHub projects are unavailable.');
    return p;
  };
  api.post('/profile/github-private/connect',async req=>{
    const p=owner(req);
    if(!await allowUsage(db,'github-private:connect:'+p.account,12))throw problem(429,'Try again later.');
    const body=fields(req.body??{});
    const login=typeof body.login==='string'&&/^[a-z0-9][a-z0-9-]{0,38}$/i.test(body.login)?body.login:undefined;
    if(body.login!==undefined&&!login)throw problem(400,'Invalid GitHub login.');
    const state=newToken(),verifier=newToken();
    await transaction(db,async tx=>{
      await lockPrincipal(tx,p);
      await tx.query("DELETE FROM oauth_states WHERE expires_at<=now() OR (session_hash=$1 AND provider='github_private')",[p.sessionHash]);
      await tx.query(`INSERT INTO oauth_states(hash,owner,session_hash,verifier,expires_at,provider,github_login)
        VALUES($1,$2,$3,$4,now()+interval '10 minutes','github_private',$5)`,[digest(state),p.account,p.sessionHash,verifier,login?.toLowerCase()??null]);
    });
    const query=new URLSearchParams({client_id:c.githubAppClientId!,redirect_uri:c.githubAppRedirectUri!,state,
      code_challenge:createHash('sha256').update(verifier).digest('base64url'),code_challenge_method:'S256'});
    if(login)query.set('login',login);
    return {authorization_url:'https://github.com/login/oauth/authorize?'+query};
  });
  api.get('/profile/github-private/repos',req=>listPrivateRepos(db,owner(req).account,c));
  api.post('/profile/github-private/repos',{bodyLimit:1024},async req=>{
    const p=owner(req),body=fields(req.body);
    if(Array.isArray(body.ids)&&body.ids.length&&body.allow_readme!==true)throw problem(400,'Confirm AI access to the selected projects.');
    await choosePrivateRepos(db,p,c,body.ids);
    return listPrivateRepos(db,p.account,c);
  });
  api.delete('/profile/github-private/connect',async(req,reply)=>{
    const p=principal(req);telegramOnly(p);
    await transaction(db,async tx=>{
      await lockPrincipal(tx,p);
      await tx.query("DELETE FROM oauth_states WHERE owner=$1 AND provider='github_private'",[p.account]);
      await tx.query('DELETE FROM github_private_oauth WHERE owner=$1',[p.account]);
      await tx.query("DELETE FROM profile_sources WHERE owner=$1 AND provider='github_private'",[p.account]);
    });
    return reply.code(204).send();
  });
}
