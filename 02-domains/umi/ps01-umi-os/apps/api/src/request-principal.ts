import {AppError} from '../../../packages/domain/security';

// A tab can assert that it still belongs to the authenticated principal.
// This is an additional precondition only. The header never selects an actor.
const reviewPaths=new Set([
    '/api/auth/sign-out',
    '/api/v1/daily-today', '/api/v1/notes', '/api/v1/actions', '/api/v1/actions/:id', '/api/v1/actions/:id/transition',
    '/api/v1/workspaces/:space/records', '/api/v1/workspaces/:space/records/:id'
]);
export function checkExpectedActor(route:string|undefined, expected:unknown, authenticated:string, daily=false):void {
    if(route&&(reviewPaths.has(route)||daily&&route.startsWith('/api/v1/'))&&expected!==undefined&&expected!==authenticated)
        throw new AppError(403,'FORBIDDEN');
}

const mutationMethods = new Set(['POST','PATCH','PUT','DELETE']);
const sessionFields = ['user_id','created_by','owner','owner_id'] as const;

function plainForm(value:unknown):value is Record<string,unknown> {
    return !!value && typeof value==='object' && !Array.isArray(value) &&
        (Object.getPrototypeOf(value)===null || Object.getPrototypeOf(value)===Object.prototype);
}

/** The route may select a workspace. It may never select who is making the request. */
export function checkRequestPrincipal(method:string, route:string|undefined, params:unknown, query:unknown, body:unknown):void {
    if (!route?.startsWith('/api/v1/') || !mutationMethods.has(method)) return;
    const pathSpace=plainForm(params) && Object.hasOwn(params,'space') ? params.space : undefined;
    for(const form of [query,body]) {
        if (!plainForm(form)) continue;
        if (sessionFields.some(name=>Object.hasOwn(form,name)) ||
            (pathSpace!==undefined && Object.hasOwn(form,'workspace_id') && form.workspace_id!==pathSpace))
            throw new AppError(400,'INVALID_REQUEST');
    }
}
