// Install this adapter inside the source desk. Its existing authentication and
// object permissions decide the destination. The mapping stays at the source.
import {publishers} from './delivery.mjs';
export function registerApprovalBacklinks(app,{source,session,findAuthorizedPath}){
  if(!Object.hasOwn(publishers,source)||!publishers[source].labels.length)throw Error('SOURCE_SCOPE');
  const route='/internal/'+publishers[source].domain+'/tasks/:alias';
  app.get(route,async(req,reply)=>{
    reply.header('Cache-Control','no-store').header('Referrer-Policy','no-referrer');
    const user=await session(req);if(!user)return reply.code(401).send({error:'SIGN_IN_REQUIRED'});
    const {alias}=req.params;
    if(!/^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/.test(alias))return reply.code(404).send();
    const dest=await findAuthorizedPath(user,alias);
    if(typeof dest!=='string'||!/^\/[a-zA-Z0-9_-]+(?:\/[a-zA-Z0-9_-]+)*\/?$/.test(dest)||dest.startsWith('/internal/'))return reply.code(404).send();
    return reply.redirect(dest,303);
  });
}
