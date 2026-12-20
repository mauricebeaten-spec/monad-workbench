import type pg from 'pg';
import {DateTime} from 'luxon';
import {businessZone} from './actions';
import {repeatContextsOnDate} from '../contracts/task-state';
import {requireSpace} from './records';
import type {DailyTodayDay, DailyTodayOverview, DailyTodayProject, DailyTodayTask, DailyTodayUpcomingDay, DailyTodayUpcomingItem, TaskWaitingSummary} from '../contracts/task-waiting';

// Alias t always denotes an authorized, open task. The argument is an internal bind slot.
export function followUpDueSql(day:string){
 return `t.commitment_direction='THEY_PROMISED' AND
  ((t.follow_up_kind='DATE_ONLY' AND t.follow_up_date<=${day}::date) OR
   (t.follow_up_kind='DATE_TIME' AND t.follow_up_at<=now()))`;
}

export async function taskClock(c:pg.PoolClient,timezone:string){
 const {instant}=(await c.query('SELECT transaction_timestamp() AS instant')).rows[0] as {instant:Date};
 return DateTime.fromJSDate(instant,{zone:timezone});
}

/** Caller provides an authenticated READ ONLY transaction; no calendar expansion. */
export async function storedTaskWaitingSummary(c:pg.PoolClient,space?:string):Promise<TaskWaitingSummary>{
 if(space)await requireSpace(c,space);
 const timezone=await businessZone(c),date=(await taskClock(c,timezone)).toISODate()!;
 const counts=(await c.query(`SELECT
 count(*)::int tasks,
 count(*) FILTER(WHERE t.task_kind='BOSS_ASSIGNMENT')::int boss_assignments,
 count(*) FILTER(WHERE t.state IN('WAITING','SUBMITTED'))::int waiting,
 count(*) FILTER(WHERE t.commitment_direction='I_PROMISED')::int i_promised,
 count(*) FILTER(WHERE t.commitment_direction='THEY_PROMISED')::int they_promised,
 count(*) FILTER(WHERE ${followUpDueSql('$2')})::int follow_up
 FROM app.tasks t JOIN app.records r ON r.id=t.id AND r.workspace_id=t.workspace_id
 WHERE r.record_kind='TASK' AND r.trashed_at IS NULL AND r.deleted_at IS NULL
 AND r.quarantined_at IS NULL AND t.state NOT IN('DONE','CANCELLED')
 AND ($1::uuid IS NULL OR r.workspace_id=$1)`,[space??null,date])).rows[0] as TaskWaitingSummary['counts'];
 return {scope:space??null,date,timezone,source:'STORED_TASKS_ONLY',calendar:'NOT_CALCULATED',conflicts:'NOT_CALCULATED',counts};
}

// Both projections classify a visible task against the same business clock.
// Only canonical first-line values can match, so embedded device notes remain ordinary text.
export const taskRepeatLineSql="split_part(replace(t.device_context,chr(13)||chr(10),chr(10)),chr(10),1)";
// Parse the complete first line once per task. Keep the cast inside a guarded CASE.
const repeatPattern='^repeat:(DAILY|WEEKDAYS|WEEKLY:[1-7]|MONTHLY:([1-9]|[12][0-9]|3[01]))(:UNTIL:[0-9]{4}-[0-9]{2}-[0-9]{2})?$';
export const taskRepeatJoin=`CROSS JOIN LATERAL (SELECT ${taskRepeatLineSql} AS line) rule_text
 CROSS JOIN LATERAL (SELECT CASE WHEN line ~ '${repeatPattern}' AND
   (position(':UNTIL:' in line)=0 OR pg_input_is_valid(right(line,10),'date'))
   THEN split_part(line,':UNTIL:',1) END AS repeat_base,
   CASE WHEN line ~ '${repeatPattern}' AND position(':UNTIL:' in line)>0 AND pg_input_is_valid(right(line,10),'date')
   THEN right(line,10)::date END AS repeat_until) recurrence`;
export const todayTaskSql={
 eligible:`state<>'WAITING' AND NOT (state IN ('INBOX','READY','IN_PROGRESS') AND repeat_until IS NOT NULL
   AND COALESCE(due_date,(due_at AT TIME ZONE clock.zone)::date,clock.day)>clock.day)`,
 past:`(CASE WHEN repeat_until<clock.day AND NOT (state='WAITING' AND
        (follow_up_date>clock.day OR follow_up_at>=clock.instant) IS TRUE) THEN true
      WHEN state IN ('INBOX','READY','IN_PROGRESS') AND clock.day<=repeat_until
        THEN follow_up_at<clock.instant OR follow_up_date<clock.day OR
          ((due_at AT TIME ZONE clock.zone)::date=repeat_until AND due_at<clock.instant)
      WHEN state='WAITING' AND (follow_up_at IS NOT NULL OR follow_up_date IS NOT NULL)
        THEN follow_up_at<clock.instant OR follow_up_date<clock.day
      WHEN state='WAITING' THEN due_at<clock.instant OR due_date<clock.day
      ELSE due_at<clock.instant OR due_date<clock.day OR follow_up_at<clock.instant OR follow_up_date<clock.day OR (due_date IS DISTINCT FROM clock.day AND ((planned_start_at AT TIME ZONE clock.zone)::date<clock.day OR (reminder_at AT TIME ZONE clock.zone)::date<clock.day)) END) IS TRUE`,
 date:"(today_focus_rank IS NOT NULL OR due_date=clock.day OR follow_up_date=clock.day) IS TRUE",
 routine:`(state IN ('INBOX','READY','IN_PROGRESS') AND repeat_base=ANY(clock.rules) AND
   ((repeat_until IS NULL OR clock.day<=repeat_until) AND due_date IS NULL AND due_at IS NULL AND planned_start_at IS NULL AND
     follow_up_date IS NULL AND follow_up_at IS NULL AND reminder_at IS NULL
    OR clock.day<=repeat_until AND COALESCE(due_date,(due_at AT TIME ZONE clock.zone)::date)<clock.day)) IS TRUE`,
 time:"SELECT min(x) AS today_time FROM unnest(CASE WHEN state='WAITING' THEN ARRAY[COALESCE(follow_up_at,CASE WHEN follow_up_date IS NULL THEN due_at END)] ELSE ARRAY[reminder_at,planned_start_at,due_at,follow_up_at] END) x WHERE (x AT TIME ZONE clock.zone)::date=clock.day"
};

/** The database transaction supplies one clock for the projections, including at midnight. */
export async function storedDailyToday(c:pg.PoolClient,space?:string):Promise<DailyTodayOverview> {
 if(space) await requireSpace(c,space);
 const timezone=await businessZone(c);
 const clock=(await c.query('SELECT transaction_timestamp() AS instant')).rows[0].instant as Date;
 const local=DateTime.fromJSDate(clock,{zone:timezone}).startOf('day');
 const date=local.toISODate()!;
 const days:DailyTodayDay[]=Array.from({length:7},(_,i)=>{
   const day=local.minus({days:6-i});
   return {date:day.toISODate()!,label:day.setLocale('zh-CN').toFormat('ccc'),scheduled_on_time:0,stage_completed:0,delayed:0};
 });
 const args=[space??null,timezone,date];
 const sql=`WITH source AS (
   SELECT r.id,r.workspace_id,r.created_by,r.title,left(r.content,120) AS content_preview,r.row_version,r.updated_at,t.device_context,
      repeat_base,repeat_until,t.state,t.task_kind,t.require_feedback,t.feedback_note,t.is_commitment,t.commitment_direction,t.counterparty_label,
      d.due_date,d.due_at,t.follow_up_date,t.follow_up_at,t.planned_start_at,t.reminder_at,
      CASE WHEN t.state='WAITING' AND (t.follow_up_at IS NOT NULL OR t.follow_up_date IS NOT NULL)
        THEN COALESCE(t.follow_up_at,(t.follow_up_date+1)::timestamp AT TIME ZONE COALESCE(t.follow_up_timezone,$2))
        WHEN t.state='WAITING' THEN COALESCE(d.due_at,(d.due_date+1)::timestamp AT TIME ZONE COALESCE(d.due_timezone,$2))
        WHEN recurrence.repeat_until IS NOT NULL THEN CASE WHEN (d.due_at AT TIME ZONE $2)::date=repeat_until THEN d.due_at
          ELSE (repeat_until+1)::timestamp AT TIME ZONE COALESCE(d.due_timezone,$2) END
        ELSE COALESCE(d.due_at,(d.due_date+1)::timestamp AT TIME ZONE COALESCE(d.due_timezone,$2),
        t.follow_up_at,(t.follow_up_date+1)::timestamp AT TIME ZONE COALESCE(t.follow_up_timezone,$2),
        (((t.planned_start_at AT TIME ZONE $2)::date+1)::timestamp AT TIME ZONE $2)) END AS due_bound,
      CASE WHEN t.state='DONE' THEN COALESCE(history.changed_at,CASE WHEN history.transitions=0 THEN r.updated_at END) END AS done_at,
      (SELECT f.rank FROM app.task_focus f WHERE f.task_id=t.id AND f.workspace_id=r.workspace_id
        AND t.state<>'WAITING' AND f.user_id=app.actor() AND f.focus_date=$3::date) AS today_focus_rank
   FROM app.records r JOIN app.tasks t ON (t.workspace_id,t.id)=(r.workspace_id,r.id)
   LEFT JOIN app.deadlines d ON (d.workspace_id,d.task_id)=(r.workspace_id,r.id)
   ${taskRepeatJoin}
   LEFT JOIN LATERAL (SELECT max(h.changed_at) FILTER (WHERE h.new_state='DONE') AS changed_at,count(*) AS transitions FROM app.task_state_changes h
      WHERE t.state='DONE' AND (h.workspace_id,h.task_id)=(r.workspace_id,r.id)) history ON true
   WHERE r.record_kind='TASK' AND t.state<>'CANCELLED' AND r.trashed_at IS NULL AND r.deleted_at IS NULL
      AND r.quarantined_at IS NULL AND ($1::uuid IS NULL OR r.workspace_id=$1)
 ), classified AS (
   SELECT s.*,
      CASE WHEN state='DONE' AND (done_at AT TIME ZONE $2)::date BETWEEN $3::date-6 AND $3::date
             THEN CASE WHEN due_bound IS NULL THEN 'stage_completed' WHEN done_at<=due_bound THEN 'scheduled_on_time' ELSE 'delayed' END
           WHEN state<>'DONE' AND due_bound<now() THEN 'delayed' END AS bucket,
      ((CASE WHEN state='DONE' THEN done_at ELSE due_bound END AT TIME ZONE $2)::date)::text AS bucket_date,
      (state<>'DONE' AND ${todayTaskSql.past}) AS past,
      (${todayTaskSql.eligible}) AS eligible_today,${todayTaskSql.date} AS today_date,${todayTaskSql.routine} AS routine_today,
      state='DONE' AND (updated_at AT TIME ZONE $2)::date BETWEEN $3::date-6 AND $3::date AS review_done,
      times.today_time
   FROM source s CROSS JOIN (SELECT $3::date AS day,$2::text AS zone,now() AS instant,$4::text[] AS rules) clock
   CROSS JOIN LATERAL (${todayTaskSql.time}) times
 )
 SELECT id,workspace_id,created_by,title,content_preview,row_version,state,task_kind,require_feedback,feedback_note,today_focus_rank,today_focus_rank AS focus_rank,device_context,
    is_commitment,commitment_direction,counterparty_label,bucket,bucket_date,past,(eligible_today AND (today_date OR routine_today)) AS today_date,review_done,
    CASE WHEN eligible_today OR state='WAITING' THEN to_char(today_time AT TIME ZONE $2,'HH24:MI') END AS today_hm,
    CASE WHEN state='WAITING' AND follow_up_at IS NOT NULL THEN to_char(follow_up_at AT TIME ZONE $2,'MM月DD日 HH24:MI')||' 跟进'
         WHEN state='WAITING' AND follow_up_date IS NOT NULL THEN to_char(follow_up_date,'MM月DD日')||' 跟进'
         WHEN repeat_until IS NOT NULL AND state<>'WAITING' THEN to_char(repeat_until,'MM月DD日')||' 截止'
         WHEN due_date IS NOT NULL THEN to_char(due_date,'MM月DD日')||' 截止'
         WHEN due_at IS NOT NULL THEN to_char(due_at AT TIME ZONE $2,'MM月DD日 HH24:MI')||' 截止'
         WHEN follow_up_date IS NOT NULL THEN to_char(follow_up_date,'MM月DD日')||' 跟进'
         WHEN follow_up_at IS NOT NULL THEN to_char(follow_up_at AT TIME ZONE $2,'MM月DD日 HH24:MI')||' 跟进'
         WHEN planned_start_at IS NOT NULL THEN to_char(planned_start_at AT TIME ZONE $2,'MM月DD日 HH24:MI')||' 计划'
         WHEN reminder_at IS NOT NULL THEN to_char(reminder_at AT TIME ZONE $2,'MM月DD日 HH24:MI')||' 提醒'
         WHEN routine_today THEN '今日例行' ELSE '' END AS due_label
 FROM classified WHERE bucket IS NOT NULL OR review_done OR (state<>'DONE' AND
    (past OR today_date OR routine_today OR today_time IS NOT NULL OR is_commitment))
 ORDER BY due_bound NULLS LAST,title,id`;
 const rows=await c.query<DailyTodayTask & {bucket:'scheduled_on_time'|'stage_completed'|'delayed'|null;
    bucket_date:string|null;past:boolean;today_date:boolean;review_done:boolean;today_hm:string|null}>(sql,[...args,repeatContextsOnDate(date)]);
 const notes=await c.query<{count:number}>(`SELECT count(*)::int AS count FROM app.records
   WHERE record_kind='NOTE' AND trashed_at IS NULL AND deleted_at IS NULL AND quarantined_at IS NULL
     AND ($1::uuid IS NULL OR workspace_id=$1)
     AND updated_at >= (($3::date-6)::timestamp AT TIME ZONE $2)
     AND updated_at < (($3::date+1)::timestamp AT TIME ZONE $2)`,args);
 const review_counts={done_last_7:0,notes_last_7:notes.rows[0].count};
 const totals={scheduled_on_time:0,stage_completed:0,delayed:0};
 const overdue_tasks:DailyTodayTask[]=[],today_tasks:DailyTodayTask[]=[],open_commitments:DailyTodayTask[]=[],focus_tasks:DailyTodayTask[]=[];
 const tomorrow_items:DailyTodayOverview['tomorrow_items']=[];
 const byDate=new Map(days.map(day=>[day.date,day]));
 for(const row of rows.rows){
    const {bucket,bucket_date,past,today_date,today_hm,review_done,...fields}=row;
    if(review_done)review_counts.done_last_7++;
    if(bucket){
       totals[bucket]++;
       const day=bucket_date&&byDate.get(bucket_date);
       if(day) day[bucket]++;
    }
    if(fields.state==='DONE') continue;
    const item={...fields,timed_hm:today_hm,time_label:today_hm||fields.due_label};
    if(item.state!=='WAITING'&&item.today_focus_rank!==null)focus_tasks.push(item);
    if(item.is_commitment&&item.commitment_direction)open_commitments.push(item);
    if(past) overdue_tasks.push(item);
    else if(item.state!=='WAITING'&&(today_date||today_hm)) today_tasks.push(item);
 }
 focus_tasks.sort((a,b)=>a.today_focus_rank!-b.today_focus_rank!);
 const focus_used_ranks=(await c.query(`SELECT f.rank FROM app.task_focus f
    JOIN app.records r ON (r.workspace_id,r.id)=(f.workspace_id,f.task_id)
    JOIN app.tasks t ON (t.workspace_id,t.id)=(r.workspace_id,r.id)
    WHERE f.user_id=app.actor() AND f.focus_date=$1::date AND r.trashed_at IS NULL AND r.deleted_at IS NULL AND r.quarantined_at IS NULL
    AND t.state NOT IN('DONE','CANCELLED','WAITING') ORDER BY f.rank`,[date])).rows.map(item=>item.rank as number);
 const rank=(task:DailyTodayTask)=>task.commitment_direction==='I_PROMISED'?0:task.commitment_direction==='THEY_PROMISED'?2:1;
 overdue_tasks.sort((a,b)=>rank(a)-rank(b));
 const timeOrder=(a:{timed_hm:string|null},b:{timed_hm:string|null})=>(a.timed_hm??'99').localeCompare(b.timed_hm??'99');
 today_tasks.sort(timeOrder);
 const upcoming_days:DailyTodayUpcomingDay[]=Array.from({length:7},(_,index)=>{
   const day=local.plus({days:index+1});
   const prefix=index===0?'明天':index===1?'后天':day.toFormat('MM/dd');
   return {date:day.toISODate()!,label:prefix+' · '+day.setLocale('zh-CN').toFormat('ccc'),count:0,items:[]};
 });
 const upcomingByDate=new Map(upcoming_days.map(day=>[day.date,day]));
 const repeats=upcoming_days.flatMap(group=>repeatContextsOnDate(group.date).map(rule=>({day:group.date,rule})));
 const future=await c.query<DailyTodayUpcomingItem & {day:string}>(`WITH anchors AS (
   SELECT r.id AS source_id,r.workspace_id,'TASK'::text AS source_kind,r.title,r.id,0 AS precedence,
     anchor.day,anchor.hm
   FROM app.records r JOIN app.tasks t ON (t.workspace_id,t.id)=(r.workspace_id,r.id)
   LEFT JOIN app.deadlines d ON (d.workspace_id,d.task_id)=(r.workspace_id,r.id)
   ${taskRepeatJoin}
   CROSS JOIN LATERAL (SELECT day,hm FROM (VALUES
     (d.due_date,NULL::text,false),(t.follow_up_date,NULL::text,true),
     ((d.due_at AT TIME ZONE $2)::date,to_char(d.due_at AT TIME ZONE $2,'HH24:MI'),false),
     ((t.follow_up_at AT TIME ZONE $2)::date,to_char(t.follow_up_at AT TIME ZONE $2,'HH24:MI'),true),
     ((t.planned_start_at AT TIME ZONE $2)::date,to_char(t.planned_start_at AT TIME ZONE $2,'HH24:MI'),false),
     ((t.reminder_at AT TIME ZONE $2)::date,to_char(t.reminder_at AT TIME ZONE $2,'HH24:MI'),false)
   ) ordinary(day,hm,is_follow_up)
     WHERE (is_follow_up OR t.state<>'WAITING' OR (t.follow_up_at IS NULL AND t.follow_up_date IS NULL))
       AND (repeat_until IS NULL OR day<=repeat_until OR t.state='WAITING' AND is_follow_up)
     UNION ALL
     SELECT g.day,to_char(COALESCE(d.due_at,t.planned_start_at) AT TIME ZONE $2,'HH24:MI')
     FROM unnest($4::date[],$5::text[]) AS g(day,rule)
     WHERE t.state IN ('INBOX','READY','IN_PROGRESS') AND g.rule=repeat_base AND (repeat_until IS NULL OR g.day<=repeat_until)
       AND g.day>=GREATEST($3::date+1,COALESCE(d.due_date,(d.due_at AT TIME ZONE $2)::date,
            (t.planned_start_at AT TIME ZONE $2)::date,(t.follow_up_at AT TIME ZONE $2)::date,t.follow_up_date,$3::date+1))
   ) anchor(day,hm)
   WHERE r.record_kind='TASK' AND t.state NOT IN('DONE','CANCELLED')
     AND r.trashed_at IS NULL AND r.deleted_at IS NULL AND r.quarantined_at IS NULL
     AND ($1::uuid IS NULL OR r.workspace_id=$1)
   UNION ALL
   SELECT r.id,r.workspace_id,'REMINDER',r.title,j.id,1,
     (t.alarm AT TIME ZONE $2)::date,to_char(t.alarm AT TIME ZONE $2,'HH24:MI')
   FROM app.reminder_rules j JOIN app.records r ON (r.workspace_id,r.id)=(j.workspace_id,j.source_id)
   LEFT JOIN app.tasks st ON (st.workspace_id,st.id)=(r.workspace_id,r.id)
   CROSS JOIN LATERAL (SELECT app.reminder_anchor_time(j.source_id,j.anchor,j.absolute_at)-make_interval(mins=>j.offset_minutes) AS alarm) t
   WHERE j.user_id=app.actor() AND j.enabled AND j.completed_at IS NULL AND ($1::uuid IS NULL OR r.workspace_id=$1)
     AND (st.state IS NULL OR st.state NOT IN('DONE','CANCELLED'))
     AND r.trashed_at IS NULL AND r.deleted_at IS NULL AND r.quarantined_at IS NULL
 ), unique_anchors AS (
   SELECT DISTINCT ON (source_id,day,hm) id,workspace_id,source_kind,title,day,hm FROM anchors
   WHERE day BETWEEN $3::date+1 AND $3::date+7 ORDER BY source_id,day,hm,precedence,id
 )
 SELECT id,workspace_id,source_kind,title,day::text,hm AS timed_hm,COALESCE(hm,'全天') AS time_label
 FROM unique_anchors ORDER BY day,hm NULLS LAST,title,id`,[...args,repeats.map(r=>r.day),repeats.map(r=>r.rule)]);
 for(const {day,...item} of future.rows){
   const group=upcomingByDate.get(day)!;
   group.items.push(item);group.count++;
   if(group===upcoming_days[0])tomorrow_items.push({id:item.id,title:item.title,timed_hm:item.timed_hm,time_label:item.time_label});
 }
 const projects=await c.query<DailyTodayProject & {stagnant:boolean}>(`SELECT r.id,r.workspace_id,r.created_by,r.title,r.row_version,
   (SELECT count(*)::int FROM app.tasks t JOIN app.records tr ON (tr.workspace_id,tr.id)=(t.workspace_id,t.id)
      WHERE t.workspace_id=r.workspace_id AND t.project_id=r.id AND tr.trashed_at IS NULL AND tr.deleted_at IS NULL AND tr.quarantined_at IS NULL AND t.state NOT IN('DONE','CANCELLED')) AS open_task_count,
   activity.at AS last_activity_at,($3::date-(activity.at AT TIME ZONE $2)::date)::int AS days_since_activity,
   activity.at<now()-interval '168 hours' AS stagnant,
   NULLIF(trim(CASE WHEN h.id IS NULL THEN p.next_step_text ELSE h.next_step_text END),'') AS current_next_step,
   CASE WHEN h.id IS NULL THEN COALESCE(NULLIF(trim(p.next_step_text),''),NULLIF(trim(p.goal),''))
        ELSE COALESCE(NULLIF(trim(h.next_step_text),''),NULLIF(trim(h.latest_version_text),''),
              NULLIF(trim(h.confirmed_decisions),''),NULLIF(trim(h.session_goal),'')) END AS summary
   FROM app.records r JOIN app.projects p ON (p.workspace_id,p.id)=(r.workspace_id,r.id)
   LEFT JOIN LATERAL (SELECT id,created_at,next_step_text,latest_version_text,confirmed_decisions,session_goal
      FROM app.handoffs WHERE (workspace_id,project_id)=(r.workspace_id,r.id) ORDER BY created_at DESC,id DESC LIMIT 1) h ON true
   CROSS JOIN LATERAL (SELECT COALESCE(h.created_at,r.created_at) AS at) activity
   WHERE r.record_kind='PROJECT' AND p.status='ACTIVE' AND r.trashed_at IS NULL AND r.deleted_at IS NULL
     AND r.quarantined_at IS NULL AND ($1::uuid IS NULL OR r.workspace_id=$1)
   ORDER BY activity.at DESC,r.id`,args);
 const active_projects:DailyTodayProject[]=[],stagnant_projects:DailyTodayProject[]=[];
 for(const {stagnant,...p} of projects.rows) (stagnant?stagnant_projects:active_projects).push({...p,remaining_tasks:p.open_task_count});
 const completed_total=totals.scheduled_on_time+totals.stage_completed,cohort_total=completed_total+totals.delayed;
 const on_time_rate=cohort_total?Math.round(100*completed_total/cohort_total):100;
 return {date,timezone,scope:space??null,metrics:{...totals,completed_total,cohort_total,on_time_rate,delay_rate:100-on_time_rate,days},
    project_advancement_rate:projects.rows.length?Math.round(100*active_projects.length/projects.rows.length):100,
    project_slots:projects.rows.map(p=>p.stagnant?'stagnant':'active'),active_projects,stagnant_projects,focus_tasks,focus_used_ranks,overdue_tasks,today_tasks,open_commitments,review_counts,tomorrow_items,upcoming_days};
}
