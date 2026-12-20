-- Calendar generation is derived data. Retired rows retain their identity/history;
-- permanent deletion remains exclusively in the existing preview/journal framework.
ALTER TABLE app.event_series ADD COLUMN termination_before_local text;
ALTER TABLE app.event_occurrences ADD COLUMN retired_generation boolean NOT NULL DEFAULT false;

CREATE FUNCTION app.check_event_creator() RETURNS trigger LANGUAGE plpgsql SET search_path=pg_catalog AS $$
BEGIN
 IF NOT EXISTS(SELECT 1 FROM app.records child JOIN app.records parent ON parent.id=NEW.series_id AND parent.workspace_id=NEW.workspace_id
   WHERE child.id=NEW.id AND child.workspace_id=NEW.workspace_id AND child.created_by=parent.created_by
   AND child.record_kind='EVENT_OCCURRENCE' AND parent.record_kind='EVENT_SERIES') THEN RAISE EXCEPTION 'EVENT_CREATOR_MISMATCH'; END IF;
 RETURN NEW;
END $$;
CREATE TRIGGER event_creator_guard BEFORE INSERT OR UPDATE OF series_id,workspace_id ON app.event_occurrences
 FOR EACH ROW EXECUTE FUNCTION app.check_event_creator();

CREATE FUNCTION app.materialize_event_window(series uuid, expected_version integer, window_from date, window_until date, candidates jsonb)
RETURNS integer LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
DECLARE person text:=app.actor(); parent app.records; rule app.event_series; item jsonb;
 original timestamp; anchor timestamp; ending timestamp; candidate_id uuid; candidate_key text;
 ordinal integer; n integer:=0; daygap integer; monthgap integer; saved_actor text;
 start_instant timestamptz; end_instant timestamptz; seq bigint; rec app.records;
BEGIN
 IF person IS NULL OR window_until<=window_from OR window_until-window_from>366
    OR jsonb_typeof(candidates)<>'array' OR jsonb_array_length(candidates)>1000 THEN RAISE EXCEPTION 'INVALID_EVENT_GENERATION'; END IF;
 -- Check with the actual caller's forced RLS before adopting the fixed creator
 -- context. No caller-supplied creator, title, workspace or visibility is accepted.
 SELECT * INTO parent FROM app.records WHERE id=series AND record_kind='EVENT_SERIES'
  AND trashed_at IS NULL AND deleted_at IS NULL AND quarantined_at IS NULL;
 IF NOT FOUND THEN RETURN 0; END IF;
 IF NOT EXISTS(SELECT 1 FROM app.memberships WHERE workspace_id=parent.workspace_id AND user_id=person AND status='ACTIVE' FOR SHARE) THEN RETURN 0; END IF;
 saved_actor:=current_setting('mwb.actor',true);
 PERFORM set_config('mwb.actor',parent.created_by,true);
 SELECT * INTO parent FROM app.records WHERE id=series AND record_kind='EVENT_SERIES'
  AND trashed_at IS NULL AND deleted_at IS NULL AND quarantined_at IS NULL FOR UPDATE;
 IF NOT FOUND THEN PERFORM set_config('mwb.actor',saved_actor,true); RETURN 0; END IF;
 IF parent.created_by<>person AND parent.visibility<>'WORKSPACE_MEMBERS' THEN PERFORM set_config('mwb.actor',saved_actor,true); RETURN 0; END IF;
 SELECT * INTO rule FROM app.event_series WHERE id=series;
 IF parent.row_version<>expected_version THEN RAISE EXCEPTION 'EVENT_GENERATION_VERSION_CONFLICT'; END IF;
 anchor:=rule.start_local::timestamp;
 FOR item IN SELECT * FROM jsonb_array_elements(candidates) LOOP
  IF item->>'original_start_local' IS NULL OR item->>'original_start_local'<>item->>'start_local' THEN RAISE EXCEPTION 'INVALID_EVENT_DERIVATION'; END IF;
  original:=(item->>'original_start_local')::timestamp;
  ending:=(item->>'end_local')::timestamp;
  candidate_key:=series::text||':'||(item->>'original_start_local');
  candidate_id:=substring(encode(sha256(convert_to(candidate_key,'UTF8')),'hex'),1,32)::uuid;
  IF original<anchor OR original-anchor>interval '36600 days' OR ending-original<>(rule.end_local::timestamp-anchor)
   OR original::time<>anchor::time OR original::date>=window_until OR ending::date<window_from
   OR candidate_key<>item->>'occurrence_key' THEN RAISE EXCEPTION 'INVALID_EVENT_DERIVATION'; END IF;
  IF rule.termination_before_local IS NOT NULL AND original>=rule.termination_before_local::timestamp THEN CONTINUE; END IF;
  daygap:=original::date-anchor::date;
  monthgap:=(extract(year FROM original)::integer-extract(year FROM anchor)::integer)*12+extract(month FROM original)::integer-extract(month FROM anchor)::integer;
  IF (rule.recurrence_frequency='NONE' AND original<>anchor)
   OR (rule.recurrence_frequency='DAILY' AND daygap%rule.recurrence_interval<>0)
   OR (rule.recurrence_frequency='WEEKLY' AND (((original::date-date_trunc('week',anchor)::date)/7)%rule.recurrence_interval<>0 OR NOT(extract(isodow FROM original)::integer=ANY(COALESCE(rule.recurrence_weekdays,ARRAY[extract(isodow FROM anchor)::integer])))))
   OR (rule.recurrence_frequency='MONTHLY' AND (monthgap%rule.recurrence_interval<>0 OR extract(day FROM original)<>extract(day FROM anchor)))
   OR (rule.recurrence_until IS NOT NULL AND original::date>rule.recurrence_until) THEN RAISE EXCEPTION 'INVALID_EVENT_DERIVATION'; END IF;
  IF rule.recurrence_count IS NOT NULL THEN
   SELECT count(*)::integer INTO ordinal FROM generate_series(anchor::date,original::date,interval '1 day') d
   WHERE CASE rule.recurrence_frequency
    WHEN 'DAILY' THEN (d::date-anchor::date)%rule.recurrence_interval=0
    WHEN 'WEEKLY' THEN ((d::date-date_trunc('week',anchor)::date)/7)%rule.recurrence_interval=0 AND extract(isodow FROM d)::integer=ANY(COALESCE(rule.recurrence_weekdays,ARRAY[extract(isodow FROM anchor)::integer]))
    WHEN 'MONTHLY' THEN ((extract(year FROM d)::integer-extract(year FROM anchor)::integer)*12+extract(month FROM d)::integer-extract(month FROM anchor)::integer)%rule.recurrence_interval=0 AND extract(day FROM d)=extract(day FROM anchor)
    ELSE d::date=anchor::date END;
   IF ordinal>rule.recurrence_count THEN RAISE EXCEPTION 'INVALID_EVENT_DERIVATION'; END IF;
  END IF;
  IF EXISTS(SELECT 1 FROM app.purge_tombstones WHERE record_id=candidate_id) THEN CONTINUE; END IF;
  IF EXISTS(SELECT 1 FROM app.event_occurrences WHERE series_id=series AND occurrence_key=candidate_key) THEN CONTINUE; END IF;
  IF rule.is_all_day THEN
   IF item->>'start_at' IS NOT NULL OR item->>'end_at' IS NOT NULL OR original::time<>'00:00'::time OR ending::time<>'00:00'::time THEN RAISE EXCEPTION 'INVALID_EVENT_DERIVATION'; END IF;
   start_instant:=NULL;end_instant:=NULL;
  ELSE
   start_instant:=(item->>'start_at')::timestamptz;end_instant:=(item->>'end_at')::timestamptz;
   IF start_instant IS NULL OR end_instant IS NULL OR end_instant<=start_instant
    OR start_instant AT TIME ZONE rule.timezone<>original OR end_instant AT TIME ZONE rule.timezone<>ending THEN RAISE EXCEPTION 'INVALID_EVENT_DERIVATION'; END IF;
  END IF;
  INSERT INTO app.records(id,workspace_id,created_by,title,content,visibility,sensitivity,record_kind,is_synthetic)
   VALUES(candidate_id,parent.workspace_id,parent.created_by,parent.title,parent.content,parent.visibility,parent.sensitivity,'EVENT_OCCURRENCE',parent.is_synthetic) RETURNING * INTO rec;
  INSERT INTO app.event_occurrences(id,workspace_id,series_id,occurrence_key,original_start_local,original_start_at,start_local,end_local,start_at,end_at,start_date,end_date,is_all_day,timezone,firmness,location_text,prep_minutes,travel_minutes)
   VALUES(candidate_id,parent.workspace_id,series,candidate_key,item->>'original_start_local',start_instant,item->>'start_local',item->>'end_local',start_instant,end_instant,CASE WHEN rule.is_all_day THEN original::date ELSE NULL END,CASE WHEN rule.is_all_day THEN ending::date ELSE NULL END,rule.is_all_day,rule.timezone,rule.firmness,rule.location_text,rule.prep_minutes,rule.travel_minutes);
  INSERT INTO app.record_versions(workspace_id,record_id,row_version,title,content,actor) VALUES(parent.workspace_id,candidate_id,1,parent.title,parent.content,person);
  UPDATE app.workspace_counters SET next_seq=next_seq+1 WHERE workspace_id=parent.workspace_id RETURNING next_seq INTO seq;
  INSERT INTO app.change_log(workspace_id,seq,record_id,row_version,visibility) VALUES(parent.workspace_id,seq,candidate_id,1,parent.visibility);
  INSERT INTO app.outbox(id,workspace_id,record_id,event,row_version) VALUES(gen_random_uuid(),parent.workspace_id,candidate_id,'P02_EVENT_OCCURRENCE_GENERATED',1);
  n:=n+1;
 END LOOP;
 UPDATE app.event_series SET generation_version=generation_version+CASE WHEN n>0 THEN 1 ELSE 0 END,
  generated_from=LEAST(COALESCE(generated_from,window_from),window_from),generated_until=GREATEST(COALESCE(generated_until,window_until),window_until) WHERE id=series;
 PERFORM set_config('mwb.actor',saved_actor,true);
 RETURN n;
EXCEPTION WHEN OTHERS THEN
 PERFORM set_config('mwb.actor',COALESCE(saved_actor,person,''),true);
 RAISE;
END $$;
REVOKE ALL ON FUNCTION app.materialize_event_window(uuid,integer,date,date,jsonb) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.materialize_event_window(uuid,integer,date,date,jsonb) TO mwb_app;

-- P02 busy-only projection: an active member may learn overlap with another
-- member's private HARD timed commitment in that same authorized space. No
-- identity, title, creator, workspace or private-task field leaves this function.
CREATE FUNCTION app.protected_event_busy(window_from timestamptz,window_until timestamptz)
RETURNS TABLE(start_at timestamptz,end_at timestamptz,formal_start_at timestamptz)
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
DECLARE person text:=app.actor(); permitted uuid[]; owner_id text; saved_actor text;
BEGIN
 IF person IS NULL OR window_until<=window_from OR window_until-window_from>interval '370 days' THEN RAISE EXCEPTION 'INVALID_BUSY_WINDOW'; END IF;
 SELECT array_agg(workspace_id) INTO permitted FROM app.memberships WHERE user_id=person AND status='ACTIVE';
 IF permitted IS NULL THEN RETURN; END IF;
 saved_actor:=current_setting('mwb.actor',true);
 FOR owner_id IN SELECT DISTINCT user_id FROM app.memberships WHERE workspace_id=ANY(permitted) AND status='ACTIVE' AND user_id<>person LOOP
  PERFORM set_config('mwb.actor',owner_id,true);
  RETURN QUERY SELECT e.start_at-make_interval(mins=>e.prep_minutes+e.travel_minutes),e.end_at,e.start_at
   FROM app.event_occurrences e JOIN app.records r ON r.id=e.id JOIN app.records p ON p.id=e.series_id
   WHERE e.workspace_id=ANY(permitted) AND r.created_by=owner_id AND (r.visibility='OWNER_ONLY' OR p.visibility='OWNER_ONLY')
   AND r.trashed_at IS NULL AND p.trashed_at IS NULL AND e.status='SCHEDULED' AND NOT e.retired_generation
   AND e.firmness='HARD' AND NOT e.is_all_day
   AND e.start_at-make_interval(mins=>e.prep_minutes+e.travel_minutes)<window_until AND e.end_at>window_from;
 END LOOP;
 PERFORM set_config('mwb.actor',saved_actor,true);
EXCEPTION WHEN OTHERS THEN
 PERFORM set_config('mwb.actor',COALESCE(saved_actor,person,''),true);
 RAISE;
END $$;
REVOKE ALL ON FUNCTION app.protected_event_busy(timestamptz,timestamptz) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.protected_event_busy(timestamptz,timestamptz) TO mwb_app;
