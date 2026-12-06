-- Test fixture: a valid migration that must be rolled back because the next one fails.

-- Up Migration
CREATE TABLE migtest_gamma (id integer PRIMARY KEY);

-- Down Migration
DROP TABLE migtest_gamma;
