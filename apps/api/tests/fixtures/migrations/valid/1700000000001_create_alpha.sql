-- Test fixture: first of two valid migrations.

-- Up Migration
CREATE TABLE migtest_alpha (id integer PRIMARY KEY, label text NOT NULL);

-- Down Migration
DROP TABLE migtest_alpha;
