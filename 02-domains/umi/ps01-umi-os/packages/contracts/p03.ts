/** P03 adds typed professional/governance records to the existing authorization/lifecycle identity. */
export const p03Kinds=['CONTRACT_VERSION','OBLIGATION','FINANCE_ITEM','CAPITAL_MILESTONE','LEGAL_ENTRY','CAPITAL_PARTICIPANT','CAPITAL_MATERIAL_REQUEST','CAPITAL_CONDITION','CAPITAL_ISSUE','CAPITAL_DECISION'] as const;
export type P03Kind=typeof p03Kinds[number];
export interface P03Input {kind:P03Kind;title:string;content:string;visibility:'OWNER_ONLY'|'WORKSPACE_MEMBERS';sensitivity?:'S2'|'S3';data:Record<string,any>;base_version?:number}
export interface P03Record {id:string;workspace_id:string;created_by:string;title:string;content:string;record_kind:P03Kind;visibility:'OWNER_ONLY'|'WORKSPACE_MEMBERS';sensitivity:string;row_version:number;created_at:string;updated_at:string;trashed_at?:string|null;data:Record<string,any>}
export interface P03Page {items:P03Record[];total:number;has_more:boolean;next_cursor:string|null}
export const p03Labels:Record<P03Kind,string>={CONTRACT_VERSION:'合同版本',OBLIGATION:'法律期限',FINANCE_ITEM:'财务事项',CAPITAL_MILESTONE:'资本里程碑',LEGAL_ENTRY:'法务时间线',CAPITAL_PARTICIPANT:'参与方',CAPITAL_MATERIAL_REQUEST:'材料请求',CAPITAL_CONDITION:'关键条件',CAPITAL_ISSUE:'问题',CAPITAL_DECISION:'决策'};
export interface P03TodayData {legal_candidates:P03Record[];legal_confirmed:P03Record[];finance:P03Record[];milestones:P03Record[];needs_decision:import('./p02').ActionRecord[];risks:{id:string;kind:string;title:string;message:string;action_id:string}[]}
