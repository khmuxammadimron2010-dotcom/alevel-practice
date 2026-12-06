-- "Personalize your website" (/admin/personalize, the Main Admin only).
--
-- site_settings: ONE row (id = 1) holding the look of the whole site as JSON (background, veil, blur, accent colour,
--   school name, welcome line, default theme, motion, corners, shadows, uploaded logo). The JSON is always cleaned by
--   clampSettings() in lib/site-settings.ts before it is written AND after it is read, so a bad value can never reach
--   a page. No row = the built-in defaults.
-- site_images: pictures the Main Admin uploaded (a background photo or a PNG logo). Only RE-ENCODED images are stored
--   (lib/site-images.ts decodes, strips metadata and re-encodes them), never the uploaded bytes themselves. They are
--   served publicly by /api/site-images/<id> (the login page shows them before anyone is logged in).
-- site_settings_audit: who changed what and when. Only a summary of the changed field NAMES / values is kept, never
--   image bytes.
CREATE TABLE site_settings (
  id          smallint PRIMARY KEY CHECK (id = 1),
  settings    jsonb NOT NULL,
  updated_at  timestamptz NOT NULL DEFAULT now(),
  updated_by  integer REFERENCES users(id) ON DELETE SET NULL
);

CREATE TABLE site_images (
  id          serial PRIMARY KEY,
  kind        text NOT NULL CHECK (kind IN ('background', 'logo')),
  mime        text NOT NULL CHECK (mime IN ('image/webp', 'image/png')),
  full_data   bytea NOT NULL,
  small_data  bytea,                       -- the phone-sized copy of a background (NULL for a logo)
  width       integer NOT NULL CHECK (width > 0),
  height      integer NOT NULL CHECK (height > 0),
  full_bytes  integer NOT NULL CHECK (full_bytes > 0),
  small_bytes integer,
  sha256      text NOT NULL,               -- of the stored full-size bytes
  created_at  timestamptz NOT NULL DEFAULT now(),
  created_by  integer REFERENCES users(id) ON DELETE SET NULL
);

CREATE TABLE site_settings_audit (
  id          serial PRIMARY KEY,
  changed_by  integer REFERENCES users(id) ON DELETE SET NULL,
  changed_at  timestamptz NOT NULL DEFAULT now(),
  action      text NOT NULL CHECK (action IN ('save', 'reset', 'upload')),
  summary     jsonb NOT NULL DEFAULT '{}'::jsonb   -- e.g. {"changed": {"accent": {"from": "logo", "to": "plum"}}}; never image bytes
);

-- The audit list on the personalize page shows the newest changes first.
CREATE INDEX site_settings_audit_changed_at_idx ON site_settings_audit (changed_at DESC);
