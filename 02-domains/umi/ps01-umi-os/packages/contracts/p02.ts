export type ActionKind='CAPTURE'|'TASK'|'EVENT_SERIES'|'EVENT_OCCURRENCE'|'PROJECT'|'NOTE';
export type TaskState='INBOX'|'READY'|'IN_PROGRESS'|'WAITING'|'SUBMITTED'|'DONE'|'CANCELLED';
export type Recurrence={frequency:'NONE'|'DAILY'|'WEEKLY'|'MONTHLY';interval:number;weekdays?:number[];count?:number;until?:string};
export interface ActionData {
 needs_decision?:boolean;decision_question?:string;project_kind?:string;
 capture_kind?:'MANUAL_TEXT'|'PASTE'|'LINK'|'OTHER';status?:string;processed_at?:string|null;archived_at?:string|null;
 state?:TaskState;task_kind?:'STANDARD'|'BOSS_ASSIGNMENT';expected_outcome?:string;source_text?:string;collaborators_text?:string;feedback_note?:string;require_feedback?:boolean;
 planned_start_at?:string|null;planned_duration_minutes?:number|null;planned_local?:string|null;planned_timezone?:string;
 due_kind?:'DATE_ONLY'|'DATE_TIME'|null;due_date?:string|null;due_at?:string|null;due_local?:string|null;due_timezone?:string;deadline_note?:string;
 reminder_at?:string|null;reminder_local?:string|null;reminder_timezone?:string;
 follow_up_kind?:'DATE_ONLY'|'DATE_TIME'|null;follow_up_date?:string|null;follow_up_at?:string|null;follow_up_local?:string|null;follow_up_timezone?:string;
 report_back_at?:string|null;report_back_local?:string|null;report_back_timezone?:string;
 is_commitment?:boolean;commitment_direction?:'I_PROMISED'|'THEY_PROMISED'|null;counterparty_label?:string;
 project_id?:string|null;estimated_minutes?:number|null;device_context?:string;focus_level?:string;priority?:number;
 today_focus_date?:string|null;today_focus_rank?:number|null;focus_rank?:1|2|3|null;overdue?:boolean;remaining_tasks?:number;open_task_count?:number;
 goal?:string;stage?:string;recent_outcome?:string;blocker?:string;next_step_text?:string;acceptance_criteria?:string;
 timezone?:string;ambiguity?:'EARLIER'|'LATER';is_all_day?:boolean;start_local?:string;end_local?:string|null;firmness?:'HARD'|'FLEXIBLE';location_text?:string;prep_minutes?:number;travel_minutes?:number;recurrence_rule?:Recurrence;
 series_id?:string;occurrence_key?:string;start_at?:string|null;end_at?:string|null;original_start_at?:string|null;must_act_at?:string|null;is_override?:boolean;
}
export interface SourceView {kind:'MANUAL'|'CAPTURE';id?:string|null;available:boolean;title?:string;status?:'AVAILABLE'|'DELETED_OR_UNAVAILABLE'}
export interface ActionRecord {id:string;workspace_id:string;created_by:string;title:string;content:string;record_kind:ActionKind;visibility:'OWNER_ONLY'|'WORKSPACE_MEMBERS';sensitivity:string;row_version:number;created_at:string;updated_at:string;trashed_at?:string|null;data:ActionData;source:SourceView;derived?:{id:string;title:string;record_kind:ActionKind}[];project?:{id:string;title?:string;status:'ACTIVE'|'TRASHED'|'UNAVAILABLE'};handoffs?:Handoff[];handoff_total?:number;handoff_next_cursor?:string|null;tasks?:ActionRecord[];task_total?:number;open_task_count?:number;focus_rank?:1|2|3|null}
export interface Handoff {id:string;project_id:string;created_at:string;session_goal:string;confirmed_decisions:string;latest_version_text:string;open_questions:string;protected_boundaries:string;next_step_text:string;source_refs:{id:string|null;title?:string|null;available:boolean}[]}
export interface ActionInput {kind:ActionKind;title?:string;content:string;visibility:'OWNER_ONLY'|'WORKSPACE_MEMBERS';data:ActionData;base_version?:number}
export interface TrashedDocument {
    id:string;
    workspace_id:string;
    created_by:string;
    title:string;
    record_kind:'DOCUMENT';
    visibility:'OWNER_ONLY';
    row_version:number;
    updated_at:string;
    trashed_at:string;
}
export type WorkbenchEntry=ActionRecord|TrashedDocument;
export const waitingViews=['ALL','FOLLOW_UP','UNSCHEDULED','THEY_PROMISED','I_PROMISED','SUBMITTED'] as const;
export type WaitingView=typeof waitingViews[number];
export interface WaitingSnapshot {
 view:WaitingView;
 counts:Record<WaitingView,number>;
 timezone:string;
 date:string;
 as_of:string;
 next_change_at:string|null;
}
export interface ActionPage<T=ActionRecord> {items:T[];has_more:boolean;next_cursor:string|null;total:number;waiting?:WaitingSnapshot}
export interface Conflict {left_id:string;right_id:string|null;left_title:string;right_title:string;start_at:string;end_at:string;severity:'HARD'|'WARNING'|'ADVISORY';same_workspace:boolean|null;includes_buffer:boolean;buffer_only:boolean;left_hard:boolean;right_hard:boolean;protected:boolean}
export interface TodayData {p03?:import('./p03').P03TodayData;date:string;timezone:string;focus:ActionRecord[];next_action:ActionRecord|null;deadlines:ActionRecord[];hard_events:ActionRecord[];other_hard_events:ActionRecord[];waiting:ActionRecord[];projects:ActionRecord[];today_tasks:ActionRecord[];unscheduled_tasks:ActionRecord[];conflicts:Conflict[];counts:{today_tasks:number;unscheduled_tasks:number;conflicts:number;focus:number;unprocessed:number;due_soon:number;i_promised:number;they_promised:number;follow_up:number;active_projects:number;hold_projects:number}}

export interface HandoffPage {items:Handoff[];total:number;has_more:boolean;next_cursor:string|null}
