-- Autosave ordering. Each save from the test page carries an increasing number (a client
-- counter based on the clock). The database keeps the number of the LAST save it accepted and
-- ignores any save that is older. On a bad school network a slow, "lost" request can arrive
-- after a newer one; without this it could overwrite the student's newer answer with an old one.
ALTER TABLE answers ADD COLUMN save_seq bigint NOT NULL DEFAULT 0;
