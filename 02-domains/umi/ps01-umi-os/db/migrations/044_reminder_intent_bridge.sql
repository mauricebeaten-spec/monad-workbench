-- Upgrade explicit P02 intent; no business time is changed or inferred.
ALTER TABLE app.reminder_rules ADD COLUMN legacy_intent boolean NOT NULL DEFAULT false;
CREATE UNIQUE INDEX reminder_one_legacy_intent ON app.reminder_rules(user_id,source_id) WHERE legacy_intent;
CREATE FUNCTION app.reminder_import_intent() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
DECLARE owner_id text;
BEGIN
 IF TG_OP='UPDATE' AND NEW.reminder_at IS NOT DISTINCT FROM OLD.reminder_at THEN RETURN NEW;END IF;
 SELECT created_by INTO owner_id FROM app.records WHERE id=NEW.id AND workspace_id=NEW.workspace_id;
 IF owner_id IS NULL THEN RETURN NEW;END IF;
 IF NEW.reminder_at IS NULL THEN
  UPDATE app.reminder_rules SET enabled=false,row_version=row_version+1 WHERE source_id=NEW.id AND user_id=owner_id AND legacy_intent;
 ELSE
  INSERT INTO app.reminder_rules(id,user_id,workspace_id,source_id,anchor,absolute_at,legacy_intent)
  VALUES(gen_random_uuid(),owner_id,NEW.workspace_id,NEW.id,'ABSOLUTE',NEW.reminder_at,true)
  ON CONFLICT(user_id,source_id) WHERE legacy_intent DO UPDATE SET absolute_at=EXCLUDED.absolute_at,enabled=true,row_version=reminder_rules.row_version+1;
 END IF;
 RETURN NEW;
END $$;
REVOKE ALL ON FUNCTION app.reminder_import_intent() FROM PUBLIC;
CREATE TRIGGER reminder_task_intent AFTER INSERT OR UPDATE OF reminder_at ON app.tasks FOR EACH ROW EXECUTE FUNCTION app.reminder_import_intent();
CREATE TRIGGER reminder_event_intent AFTER INSERT OR UPDATE OF reminder_at ON app.event_series FOR EACH ROW EXECUTE FUNCTION app.reminder_import_intent();
