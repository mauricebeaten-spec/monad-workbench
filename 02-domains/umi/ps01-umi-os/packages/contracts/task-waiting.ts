/** Stored tasks only. This projection makes no calendar-coverage claim. */
export interface TaskWaitingSummary {
 scope:string|null;
 date:string;
 timezone:string;
 source:'STORED_TASKS_ONLY';
 calendar:'NOT_CALCULATED';
 conflicts:'NOT_CALCULATED';
 counts:{tasks:number;boss_assignments:number;waiting:number;i_promised:number;they_promised:number;follow_up:number};
}

export interface DailyTodayTask {
 id:string; workspace_id:string; created_by:string; title:string; content_preview:string; row_version:number;
 today_focus_rank:number|null; focus_rank:1|2|3|null; device_context:string;
 state:string; task_kind:string; require_feedback:boolean; feedback_note:string;
 is_commitment:boolean; commitment_direction:'I_PROMISED'|'THEY_PROMISED'|null; counterparty_label:string;
 timed_hm:string|null; time_label:string; due_label:string;
}
export interface DailyTodayProject {
 id:string; workspace_id:string; title:string; row_version:number; last_activity_at:string;
 days_since_activity:number; summary:string|null; created_by:string; remaining_tasks:number; open_task_count:number;
 current_next_step?:string|null;
}
export interface DailyTodayDay {
 date:string; label:string; scheduled_on_time:number; stage_completed:number; delayed:number;
}
export interface DailyTodayUpcomingItem {
 id:string; source_kind:'TASK'|'REMINDER'; workspace_id:string;
 title:string; timed_hm:string|null; time_label:string;
}
export interface DailyTodayUpcomingDay {
 date:string; label:string; count:number; items:DailyTodayUpcomingItem[];
}

export const triageKinds = ['TASK', 'WAIT_ME', 'WAIT_THEM', 'PROJECT', 'NOTE', 'REMINDER', 'LEARNING'] as const;
export type TriageKind = typeof triageKinds[number];
export interface TodayCandidate {
 workspace_id:string; kind:TriageKind; title:string; content?:string;
 due_date?:string|null; time_hm?:string|null; counterparty_label?:string;
 goal?:string; next_step_text?:string;
}
export interface TriageContext {
 spaces:{id:string;type:string}[]; date:string; weekday:number; scope?:string;
}
export interface DailyTodayOverview {
 date:string; timezone:string; scope:string|null;
 metrics:{scheduled_on_time:number; stage_completed:number; delayed:number; completed_total:number;
   cohort_total:number; on_time_rate:number; delay_rate:number; days:DailyTodayDay[]};
 project_advancement_rate:number; project_slots:('active'|'stagnant')[];
 active_projects:DailyTodayProject[]; stagnant_projects:DailyTodayProject[];
 focus_tasks:DailyTodayTask[];focus_used_ranks:number[];
 overdue_tasks:DailyTodayTask[]; today_tasks:DailyTodayTask[]; open_commitments:DailyTodayTask[];
 review_counts:{done_last_7:number;notes_last_7:number};
 tomorrow_items:{id:string;title:string;timed_hm:string|null;time_label:string}[];
 upcoming_days:DailyTodayUpcomingDay[];
}
