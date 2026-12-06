-- Test fixture: second of two valid migrations; depends on the first.

-- Up Migration
CREATE TABLE migtest_beta (
  id integer PRIMARY KEY,
  alpha_id integer NOT NULL REFERENCES migtest_alpha (id)
);

-- Down Migration
DROP TABLE migtest_beta;
