-- Subject and topic names are unique IGNORING upper/lower case:
-- "Physics" and "physics" are the same subject. (The original UNIQUE constraints in
-- 002_content.sql only caught exact matches.) The old constraints stay; these are extra.

CREATE UNIQUE INDEX subjects_name_lower_idx ON subjects (lower(name));

-- Within one subject, "Motion" and "motion" are the same topic.
CREATE UNIQUE INDEX topics_subject_name_lower_idx ON topics (subject_id, lower(name));
