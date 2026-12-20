import {createHash} from 'node:crypto';
import {flatJSON} from '../../../../../01-kernel/privacy-gate/gate.mjs';
import {privateText} from '../c03/privacy.mjs';

const inputError=()=>{throw Object.assign(Error('INPUT'),{statusCode:400});};
function input(req,keys,optional=[]){
  const data=flatJSON(new TextDecoder('utf-8',{fatal:true}).decode(req.body));
  if(Object.keys(data).filter(key=>!optional.includes(key)).sort().join('|')!==keys)inputError();
  return data;
}

export function confirmedNote(title,body,confirmed){
  if(confirmed!==true||typeof title!=='string'||!title.trim()||title.length>100||/\p{C}/u.test(title)||
    typeof body!=='string'||!body.trim()||body.length>6000||/\p{C}/u.test(body.replace(/[\r\n\t]/g,'')))inputError();
  title=title.trim();body=body.trim().replace(/\r\n?/g,'\n');
  privateText(title+'\n'+body,{max:6200});
  // These are untrusted transcriptions and drafts. An indented literal block
  // prevents a confirmed note from activating remote embeds, HTML or plugins.
  const heading=title.replace(/[&]/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;')
    .replace(/([\\\[\]()*_~!#|])/g,'\\$1');
  const content='# '+heading+'\n\n'+body.split('\n').map(line=>'    '+line).join('\n')+'\n';
  const digest=createHash('sha256').update(content).digest('hex').slice(0,32);
  return {name:'C06_capture_'+digest+'.md',body:content};
}

export function registerVault(owner,store){
  owner.post('/api/umi/vault/search',async (req,reply)=>{
    reply?.header('Cache-Control','private, no-store');
    const {query,offset}=input(req,'query',['offset']);
    return store.vault.search(query,offset);
  });
  owner.post('/api/umi/vault/read',async (req,reply)=>{
    reply?.header('Cache-Control','private, no-store');
    const {ref}=input(req,'ref');
    return store.vault.read(ref);
  });
  owner.post('/api/umi/vault/archive',async req=>{
    const {title,body,confirmed,kind='capture'}=input(req,'body|confirmed|title',['kind']);
    if(!['capture','brief'].includes(kind))inputError();
    const note=confirmedNote(title,body,confirmed);
    return {path:store.archive(kind,note.name.replace('C06_capture_','C06_'+kind+'_'),note.body)};
  });
}
