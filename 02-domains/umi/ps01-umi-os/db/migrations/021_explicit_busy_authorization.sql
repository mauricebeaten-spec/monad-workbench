-- P02.1 clarification: membership is NOT an independent private free/busy grant.
-- No free/busy-only authorization product exists. Keep the compatibility
-- function fail-closed without reading or materializing any private row.
CREATE OR REPLACE FUNCTION app.protected_event_busy(window_from timestamptz,window_until timestamptz)
RETURNS TABLE(start_at timestamptz,end_at timestamptz,formal_start_at timestamptz)
LANGUAGE sql STABLE SECURITY INVOKER SET search_path=pg_catalog AS $$
 SELECT NULL::timestamptz,NULL::timestamptz,NULL::timestamptz WHERE false
$$;
REVOKE ALL ON FUNCTION app.protected_event_busy(timestamptz,timestamptz) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.protected_event_busy(timestamptz,timestamptz) TO mwb_app;
COMMENT ON FUNCTION app.protected_event_busy(timestamptz,timestamptz) IS
 'P02.1: no busy-only grants implemented; other users PRIVATE events are excluded, even for workspace members/Owners.';
