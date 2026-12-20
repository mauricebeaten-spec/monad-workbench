-- Keep the actual caller's membership grant stable throughout the narrow
-- busy-only projection, including each creator-context query. Forward fix;
-- applied 009 remains immutable.
CREATE OR REPLACE FUNCTION app.protected_event_busy(window_from timestamptz,window_until timestamptz)
RETURNS TABLE(start_at timestamptz,end_at timestamptz,formal_start_at timestamptz)
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
DECLARE person text:=app.actor(); permitted uuid[]; owner_id text; saved_actor text;
BEGIN
 IF person IS NULL OR window_until<=window_from OR window_until-window_from>interval '370 days' THEN RAISE EXCEPTION 'INVALID_BUSY_WINDOW'; END IF;
 IF NOT EXISTS(SELECT 1 FROM authn."user" WHERE id=person AND quarantined_at IS NULL) THEN RETURN; END IF;
 SELECT array_agg(allowed.workspace_id) INTO permitted FROM (
  SELECT workspace_id FROM app.memberships WHERE user_id=person AND status='ACTIVE' FOR SHARE
 ) allowed;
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
