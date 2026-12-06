-- Student / teacher logos (avatars), controlled by the Main Admin (/admin/personalize).
--
-- users.avatar_version: epoch-milliseconds of the user's personal picture; NULL = no picture. Listing queries select ONLY
--   this small number (never the bytes), and it doubles as the ?v= cache-buster of the picture address.
-- user_avatars: the personal picture itself, ONLY re-encoded bytes (256x256 WebP, all metadata dropped). One row per user.
--   Deleting a user deletes the picture. Pictures are served only to logged-in people allowed to see them
--   (app/api/avatars/user/[id]), never publicly.
-- site_images.kind also allows 'student_logo' and 'teacher_logo' (the Main Admin's uploaded logo for a whole role).
-- site_settings_audit.action also allows the new avatar actions (the summary never holds image bytes).
ALTER TABLE users ADD COLUMN avatar_version bigint;

CREATE TABLE user_avatars (
  user_id     integer PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
  data        bytea NOT NULL,
  mime        text NOT NULL DEFAULT 'image/webp' CHECK (mime = 'image/webp'),
  updated_at  timestamptz NOT NULL DEFAULT now()
);

-- The CHECK constraints from migration 015 were created without names, so look them up by what they check.
DO $$
DECLARE c record;
BEGIN
  FOR c IN
    SELECT conrelid::regclass AS tbl, conname
      FROM pg_constraint
     WHERE contype = 'c'
       AND ((conrelid = 'site_images'::regclass AND pg_get_constraintdef(oid) LIKE '%kind%')
         OR (conrelid = 'site_settings_audit'::regclass AND pg_get_constraintdef(oid) LIKE '%action%'))
  LOOP
    EXECUTE format('ALTER TABLE %s DROP CONSTRAINT %I', c.tbl, c.conname);
  END LOOP;
END $$;

ALTER TABLE site_images ADD CONSTRAINT site_images_kind_check
  CHECK (kind IN ('background', 'logo', 'student_logo', 'teacher_logo'));

ALTER TABLE site_settings_audit ADD CONSTRAINT site_settings_audit_action_check
  CHECK (action IN ('save', 'reset', 'upload', 'avatar-add', 'avatar-remove', 'avatar-switches', 'role-logo'));
