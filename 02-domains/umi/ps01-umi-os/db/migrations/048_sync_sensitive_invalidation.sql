-- Server-only observation identities invalidate online sensitive views without
-- placing sensitive IDs, titles or bodies into the offline sync payload.
ALTER TABLE app.sync_known_records ADD COLUMN cache_exposed boolean NOT NULL DEFAULT true;
