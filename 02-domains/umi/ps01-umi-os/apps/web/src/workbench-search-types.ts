import type {LifecycleNote} from './note-list';

import type {DocumentPlace} from './document-edition';

export type KnowledgeKind = 'LEARNING'|'EXPERIMENT'|'REVIEW'|'DOCUMENT'|'MEETING';
export type KnowledgeTarget = {surface:'knowledge'; workspace_id:string; id:string; kind:KnowledgeKind; version_id?:string; place?:DocumentPlace};
export type WorkbenchSearchTarget = KnowledgeTarget
    | {surface:'note'; workspace_id:string; id:string; note:LifecycleNote}
    | {surface:'action'|'specialty'; workspace_id:string; id:string; kind:string};
export type KnowledgeTab = 'learning'|'experiments'|'documents'|'meetings';
export function tabFor(kind:KnowledgeKind):KnowledgeTab {
    if(kind==='DOCUMENT')return 'documents';
    if(kind==='MEETING')return 'meetings';
    return kind==='EXPERIMENT'?'experiments':'learning';
}
