import { readFile } from 'node:fs/promises';
import { resolve,basename } from 'node:path';
import type { FastifyInstance, FastifyReply } from 'fastify';

const media: Record<string,string> = {
  js:'application/javascript; charset=utf-8',css:'text/css; charset=utf-8',html:'text/html; charset=utf-8',
  png:'image/png',svg:'image/svg+xml',woff2:'font/woff2',ico:'image/x-icon',
};
const policy = "default-src 'self'; script-src 'self' https://telegram.org; style-src 'self' 'unsafe-inline'; " +
  "img-src 'self' data:; connect-src 'self'; object-src 'none'; base-uri 'none'; form-action 'self'; frame-ancestors 'self' https://web.telegram.org";

export function serveBuild(app:FastifyInstance,dist:string) {
  const serve = async (reply:FastifyReply, file:string, cache=false) => {
    const type = media[basename(file).split('.').pop() ?? ''];
    if (!type) return reply.code(404).send('Not found');
    let body: Buffer;
    try { body = await readFile(resolve(dist,file)); }
    catch { return reply.code(404).send('Not found'); }
    return reply.type(type).headers({
      'Cache-Control':cache ? 'public, max-age=31536000, immutable' : 'no-cache',
      'X-Content-Type-Options':'nosniff','Referrer-Policy':'no-referrer',
      'Content-Security-Policy':policy,
    }).send(body);
  };
  app.get('/',(_,reply) => serve(reply,'mini.html'));
  app.get('/mini.html',(_,reply) => serve(reply,'mini.html'));
  app.get('/glasses',(_,reply) => serve(reply,'index.html'));
  app.get('/demo-sources.html',(_,reply) => serve(reply,'demo-sources.html'));
  app.get('/privacy.html',(_,reply) => serve(reply,'privacy.html'));
  app.get<{Params:{file:string}}>('/assets/:file',(req,reply) => /^[A-Za-z0-9_-]+\.[A-Za-z0-9]{1,8}$/.test(req.params.file)
    ? serve(reply,'assets/' + req.params.file,true) : reply.code(404).send('Not found'));
}
