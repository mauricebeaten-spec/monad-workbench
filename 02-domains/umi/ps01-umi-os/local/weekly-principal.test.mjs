// Synthetic principal checks, with Fastify injection only. No socket, session or database.
import test from 'node:test';
import assert from 'node:assert/strict';
import Fastify from 'fastify';
import {checkExpectedActor,checkRequestPrincipal} from '../apps/api/src/request-principal.ts';
import {webUpstreamHeaders} from './d362/static.mjs';

const routes=[
    ['GET','/api/v1/daily-today'],['GET','/api/v1/notes'],['GET','/api/v1/actions'],
    ['GET','/api/v1/actions/:id'],['PATCH','/api/v1/actions/:id'],['POST','/api/v1/actions/:id/transition'],
    ['POST','/api/v1/workspaces/:space/records'],['PATCH','/api/v1/workspaces/:space/records/:id']
];
const header='x-mwb-expected-actor';
for(const [method,url] of routes)test(method+' '+url+' uses only the session principal',async t=>{
    const api=Fastify({logger:false});
    t.after(()=>api.close());
    let proceeded=0;
    api.setErrorHandler((e,_req,res)=>res.code(e.status||500).send({error:e.code}));
    api.route({method,url,handler:req=>{
        checkExpectedActor(req.routeOptions.url,req.headers[header],'account-a');
        proceeded++;
        return {ok:true};
    }});
    const request=value=>api.inject({method,url:url.replace(':space','one').replace(':id','two'),
        headers:webUpstreamHeaders(value===undefined?{}:{[header]:value})});
    for(const value of ['account-b','', ['account-a','account-b']]){
        const res=await request(value);
        assert.equal(res.statusCode,403);assert.deepEqual(res.json(),{error:'FORBIDDEN'});
    }
    assert.equal(proceeded,0);
    assert.equal((await request('account-a')).statusCode,200);
    assert.equal((await request()).statusCode,200); // Existing clients select no actor.
    assert.equal(proceeded,2);
});
test('other surfaces still run their own consent rules',()=>{
    checkExpectedActor('/api/v1/documents/:id','account-a','account-b');
    checkExpectedActor(undefined,'account-a','account-b');
    assert.throws(()=>checkRequestPrincipal('PATCH','/api/v1/actions/:id',{},null,{created_by:'account-b'}),/INVALID_REQUEST/);
});
