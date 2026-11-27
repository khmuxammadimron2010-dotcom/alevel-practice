-- Classes: every student belongs to one class (chosen when they register).
-- The admin creates the classes; students tick one on the register page.

CREATE TABLE classes (
  id         integer GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  name       text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);
-- "Year 12A" and "year 12a" count as the same name.
CREATE UNIQUE INDEX classes_name_lower_idx ON classes (lower(name));

ALTER TABLE users ADD COLUMN class_id integer REFERENCES classes(id);
-- Class pages ("all students of class X") look students up by class.
CREATE INDEX users_class_idx ON users (class_id);

-- Every student must have a class (the admin does not need one).
-- NOT VALID = enforced for new/changed rows, but does not fail on any student
-- rows that already existed before classes were introduced.
ALTER TABLE users ADD CONSTRAINT users_student_has_class
  CHECK (role <> 'student' OR class_id IS NOT NULL) NOT VALID;
