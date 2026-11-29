CREATE TABLE ai_settings (
  owner_id       TEXT PRIMARY KEY COLLATE NOCASE REFERENCES users(id) ON DELETE CASCADE,
  base_url       TEXT NOT NULL,
  origin         TEXT NOT NULL,
  model          TEXT NOT NULL,
  send_images    INTEGER NOT NULL CHECK (send_images IN (0, 1)),
  key_ciphertext BLOB
);
