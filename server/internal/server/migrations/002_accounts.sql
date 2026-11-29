DROP INDEX quizzes_owner;
ALTER TABLE quizzes RENAME TO shared_quizzes;
CREATE TABLE quizzes (
  id             TEXT COLLATE NOCASE NOT NULL,
  owner_id       TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  title          TEXT NOT NULL,
  description    TEXT NOT NULL DEFAULT '',
  tags_json      TEXT NOT NULL DEFAULT '[]',
  data_json      TEXT NOT NULL,
  schema_version INTEGER NOT NULL,
  created_at     INTEGER NOT NULL,
  updated_at     INTEGER NOT NULL,
  PRIMARY KEY (owner_id, id)
);
INSERT INTO quizzes SELECT * FROM shared_quizzes;
DROP TABLE shared_quizzes;

CREATE TABLE sessions (
  token_hash TEXT PRIMARY KEY NOT NULL,
  user_id    TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  csrf_hash  TEXT NOT NULL,
  expires_at INTEGER NOT NULL
);
CREATE INDEX sessions_user ON sessions (user_id);
CREATE INDEX sessions_expiry ON sessions (expires_at);

CREATE TABLE progress (
  user_id         TEXT NOT NULL,
  quiz_id         TEXT COLLATE NOCASE NOT NULL,
  item_id         TEXT COLLATE NOCASE NOT NULL,
  fsrs_json       TEXT NOT NULL,
  last_review_at  INTEGER,
  PRIMARY KEY (user_id, quiz_id, item_id),
  FOREIGN KEY (user_id, quiz_id) REFERENCES quizzes(owner_id, id) ON DELETE CASCADE ON UPDATE CASCADE
);

CREATE TABLE review_log (
  id               INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id          TEXT NOT NULL,
  quiz_id          TEXT COLLATE NOCASE NOT NULL,
  item_id          TEXT COLLATE NOCASE NOT NULL,
  operation_id     TEXT COLLATE NOCASE NOT NULL,
  reviewed_at      INTEGER NOT NULL,
  review_json      TEXT NOT NULL,
  operation_digest TEXT NOT NULL,
  UNIQUE (user_id, quiz_id, item_id, reviewed_at),
  UNIQUE (user_id, operation_id),
  FOREIGN KEY (user_id, quiz_id) REFERENCES quizzes(owner_id, id) ON DELETE CASCADE ON UPDATE CASCADE
);

CREATE TABLE study_settings (
  user_id         TEXT PRIMARY KEY NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  time_zone       TEXT NOT NULL,
  new_limit       INTEGER,
  review_limit    INTEGER
);
