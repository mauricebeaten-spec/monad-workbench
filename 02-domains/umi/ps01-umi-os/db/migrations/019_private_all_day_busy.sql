-- Private HARD all-day events participate in protected busy projection. Date-only identities and NULL stored instants remain unchanged.
CREATE OR REPLACE FUNCTION app.protected_event_busy(window_from timestamptz,window_until timestamptz)
RETURNS TABLE(start_at timestamptz,end_at timestamptz,formal_start_at timestamptz)
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
DECLARE person text:=app.actor(); permitted uuid[]; owner_id text; saved_actor text;
 private_series record; anchor timestamp; wall_span interval; upper_local timestamp; chunk_from date; chunk_until date; final_until date; derived jsonb;
BEGIN
 IF person IS NULL OR window_until<=window_from OR window_until-window_from>interval '370 days' THEN RAISE EXCEPTION 'INVALID_BUSY_WINDOW'; END IF;
 IF NOT EXISTS(SELECT 1 FROM authn."user" WHERE id=person AND quarantined_at IS NULL) THEN RETURN; END IF;
 SELECT array_agg(allowed.workspace_id) INTO permitted FROM (
  SELECT workspace_id FROM app.memberships WHERE user_id=person AND status='ACTIVE' FOR SHARE
 ) allowed;
 IF permitted IS NULL THEN RETURN; END IF;
 saved_actor:=current_setting('mwb.actor',true);
 FOR owner_id IN SELECT DISTINCT user_id FROM app.memberships WHERE workspace_id=ANY(permitted) AND status='ACTIVE' AND user_id<>person ORDER BY user_id LOOP
  PERFORM set_config('mwb.actor',owner_id,true);
  -- Only this internal scope sees the private rule. Parent locks freeze business
  -- versions and lifecycle state while the existing, validated materializer runs.
  FOR private_series IN
   SELECT s.*,r.row_version FROM app.event_series s JOIN app.records r ON r.id=s.id AND r.workspace_id=s.workspace_id
   WHERE s.workspace_id=ANY(permitted) AND r.created_by=owner_id AND r.visibility='OWNER_ONLY'
    AND r.trashed_at IS NULL AND s.firmness='HARD'
    AND s.start_local::timestamp<(window_until AT TIME ZONE s.timezone)+make_interval(mins=>CASE WHEN s.is_all_day THEN 0 ELSE s.prep_minutes+s.travel_minutes END)
    AND (s.recurrence_frequency<>'NONE' OR s.end_local::timestamp>window_from AT TIME ZONE s.timezone)
    AND (s.recurrence_until IS NULL OR s.recurrence_until+s.start_local::timestamp::time+(s.end_local::timestamp-s.start_local::timestamp)>window_from AT TIME ZONE s.timezone)
    AND (s.termination_before_local IS NULL OR s.termination_before_local::timestamp+(s.end_local::timestamp-s.start_local::timestamp)>window_from AT TIME ZONE s.timezone)
    AND (s.recurrence_frequency<>'DAILY' OR s.recurrence_count IS NULL OR s.end_local::timestamp+make_interval(days=>(s.recurrence_count-1)*s.recurrence_interval)>window_from AT TIME ZONE s.timezone)
   ORDER BY s.id FOR UPDATE OF r
  LOOP
   anchor:=private_series.start_local::timestamp; wall_span:=private_series.end_local::timestamp-anchor;
   -- Include events spanning the lower boundary and preparation/travel before
   -- the upper boundary. UTC output is filtered again after materialization.
   chunk_from:=GREATEST(anchor::date,((window_from AT TIME ZONE private_series.timezone)-wall_span)::date);
   upper_local:=(window_until AT TIME ZONE private_series.timezone)+make_interval(mins=>CASE WHEN private_series.is_all_day THEN 0 ELSE private_series.prep_minutes+private_series.travel_minutes END);
   final_until:=upper_local::date+CASE WHEN upper_local::time='00:00'::time THEN 0 ELSE 1 END;
   IF final_until-anchor::date>36600 THEN RAISE EXCEPTION 'ANCHOR_RANGE_TOO_LARGE'; END IF;
   WHILE chunk_from<final_until LOOP
    chunk_until:=LEAST(chunk_from+90,final_until);
    IF private_series.generated_coverage_version=1 AND chunk_from>=private_series.generated_from AND chunk_until<=private_series.generated_until THEN
     chunk_from:=chunk_until; CONTINUE;
    END IF;
    -- Same calendar-day predicates and ordinal semantics as the existing
    -- materialize_event_window coverage proof (015); that function validates
    -- every generated candidate again, including stable identity and COUNT.
    WITH calendar_days AS (
     SELECT d FROM generate_series(anchor::date,chunk_until-1,interval '1 day') d
     WHERE CASE private_series.recurrence_frequency
      WHEN 'DAILY' THEN (d::date-anchor::date)%private_series.recurrence_interval=0
      WHEN 'WEEKLY' THEN ((d::date-date_trunc('week',anchor)::date)/7)%private_series.recurrence_interval=0 AND extract(isodow FROM d)::integer=ANY(COALESCE(private_series.recurrence_weekdays,ARRAY[extract(isodow FROM anchor)::integer]))
      WHEN 'MONTHLY' THEN ((extract(year FROM d)::integer-extract(year FROM anchor)::integer)*12+extract(month FROM d)::integer-extract(month FROM anchor)::integer)%private_series.recurrence_interval=0 AND extract(day FROM d)=extract(day FROM anchor)
      ELSE d::date=anchor::date END
    ), numbered AS (
     SELECT d::date+anchor::time original_local,row_number() OVER(ORDER BY d) ordinal FROM calendar_days
    ), expected AS (
     SELECT nd.original_local,private_series.id::text||':'||to_char(nd.original_local,CASE WHEN private_series.is_all_day THEN 'YYYY-MM-DD' ELSE 'YYYY-MM-DD"T"HH24:MI:SS' END) occurrence_key
     FROM numbered nd WHERE nd.original_local+wall_span>chunk_from::timestamp
      AND (private_series.recurrence_count IS NULL OR nd.ordinal<=private_series.recurrence_count)
      AND (private_series.recurrence_until IS NULL OR nd.original_local::date<=private_series.recurrence_until)
      AND (private_series.termination_before_local IS NULL OR nd.original_local<private_series.termination_before_local::timestamp)
    ), missing AS (
     SELECT x.* FROM expected x
     WHERE NOT EXISTS(SELECT 1 FROM app.event_occurrences e WHERE e.series_id=private_series.id AND e.occurrence_key=x.occurrence_key)
      AND NOT EXISTS(SELECT 1 FROM app.purge_tombstones t WHERE t.record_id=substring(encode(sha256(convert_to(x.occurrence_key,'UTF8')),'hex'),1,32)::uuid)
    ) SELECT COALESCE(jsonb_agg(jsonb_build_object(
      'occurrence_key',m.occurrence_key,'original_start_local',to_char(m.original_local,CASE WHEN private_series.is_all_day THEN 'YYYY-MM-DD' ELSE 'YYYY-MM-DD"T"HH24:MI:SS' END),
      'start_local',to_char(m.original_local,CASE WHEN private_series.is_all_day THEN 'YYYY-MM-DD' ELSE 'YYYY-MM-DD"T"HH24:MI:SS' END),'end_local',to_char(m.original_local+wall_span,CASE WHEN private_series.is_all_day THEN 'YYYY-MM-DD' ELSE 'YYYY-MM-DD"T"HH24:MI:SS' END),
      'start_at',CASE WHEN private_series.is_all_day THEN NULL ELSE app.event_wall_instant(m.original_local,private_series.timezone,private_series.ambiguity) END,
      'end_at',CASE WHEN private_series.is_all_day THEN NULL ELSE app.event_wall_instant(m.original_local+wall_span,private_series.timezone,private_series.ambiguity) END
     ) ORDER BY m.original_local),'[]'::jsonb) INTO derived FROM missing m;
    IF jsonb_array_length(derived)>0 THEN
     PERFORM app.materialize_event_window(private_series.id,private_series.row_version,chunk_from,chunk_until,derived);
    END IF;
    chunk_from:=chunk_until;
   END LOOP;
  END LOOP;
  -- Derive timezone-aware day boundaries only in this busy projection. An
  -- all-day date can occupy 23/25 hours; never add a fixed 24-hour interval or
  -- persist these derived instants. All-day buffers stay zero, matching the
  -- public conflict engine's DATE_ONLY occupancy semantics.
  RETURN QUERY SELECT b.formal_start-make_interval(mins=>CASE WHEN e.is_all_day THEN 0 ELSE e.prep_minutes+e.travel_minutes END),b.formal_end,b.formal_start
   FROM app.event_occurrences e JOIN app.records r ON r.id=e.id JOIN app.records p ON p.id=e.series_id
   CROSS JOIN LATERAL (SELECT
     CASE WHEN e.is_all_day THEN e.start_date::timestamp AT TIME ZONE e.timezone ELSE e.start_at END formal_start,
     CASE WHEN e.is_all_day THEN e.end_date::timestamp AT TIME ZONE e.timezone ELSE e.end_at END formal_end
   ) b
   WHERE e.workspace_id=ANY(permitted) AND r.created_by=owner_id AND (r.visibility='OWNER_ONLY' OR p.visibility='OWNER_ONLY')
   AND r.trashed_at IS NULL AND p.trashed_at IS NULL AND e.status='SCHEDULED' AND NOT e.retired_generation
   AND e.firmness='HARD'
   AND b.formal_start-make_interval(mins=>CASE WHEN e.is_all_day THEN 0 ELSE e.prep_minutes+e.travel_minutes END)<window_until AND b.formal_end>window_from;
 END LOOP;
 PERFORM set_config('mwb.actor',saved_actor,true);
EXCEPTION WHEN OTHERS THEN
 PERFORM set_config('mwb.actor',COALESCE(saved_actor,person,''),true);
 RAISE;
END $$;
REVOKE ALL ON FUNCTION app.protected_event_busy(timestamptz,timestamptz) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.protected_event_busy(timestamptz,timestamptz) TO mwb_app;
