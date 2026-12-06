-- Test fixture: fails on purpose (the referenced table does not exist).

-- Up Migration
CREATE TABLE migtest_broken (id integer REFERENCES migtest_table_that_does_not_exist (id));

-- Down Migration
DROP TABLE migtest_broken;
