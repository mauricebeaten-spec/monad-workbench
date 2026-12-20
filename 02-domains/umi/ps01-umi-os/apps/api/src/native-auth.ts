import {createHash,randomBytes} from 'node:crypto';import type pg from 'pg';import type {FastifyInstance} from 'fastify';
import type {Config} from '../../../packages/domain/config';import {transaction} from '../../../packages/domain/database';
import {AppError,hashToken} from '../../../packages/domain/security';import {pgReadOnly} from '../../../packages/domain/pg-admission';
import {registerDevice} from '../../../packages/domain/sync';
export function nativeEnabled(cfg:Config){if(cfg.purpose!=='automation')throw new AppError(403,'NATIVE_SYNTHETIC_DATABASE_REQUIRED');}
export async function validateNativeSession(pool:pg.Pool,actor:string,session:string) {
    return pgReadOnly(() => transaction(pool,actor,async client => {
        const result = await client.query(
            `SELECT s.device_id, d.id AS owned_device_id, d.revoked_at
             FROM app.native_sessions s
             LEFT JOIN app.devices d ON d.id=s.device_id AND d.user_id=app.actor()
             WHERE s.session_id=$1 AND s.user_id=$2`,[session,actor]);
        const row = result.rows[0];
        if (!row) throw new AppError(401,'NATIVE_SESSION_REQUIRED');
        if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(row.device_id))
            throw new AppError(400,'INVALID_DEVICE');
        if (!row.owned_device_id) throw new AppError(401,'DEVICE_UNAVAILABLE');
        if (row.revoked_at) throw new AppError(401,'DEVICE_REVOKED');
        return {device_id:row.device_id};
    }));
}
export function registerNativeAuth(app:FastifyInstance,pool:pg.Pool,auth:any,cfg:Config,session:(req:any)=>Promise<any>){
 app.post('/api/v1/native-auth/grant',async req=>{nativeEnabled(cfg);const s=await session(req),b=req.body as any;
  if(!s||!b||typeof b.challenge!=='string'||!/^[A-Za-z0-9_-]{43}$/.test(b.challenge)||typeof b.installation_id!=='string'||!/^[a-f0-9-]{36}$/.test(b.installation_id))throw new AppError(400,'INVALID_NATIVE_GRANT');
  const code=randomBytes(32).toString('base64url');await transaction(pool,s.user.id,c=>c.query('INSERT INTO app.native_auth_grants(code_hash,user_id,browser_session_id,installation_id,challenge) VALUES($1,$2,$3,$4,$5)',[hashToken(code,cfg.secret),s.user.id,s.session.id,b.installation_id,b.challenge]));
  return {code,expires_in:90};
 });
 app.post('/api/v1/native-auth/exchange',async req=>{nativeEnabled(cfg);const b=req.body as any;if(!b||typeof b.code!=='string'||b.code.length!==43||typeof b.verifier!=='string'||!/^[A-Za-z0-9_-]{43,128}$/.test(b.verifier))throw new AppError(400,'INVALID_NATIVE_EXCHANGE');
  const challenge=createHash('sha256').update(b.verifier).digest('base64url'),g=(await pool.query('SELECT * FROM app.consume_native_grant($1,$2)',[hashToken(b.code,cfg.secret),challenge])).rows[0];if(!g)throw new AppError(401,'NATIVE_GRANT_EXPIRED_OR_USED');
  const context=await auth.$context,s=await context.internalAdapter.createSession(g.user_id);if(!s)throw new AppError(401,'NATIVE_SESSION_FAILED');
  try{const device=await transaction(pool,g.user_id,async c=>{const d=await registerDevice(c,g.user_id,{installation_id:g.installation_id,platform:'ANDROID',device_label:'Android 合成验收设备'},hashToken(s.id,cfg.secret));await c.query('INSERT INTO app.native_sessions(session_id,user_id,device_id) VALUES($1,$2,$3)',[s.id,g.user_id,d.id]);return d;});
   return {token:s.token,expires_at:s.expiresAt,device_id:device.id};
  }catch(error){await context.internalAdapter.deleteSession(s.token);throw error;}
 });
}
