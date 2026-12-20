-- Space administrators can see only the access decisions applicable to their space.
-- Session indexes, names, business content and invitation material never enter this log.
CREATE TABLE app.permission_audit (
    id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    workspace_id uuid NOT NULL REFERENCES app.workspaces(id),
    actor_id text NOT NULL REFERENCES authn."user"(id),
    target_user_id text REFERENCES authn."user"(id),
    target_device_id uuid,
    action text NOT NULL CHECK(action IN ('INVITE_CREATED','INVITE_ACCEPTED','MEMBERSHIP_LEFT','MEMBERSHIP_REVOKED','DEVICE_REVOKED')),
    created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
    CHECK ((action='DEVICE_REVOKED')=(target_device_id IS NOT NULL)),
    CHECK ((action='INVITE_CREATED')=(target_user_id IS NULL))
);
CREATE INDEX permission_audit_space ON app.permission_audit(workspace_id,id DESC);
ALTER TABLE app.permission_audit ENABLE ROW LEVEL SECURITY;
CREATE POLICY permission_audit_owner ON app.permission_audit FOR SELECT TO mwb_app USING(app.space_owner(workspace_id));
GRANT SELECT ON app.permission_audit TO mwb_app;
CREATE FUNCTION app.reject_permission_audit_change() RETURNS trigger
LANGUAGE plpgsql SET search_path=pg_catalog AS $$
BEGIN
    RAISE EXCEPTION 'PERMISSION_AUDIT_APPEND_ONLY';
END $$;
REVOKE ALL ON FUNCTION app.reject_permission_audit_change() FROM PUBLIC;
CREATE TRIGGER permission_audit_immutable BEFORE UPDATE OR DELETE OR TRUNCATE ON app.permission_audit
FOR EACH STATEMENT EXECUTE FUNCTION app.reject_permission_audit_change();

-- Only the removed person's floor moves. Other recipients can still accept
-- their earlier unused invitations. Pre-migration invitations are generation
-- zero, so an already revoked legacy member also needs a newly issued one.
ALTER TABLE app.workspaces ADD COLUMN invitation_generation bigint NOT NULL DEFAULT 1 CHECK(invitation_generation>=1);
ALTER TABLE app.memberships ADD COLUMN invitation_floor bigint NOT NULL DEFAULT 1 CHECK(invitation_floor>=1);
ALTER TABLE app.invites ADD COLUMN issue_generation bigint NOT NULL DEFAULT 0 CHECK(issue_generation>=0);
CREATE FUNCTION app.stamp_workspace_invite() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
BEGIN
    RAISE EXCEPTION 'INVITE_INVALID';
END $$;
REVOKE ALL ON FUNCTION app.stamp_workspace_invite() FROM PUBLIC;
CREATE TRIGGER stamp_workspace_invite BEFORE INSERT ON app.invites FOR EACH ROW EXECUTE FUNCTION app.stamp_workspace_invite();

CREATE FUNCTION app.audit_workspace_invite() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
BEGIN
    IF TG_OP='INSERT' THEN
        INSERT INTO app.permission_audit(workspace_id,actor_id,action) VALUES(NEW.workspace_id,NEW.created_by,'INVITE_CREATED');
    ELSIF OLD.accepted_at IS NULL AND NEW.accepted_at IS NOT NULL THEN
        INSERT INTO app.permission_audit(workspace_id,actor_id,target_user_id,action)
            VALUES(NEW.workspace_id,NEW.accepted_by,NEW.accepted_by,'INVITE_ACCEPTED');
    END IF;
    RETURN NULL;
END $$;
REVOKE ALL ON FUNCTION app.audit_workspace_invite() FROM PUBLIC;
CREATE TRIGGER audit_workspace_invite AFTER INSERT OR UPDATE OF accepted_at ON app.invites
FOR EACH ROW EXECUTE FUNCTION app.audit_workspace_invite();
REVOKE INSERT,UPDATE ON app.invites FROM mwb_app;
GRANT INSERT(id,workspace_id,token_hash,created_by,expires_at) ON app.invites TO mwb_app;

-- A global installation has no workspace at registration. Learn only from an
-- authorized device that actually synchronized or received a reminder in a space.
CREATE TABLE app.permission_device_uses (
    workspace_id uuid NOT NULL, user_id text NOT NULL, device_id uuid NOT NULL REFERENCES app.devices(id),
    platform text NOT NULL CHECK(platform IN ('WEB','ANDROID')), revoked_at timestamptz,
    PRIMARY KEY(workspace_id,device_id),
    FOREIGN KEY(workspace_id,user_id) REFERENCES app.memberships(workspace_id,user_id)
);
CREATE INDEX permission_device_uses_person ON app.permission_device_uses(user_id,device_id);
ALTER TABLE app.permission_device_uses ENABLE ROW LEVEL SECURITY;
-- Private keyed session bindings retain bindings replaced by a later sign-in.
-- Only a verified device revocation may access the affected installation's indexes.
CREATE TABLE app.permission_device_bindings (
    device_id uuid NOT NULL REFERENCES app.devices(id), binding text NOT NULL,
    PRIMARY KEY(device_id,binding)
);
ALTER TABLE app.permission_device_bindings ENABLE ROW LEVEL SECURITY;
-- Prior installations kept only the last browser session binding. A default
-- applied to existing rows, then removed, distinguishes them without firing
-- business-update or recovery triggers.
ALTER TABLE app.devices ADD COLUMN legacy_binding_cutoff timestamptz DEFAULT statement_timestamp();
ALTER TABLE app.devices ALTER COLUMN legacy_binding_cutoff DROP DEFAULT;

CREATE FUNCTION app.track_permission_device_use() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
DECLARE space uuid; device app.devices;
BEGIN
    IF NEW.user_id IS DISTINCT FROM app.actor() THEN RETURN NULL; END IF;
    IF TG_TABLE_NAME='reminder_deliveries' THEN
        SELECT workspace_id INTO space FROM app.reminder_occurrences WHERE id=NEW.occurrence_id AND user_id=NEW.user_id;
    ELSE
        space:=NEW.workspace_id;
    END IF;
    IF space IS NULL OR NOT EXISTS(SELECT FROM app.memberships WHERE workspace_id=space AND user_id=NEW.user_id AND status='ACTIVE' FOR SHARE) THEN
        RAISE EXCEPTION 'DEVICE_SCOPE_UNAVAILABLE' USING ERRCODE='42501';
    END IF;
    SELECT * INTO device FROM app.devices WHERE id=NEW.device_id AND user_id=NEW.user_id AND revoked_at IS NULL FOR SHARE;
    IF NOT FOUND THEN RAISE EXCEPTION 'DEVICE_SCOPE_UNAVAILABLE' USING ERRCODE='42501'; END IF;
    INSERT INTO app.permission_device_uses(workspace_id,user_id,device_id,platform)
        VALUES(space,device.user_id,device.id,device.platform) ON CONFLICT DO NOTHING;
    RETURN NULL;
END $$;
REVOKE ALL ON FUNCTION app.track_permission_device_use() FROM PUBLIC;
CREATE TRIGGER permission_device_snapshot AFTER INSERT ON app.sync_snapshots FOR EACH ROW EXECUTE FUNCTION app.track_permission_device_use();
CREATE TRIGGER permission_device_push AFTER INSERT ON app.sync_receipts FOR EACH ROW EXECUTE FUNCTION app.track_permission_device_use();
CREATE TRIGGER permission_device_reminder AFTER INSERT ON app.reminder_deliveries FOR EACH ROW EXECUTE FUNCTION app.track_permission_device_use();

CREATE FUNCTION app.track_permission_device_binding() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
BEGIN
    IF NEW.session_binding IS NOT NULL THEN
        INSERT INTO app.permission_device_bindings VALUES(NEW.id,NEW.session_binding) ON CONFLICT DO NOTHING;
    END IF;
    IF TG_OP='UPDATE' AND OLD.revoked_at IS DISTINCT FROM NEW.revoked_at THEN
        UPDATE app.permission_device_uses SET revoked_at=NEW.revoked_at WHERE device_id=NEW.id;
    END IF;
    RETURN NULL;
END $$;
REVOKE ALL ON FUNCTION app.track_permission_device_binding() FROM PUBLIC;
CREATE TRIGGER permission_device_binding AFTER INSERT OR UPDATE OF session_binding,revoked_at ON app.devices
FOR EACH ROW EXECUTE FUNCTION app.track_permission_device_binding();

-- Backfill evidence from protocol metadata only, under each original actor's RLS.
DO $migration$
DECLARE person text; saved text:=current_setting('mwb.actor',true);
BEGIN
    FOR person IN SELECT id FROM authn."user" LOOP
        PERFORM set_config('mwb.actor',person,true);
        INSERT INTO app.permission_device_bindings
            SELECT id,session_binding FROM app.devices WHERE user_id=person AND session_binding IS NOT NULL ON CONFLICT DO NOTHING;
        INSERT INTO app.permission_device_uses(workspace_id,user_id,device_id,platform,revoked_at)
        SELECT u.workspace_id,person,d.id,d.platform,d.revoked_at
        FROM (
            SELECT workspace_id,device_id FROM app.sync_snapshots WHERE user_id=person
            UNION SELECT workspace_id,device_id FROM app.sync_cursors WHERE user_id=person
            UNION SELECT workspace_id,device_id FROM app.sync_known_records WHERE user_id=person
            UNION SELECT workspace_id,device_id FROM app.sync_receipts WHERE user_id=person
            UNION SELECT o.workspace_id,dv.device_id FROM app.reminder_deliveries dv JOIN app.reminder_occurrences o
                ON o.id=dv.occurrence_id AND o.user_id=dv.user_id WHERE dv.user_id=person
        ) u JOIN app.devices d ON d.id=u.device_id AND d.user_id=person
        JOIN app.memberships m ON m.workspace_id=u.workspace_id AND m.user_id=person ON CONFLICT DO NOTHING;
    END LOOP;
    PERFORM set_config('mwb.actor',COALESCE(saved,''),true);
END $migration$;

CREATE FUNCTION app.permission_member_devices(space uuid)
RETURNS TABLE(id uuid,user_id text,platform text,status text,base_version integer,offline_cleanup text)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog AS $$
    SELECT u.device_id,u.user_id,u.platform,CASE WHEN u.revoked_at IS NULL THEN 'ACTIVE' ELSE 'REVOKED' END,
        CASE WHEN u.revoked_at IS NULL THEN 1 ELSE 2 END,
        CASE WHEN u.revoked_at IS NOT NULL THEN 'ON_RECONNECT' END
    FROM app.permission_device_uses u JOIN app.memberships m ON m.workspace_id=u.workspace_id AND m.user_id=u.user_id
    WHERE app.space_owner(space) AND u.workspace_id=space AND m.status='ACTIVE' AND m.role='MEMBER'
      AND NOT EXISTS(SELECT FROM app.memberships other WHERE other.user_id=u.user_id AND other.workspace_id<>space AND other.status='ACTIVE')
      AND NOT EXISTS(SELECT FROM app.permission_device_uses other WHERE other.device_id=u.device_id AND other.workspace_id<>space)
    ORDER BY u.user_id,u.device_id
$$;
REVOKE ALL ON FUNCTION app.permission_member_devices(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.permission_member_devices(uuid) TO mwb_app;

-- The business assignment stays with its last confirmed person until an actual
-- handoff. The workspace owner receives a review assignment for every affected
-- item, retaining the original responsible person and the exact membership epoch.
CREATE TABLE app.permission_responsibility_fallbacks (
    workspace_id uuid NOT NULL, original_user_id text NOT NULL, auth_epoch integer NOT NULL,
    object_id uuid NOT NULL, object_kind text NOT NULL, fallback_owner_id text NOT NULL REFERENCES authn."user"(id),
    resolved_at timestamptz,
    PRIMARY KEY(workspace_id,original_user_id,auth_epoch,object_id),
    FOREIGN KEY(workspace_id,original_user_id) REFERENCES app.memberships(workspace_id,user_id),
    FOREIGN KEY(workspace_id,object_id) REFERENCES app.records(workspace_id,id) ON DELETE CASCADE
);
-- Keep the existing exact purge dependency registry in sync with this one new
-- composite FK. Discard the derived review when the source is permanently erased.
DO $migration$
DECLARE definition text:=pg_get_functiondef('app.assert_purge_dependencies()'::regprocedure);
    anchor text:=$edge$('app.records','app.export_reference_approvals',ARRAY['workspace_id','record_id'],ARRAY['workspace_id','id'],'c')$edge$;
    extra text:=$edge$('app.records','app.permission_responsibility_fallbacks',ARRAY['workspace_id','object_id'],ARRAY['workspace_id','id'],'c')$edge$;
BEGIN
    IF length(definition)-length(replace(definition,anchor,''))<>length(anchor)
       OR position('app.permission_responsibility_fallbacks' IN definition)<>0 THEN
        RAISE EXCEPTION 'PERMISSION_PURGE_REGISTRY_SHAPE_CHANGED';
    END IF;
    EXECUTE replace(definition,anchor,anchor||','||chr(10)||'   '||extra);
END $migration$;
ALTER TABLE app.permission_responsibility_fallbacks ENABLE ROW LEVEL SECURITY;
CREATE POLICY permission_fallback_owner ON app.permission_responsibility_fallbacks FOR SELECT TO mwb_app
    USING(app.space_owner(workspace_id) AND EXISTS(SELECT FROM app.records r WHERE r.workspace_id=permission_responsibility_fallbacks.workspace_id
        AND r.id=object_id AND r.deleted_at IS NULL AND r.trashed_at IS NULL AND r.quarantined_at IS NULL));
GRANT SELECT ON app.permission_responsibility_fallbacks TO mwb_app;
CREATE FUNCTION app.resolve_permission_responsibility() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
DECLARE source_id uuid:=NEW.id; previous_user text:=OLD.responsible_user_id; current_user_id text:=NEW.responsible_user_id;
BEGIN
    IF previous_user IS NOT NULL AND previous_user IS DISTINCT FROM current_user_id THEN
        UPDATE app.permission_responsibility_fallbacks SET resolved_at=clock_timestamp()
            WHERE workspace_id=NEW.workspace_id AND object_id=source_id AND original_user_id=previous_user AND resolved_at IS NULL;
    END IF;
    RETURN NULL;
END $$;
REVOKE ALL ON FUNCTION app.resolve_permission_responsibility() FROM PUBLIC;
CREATE TRIGGER resolve_finance_review AFTER UPDATE OF responsible_user_id ON app.finance_items
    FOR EACH ROW EXECUTE FUNCTION app.resolve_permission_responsibility();
CREATE VIEW app.permission_current_responsibilities WITH (security_invoker=true) AS
    SELECT r.workspace_id,r.id AS object_id,r.record_kind AS object_kind,r.created_by,
        f.responsible_user_id AS responsible_user_id
    FROM app.records r
    JOIN app.finance_items f ON (f.workspace_id,f.id)=(r.workspace_id,r.id)
    WHERE r.record_kind='FINANCE_ITEM'
      AND r.trashed_at IS NULL AND r.deleted_at IS NULL AND r.quarantined_at IS NULL;
GRANT SELECT ON app.permission_current_responsibilities TO mwb_app;
CREATE FUNCTION app.permission_responsibility_reviews(space uuid, person text) RETURNS jsonb
LANGUAGE sql STABLE SECURITY INVOKER SET search_path=pg_catalog AS $$
    SELECT COALESCE(jsonb_agg(jsonb_build_object('object_id',v.object_id,'object_kind',v.object_kind,
        'original_responsible_user_id',person,'fallback_owner_id',v.fallback_owner_id,'status','OWNER_REVIEW_REQUIRED')
        ORDER BY v.object_kind,v.object_id),'[]'::jsonb)
    FROM (
        SELECT DISTINCT ON (q.object_id) q.object_id,q.object_kind,q.fallback_owner_id
        FROM app.permission_responsibility_fallbacks q JOIN app.permission_current_responsibilities r
            ON (r.workspace_id,r.object_id,r.responsible_user_id)=(q.workspace_id,q.object_id,q.original_user_id)
        WHERE app.space_owner(space) AND q.workspace_id=space AND q.original_user_id=person AND q.resolved_at IS NULL
        ORDER BY q.object_id,q.auth_epoch DESC
    ) v
$$;
REVOKE ALL ON FUNCTION app.permission_responsibility_reviews(uuid,text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.permission_responsibility_reviews(uuid,text) TO mwb_app;

-- A pending handoff may not become valid again when its recipient is re-invited.
-- Keep the original assignment and publish the cancellation through the ordinary
-- version, change-log and outbox chain. Record the actual revoking actor.
CREATE FUNCTION app.route_departing_responsibilities(space uuid, person text, epoch integer, reviewer text)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
DECLARE initiator text:=app.actor(); creator text;
BEGIN
    FOR creator IN SELECT user_id FROM app.memberships WHERE workspace_id=space AND status='ACTIVE' ORDER BY user_id LOOP
        PERFORM set_config('mwb.actor',creator,true);
        INSERT INTO app.permission_responsibility_fallbacks(workspace_id,original_user_id,auth_epoch,object_id,object_kind,fallback_owner_id)
            SELECT space,person,epoch,object_id,object_kind,reviewer FROM app.permission_current_responsibilities
            WHERE workspace_id=space AND created_by=creator AND responsible_user_id=person ON CONFLICT DO NOTHING;
    END LOOP;
    PERFORM set_config('mwb.actor',initiator,true);
END $$;
REVOKE ALL ON FUNCTION app.route_departing_responsibilities(uuid,text,integer,text) FROM PUBLIC;

CREATE FUNCTION app.block_permission_exports(space uuid, person text, include_completed boolean)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
BEGIN
    UPDATE app.data_exports SET status='BLOCKED',failure_code='AUTHORIZATION_REVOKED',failure_stage='VERIFY',
        row_version=row_version+1,finished_at=clock_timestamp()
    WHERE owner_id=person AND (space IS NULL OR space=ANY(workspace_ids))
      AND (status IN ('QUEUED','RUNNING') OR (include_completed AND status='COMPLETED'));
END $$;
REVOKE ALL ON FUNCTION app.block_permission_exports(uuid,text,boolean) FROM PUBLIC;

-- Serializes re-invitation and administrative retirement for a single principal.
-- The original one-use handoff and role semantics also apply to existing members.
CREATE OR REPLACE FUNCTION app.accept_invite(hash text, expected_workspace uuid) RETURNS uuid
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
DECLARE item app.invites; person text:=app.actor(); previous app.memberships;
BEGIN
    IF person IS NULL THEN RAISE EXCEPTION 'INVITE_INVALID'; END IF;
    PERFORM pg_advisory_xact_lock(hashtextextended('mwb.permission.person/'||person,0));
    PERFORM pg_advisory_xact_lock_shared(app.export_scope_key(expected_workspace));
    -- The workspace row orders issuance, acceptance and retirement. Within it,
    -- lock a single invitation before the recipient's membership.
    RAISE EXCEPTION 'INVITE_INVALID';
END $$;

-- For an authenticated end user a workspace removal invalidates the old login
-- generation. A fresh login still has access to the actor's other active spaces.
CREATE FUNCTION app.retire_permission_membership(space uuid, person text, expected integer, self_leave boolean)
RETURNS text LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
DECLARE initiator text:=app.actor(); member_row app.memberships; reviewer text; installation record; decision text; next_floor bigint;
BEGIN
    IF initiator IS NULL OR person IS NULL THEN RETURN 'FORBIDDEN'; END IF;
    IF self_leave THEN
        RETURN 'FORBIDDEN';
    ELSIF NOT app.space_owner(space) THEN RETURN 'NOT_FOUND'; END IF;
    PERFORM pg_advisory_xact_lock(hashtextextended('mwb.permission.person/'||person,0));
    PERFORM pg_advisory_xact_lock_shared(app.export_scope_key(space));
    PERFORM id FROM app.workspaces WHERE id=space FOR UPDATE;
    -- Synchronization holds its device before its membership. Acquire eligible
    -- installation locks in that same order so a concurrent snapshot can finish.
    IF EXISTS(SELECT FROM app.memberships WHERE workspace_id=space AND user_id=person AND role='MEMBER' AND status='ACTIVE')
       AND NOT EXISTS(SELECT FROM app.memberships WHERE user_id=person AND workspace_id<>space AND status='ACTIVE') THEN
        PERFORM set_config('mwb.actor',person,true);
        PERFORM d.id FROM app.devices d JOIN app.permission_device_uses u ON u.device_id=d.id
            WHERE u.workspace_id=space AND u.user_id=person AND d.user_id=person AND d.revoked_at IS NULL
              AND NOT EXISTS(SELECT FROM app.permission_device_uses other WHERE other.device_id=d.id AND other.workspace_id<>space)
            ORDER BY d.id FOR UPDATE OF d;
        PERFORM set_config('mwb.actor',initiator,true);
    END IF;
    SELECT * INTO member_row FROM app.memberships WHERE workspace_id=space AND user_id=person FOR UPDATE;
    IF NOT FOUND OR member_row.role<>'MEMBER' OR member_row.status<>'ACTIVE' THEN
        RETURN CASE WHEN self_leave THEN 'FORBIDDEN' ELSE 'NOT_FOUND' END;
    END IF;
    IF expected IS NOT NULL AND expected<>member_row.auth_epoch THEN RETURN 'VERSION_CONFLICT'; END IF;
    SELECT owner_id INTO STRICT reviewer FROM app.workspaces WHERE id=space;
    UPDATE app.workspaces SET invitation_generation=invitation_generation+1 WHERE id=space
        RETURNING invitation_generation INTO STRICT next_floor;
    PERFORM app.route_departing_responsibilities(space,person,member_row.auth_epoch+1,reviewer);

    -- Forced RLS continues to evaluate the particular affected account. Every
    -- operation below is fixed and checked before switching the transaction actor.
    PERFORM set_config('mwb.actor',person,true);
    IF NOT EXISTS(SELECT FROM app.memberships WHERE user_id=person AND workspace_id<>space AND status='ACTIVE') THEN
        FOR installation IN SELECT d.id FROM app.devices d JOIN app.permission_device_uses u ON u.device_id=d.id
            WHERE u.workspace_id=space AND u.user_id=person AND d.user_id=person AND d.revoked_at IS NULL
              AND NOT EXISTS(SELECT FROM app.permission_device_uses other WHERE other.device_id=d.id AND other.workspace_id<>space)
            ORDER BY d.id FOR UPDATE OF d LOOP
            UPDATE app.devices SET revoked_at=clock_timestamp(),updated_at=clock_timestamp(),trusted_s2_titles=false WHERE id=installation.id;
            INSERT INTO app.permission_audit(workspace_id,actor_id,target_user_id,target_device_id,action)
                VALUES(space,initiator,person,installation.id,'DEVICE_REVOKED');
        END LOOP;
    END IF;
    UPDATE app.memberships SET status='REVOKED',auth_epoch=auth_epoch+1,invitation_floor=next_floor WHERE workspace_id=space AND user_id=person;
    DELETE FROM authn."session" WHERE "userId"=person;
    DELETE FROM app.native_sessions WHERE user_id=person;
    DELETE FROM app.native_auth_grants WHERE user_id=person;
    UPDATE authn.account SET "refreshToken"=NULL,"refreshTokenExpiresAt"=NULL,"accessToken"=NULL,
        "accessTokenExpiresAt"=NULL,"idToken"=NULL,"updatedAt"=clock_timestamp()
        WHERE "userId"=person AND ("refreshToken" IS NOT NULL OR "accessToken" IS NOT NULL OR "idToken" IS NOT NULL);
    DELETE FROM app.sync_snapshots WHERE workspace_id=space AND user_id=person;
    DELETE FROM app.sync_cursors WHERE workspace_id=space AND user_id=person;
    DELETE FROM app.sync_known_records WHERE workspace_id=space AND user_id=person;
    UPDATE app.reminder_rules SET enabled=false,resolved_at=NULL,schedule_version=schedule_version+1,
        row_version=row_version+1,updated_at=clock_timestamp() WHERE workspace_id=space AND user_id=person AND enabled;
    UPDATE app.reminder_occurrences SET status='CANCELLED',due_at=NULL
        WHERE workspace_id=space AND user_id=person AND status IN ('DESIRED','QUEUED');
    DELETE FROM app.reminder_deliveries d USING app.reminder_occurrences o WHERE o.id=d.occurrence_id AND
        o.workspace_id=space AND o.user_id=person AND d.user_id=person;
    PERFORM app.block_permission_exports(space,person,true);
    DELETE FROM app.data_export_inputs WHERE owner_id=person AND workspace_id=space;
    PERFORM set_config('mwb.actor',initiator,true);
    decision:=CASE WHEN self_leave THEN 'MEMBERSHIP_LEFT' ELSE 'MEMBERSHIP_REVOKED' END;
    INSERT INTO app.permission_audit(workspace_id,actor_id,target_user_id,action) VALUES(space,initiator,person,decision);
    INSERT INTO authn.audit_events(actor,action,object_id) VALUES(initiator,decision,person);
    RETURN 'REVOKED';
END $$;
REVOKE ALL ON FUNCTION app.retire_permission_membership(uuid,text,integer,boolean) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.retire_permission_membership(uuid,text,integer,boolean) TO mwb_app;
REVOKE UPDATE(status,auth_epoch) ON app.memberships FROM mwb_app;

CREATE FUNCTION app.retire_permission_device(space uuid, target uuid, expected integer)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
DECLARE initiator text:=app.actor(); person text; device app.devices; managed record; bindings text[];
    peer_bindings text[]; peer_native_sessions text[];
BEGIN
    IF initiator IS NULL THEN RETURN jsonb_build_object('error','FORBIDDEN'); END IF;
    IF space IS NULL THEN
        person:=initiator;
    ELSE
        IF NOT app.space_owner(space) THEN RETURN jsonb_build_object('error','FORBIDDEN'); END IF;
        SELECT u.user_id INTO person FROM app.permission_member_devices(space) u WHERE u.id=target;
        IF NOT FOUND THEN RETURN jsonb_build_object('error','NOT_FOUND'); END IF;
    END IF;
    PERFORM pg_advisory_xact_lock(hashtextextended('mwb.permission.person/'||person,0));
    IF space IS NOT NULL THEN
        PERFORM pg_advisory_xact_lock_shared(app.export_scope_key(space));
        SELECT * INTO managed FROM app.permission_member_devices(space) u WHERE u.id=target;
        IF NOT FOUND OR managed.user_id<>person THEN RETURN jsonb_build_object('error','NOT_FOUND'); END IF;
    END IF;
    PERFORM set_config('mwb.actor',person,true);
    SELECT * INTO device FROM app.devices WHERE id=target AND user_id=person FOR UPDATE;
    IF NOT FOUND OR (device.revoked_at IS NULL AND expected IS NOT NULL AND expected<>1) THEN
        PERFORM set_config('mwb.actor',initiator,true);
        RETURN jsonb_build_object('error',CASE WHEN device.id IS NULL THEN 'NOT_FOUND' ELSE 'VERSION_CONFLICT' END);
    END IF;
    IF device.revoked_at IS NOT NULL THEN
        PERFORM set_config('mwb.actor',initiator,true);
        RETURN jsonb_build_object('changed',false);
    END IF;
    UPDATE app.devices SET revoked_at=clock_timestamp(),updated_at=clock_timestamp(),trusted_s2_titles=false WHERE id=target;
    DELETE FROM authn."session" s USING app.native_sessions n
        WHERE n.device_id=target AND n.user_id=person AND s.id=n.session_id AND s."userId"=person;
    DELETE FROM app.native_sessions WHERE device_id=target AND user_id=person;
    DELETE FROM app.native_auth_grants WHERE user_id=person AND installation_id=device.installation_id;
    DELETE FROM app.sync_snapshots WHERE device_id=target AND user_id=person;
    DELETE FROM app.sync_cursors WHERE device_id=target AND user_id=person;
    DELETE FROM app.sync_known_records WHERE device_id=target AND user_id=person;
    DELETE FROM app.reminder_deliveries WHERE device_id=target AND user_id=person;
    PERFORM app.block_permission_exports(space,person,false);
    SELECT COALESCE(array_agg(binding),ARRAY[]::text[]) INTO bindings FROM app.permission_device_bindings WHERE device_id=target;
    IF device.legacy_binding_cutoff IS NOT NULL THEN
        SELECT array_agg(b.binding) INTO peer_bindings FROM app.permission_device_bindings b JOIN app.devices d ON d.id=b.device_id
            WHERE d.user_id=person AND d.id<>target AND d.revoked_at IS NULL;
        SELECT array_agg(n.session_id) INTO peer_native_sessions FROM app.native_sessions n JOIN app.devices d ON d.id=n.device_id
            WHERE n.user_id=person AND d.user_id=person AND d.id<>target AND d.revoked_at IS NULL;
    END IF;
    PERFORM set_config('mwb.actor',initiator,true);
    INSERT INTO authn.audit_events(actor,action,object_id) VALUES(initiator,'DEVICE_REVOKED',target::text);
    INSERT INTO app.permission_audit(workspace_id,actor_id,target_user_id,target_device_id,action)
        SELECT u.workspace_id,initiator,person,target,'DEVICE_REVOKED' FROM app.permission_device_uses u
        WHERE u.device_id=target AND u.user_id=person AND
            (u.workspace_id=space OR (space IS NULL AND (app.space_owner(u.workspace_id) OR (
                EXISTS(SELECT FROM app.memberships m WHERE m.workspace_id=u.workspace_id AND m.user_id=person AND m.status='ACTIVE' AND m.role='MEMBER')
                AND NOT EXISTS(SELECT FROM app.memberships m WHERE m.workspace_id<>u.workspace_id AND m.user_id=person AND m.status='ACTIVE')
                AND NOT EXISTS(SELECT FROM app.permission_device_uses other WHERE other.device_id=target AND other.workspace_id<>u.workspace_id)))));
    -- Only HMAC indexes reach the server's transaction. It removes matching web
    -- sessions with the same secret used by device registration before commit.
    RETURN jsonb_build_object('changed',true,'user_id',person,'bindings',bindings,'legacy_cutoff',device.legacy_binding_cutoff,
        'peer_bindings',COALESCE(peer_bindings,ARRAY[]::text[]),'peer_native_sessions',COALESCE(peer_native_sessions,ARRAY[]::text[]));
END $$;
REVOKE ALL ON FUNCTION app.retire_permission_device(uuid,uuid,integer) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.retire_permission_device(uuid,uuid,integer) TO mwb_app;
REVOKE UPDATE, DELETE ON app.devices FROM mwb_app;
GRANT UPDATE(session_binding,last_seen_at,last_sync_at,updated_at,os_name,os_version,browser_or_webview,
    app_build,notification_permission,trusted_s2_titles,capabilities_json) ON app.devices TO mwb_app;
