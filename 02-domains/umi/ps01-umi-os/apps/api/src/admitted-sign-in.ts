import type {FastifyRequest} from 'fastify';
import type pg from 'pg';
import {AppError} from '../../../packages/domain/security';
import type {SignInCapture} from './sign-in-diagnostic';

type Admission=<T>(body:()=>Promise<T>)=>Promise<T>;
type AuthHandler={handler:(request:Request)=>Promise<Response>};
/** Reuse the existing native cross-process admission for the entire credential
 * read/verification/session-create sequence. Never publish cookies before its
 * close/UNKNOWN checks finish. There is no second lock or transaction manager. */
export async function admittedSignIn(pool:pg.Pool,auth:AuthHandler,origin:string,req:FastifyRequest,admit:Admission,capture?:SignInCapture){
 capture?.mark('admission_begin');
 return admit(async()=>{
  capture?.mark('account_lookup');
  const input=req.body as {email?:unknown}|undefined;
  const email=typeof input?.email==='string'?input.email:'';
  if((await pool.query('SELECT quarantined_at FROM authn."user" WHERE lower(email)=lower($1)',[email])).rows[0]?.quarantined_at)
   throw new AppError(401,'UNAUTHENTICATED');
  const headers=new Headers(Object.entries(req.headers).filter(([,v])=>v!==undefined).map(([k,v]):[string,string]=>[k,String(v)]));
  capture?.mark('better_auth');
  const response=await auth.handler(new Request(origin+req.url,{method:'POST',headers,body:JSON.stringify(req.body)}));
  capture?.mark('auth_body');
  const raw=await response.text();
  capture?.response('auth_body',response.status,response.ok?undefined:raw);
  capture?.mark('result_validate');
  const data=response.ok?JSON.parse(raw):null;
  const user=data?.user;
  if(response.ok&&(!user||typeof user.id!=='string'))throw Error('LOGIN_RESULT_INVALID');
  capture?.mark('audit_write');
  await pool.query('INSERT INTO authn.audit_events(actor,action) VALUES($1,$2)',[user?.id??null,response.ok?'LOGIN_SUCCEEDED':'LOGIN_REJECTED']);
  capture?.mark('cookie_extract');
  const result={status:response.status,cookies:response.headers.getSetCookie(),body:response.ok?{user:{id:user.id,name:user.name,email:user.email}}:raw};
  capture?.mark('admission_close');
  return result;
 });
}
