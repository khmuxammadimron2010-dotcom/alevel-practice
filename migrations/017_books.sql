-- Books (PDFs) for students and teachers.
--
-- books: one row per book. A book is EITHER a Google Drive file (source 'drive': only the Drive file id is stored, never the
--   address) OR an uploaded PDF (source 'upload': storage_key = a random unguessable name in file storage; never shown to
--   anyone and never derived from the title or a user). The CHECK ties the source to the right columns.
-- book_classes: for visibility 'classes', which classes may read the book.
-- book_covers: the optional cover picture, ONLY re-encoded bytes (WebP, at most 400 px wide, no metadata).
-- books_audit: who added / changed / hid / deleted what. The summary holds field names and values, never file data.
CREATE TABLE books (
  id            serial PRIMARY KEY,
  title         text NOT NULL CHECK (char_length(title) BETWEEN 1 AND 160),
  subject_id    integer REFERENCES subjects(id) ON DELETE SET NULL,
  level         text CHECK (level IN ('AS', 'A2', 'both')),
  description   text NOT NULL DEFAULT '' CHECK (char_length(description) <= 600),
  source        text NOT NULL CHECK (source IN ('drive', 'upload')),
  drive_file_id text CHECK (drive_file_id ~ '^[A-Za-z0-9_-]{10,100}$'),
  storage_key   text UNIQUE CHECK (storage_key ~ '^[a-f0-9]{32,64}$'),
  file_size     bigint CHECK (file_size > 0),
  original_name text,
  visibility    text NOT NULL DEFAULT 'students' CHECK (visibility IN ('students', 'classes', 'teachers')),
  allow_download boolean NOT NULL DEFAULT false,
  hidden        boolean NOT NULL DEFAULT false,
  sort_order    integer NOT NULL DEFAULT 0,
  created_by    integer REFERENCES users(id) ON DELETE SET NULL,
  created_at    timestamptz NOT NULL DEFAULT now(),
  updated_at    timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT books_source_columns CHECK (
    (source = 'drive'  AND drive_file_id IS NOT NULL AND storage_key IS NULL) OR
    (source = 'upload' AND storage_key IS NOT NULL AND drive_file_id IS NULL AND file_size IS NOT NULL)
  )
);
CREATE INDEX books_list_idx ON books (hidden, subject_id, sort_order);
CREATE INDEX books_created_by_idx ON books (created_by);

CREATE TABLE book_classes (
  book_id  integer NOT NULL REFERENCES books(id) ON DELETE CASCADE,
  class_id integer NOT NULL REFERENCES classes(id) ON DELETE CASCADE,
  PRIMARY KEY (book_id, class_id)
);
CREATE INDEX book_classes_class_idx ON book_classes (class_id, book_id);

CREATE TABLE book_covers (
  book_id    integer PRIMARY KEY REFERENCES books(id) ON DELETE CASCADE,
  data       bytea NOT NULL,
  mime       text NOT NULL DEFAULT 'image/webp' CHECK (mime = 'image/webp'),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE books_audit (
  id         serial PRIMARY KEY,
  book_id    integer,  -- no foreign key: the row must outlive a deleted book
  changed_by integer REFERENCES users(id) ON DELETE SET NULL,
  changed_at timestamptz NOT NULL DEFAULT now(),
  action     text NOT NULL CHECK (action IN ('add', 'edit', 'hide', 'unhide', 'delete', 'reorder', 'upload')),
  summary    jsonb NOT NULL DEFAULT '{}'::jsonb
);
CREATE INDEX books_audit_book_idx ON books_audit (book_id, changed_at DESC);
