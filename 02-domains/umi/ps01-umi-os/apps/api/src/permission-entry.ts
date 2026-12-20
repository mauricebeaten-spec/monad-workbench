import {AppError} from '../../../packages/domain/security';
import {isPublicHealthRead} from './permission-surfaces';
/** Select the authentication boundary for a registered route. Object authorization still runs in its handler. */
export function permissionBoundary(method: string, path: string): 'public'|'authentication'|'maintenance'|'business' {
    if (isPublicHealthRead(method,path) || path === '/api/health' || path === '/api/runtime-status' || path === '/api/v1/csrf' ||
        path === '/api/v1/bootstrap' && (method==='GET' || method==='HEAD')) return 'public';
    if (path === '/api/v1/maintenance/backup-status') return 'maintenance';
    if (path.startsWith('/api/auth/') || path === '/api/v1/bootstrap' || path === '/api/v1/recovery' ||
        path === '/api/v1/native-auth/exchange') return 'authentication';
    return 'business';
}

export async function requireBusinessSession<T>(method:string, route:string, resolve:()=>Promise<T|null>):Promise<T|null> {
    if (permissionBoundary(method,route)!=='business') return null;
    const session=await resolve();
    if (!session) throw new AppError(401,'UNAUTHENTICATED');
    return session;
}
