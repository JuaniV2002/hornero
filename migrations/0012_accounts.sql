-- Sign-in with a code by email (src/login.js). Expand only: new tables, nothing the code before this migration reads or writes.
-- The household's phones use the shared code and have no user.
CREATE TABLE users (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  email TEXT NOT NULL UNIQUE,           -- as normalized by emailOf
  house_id INTEGER NOT NULL REFERENCES houses (id),
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE TABLE sessions (
  token_hash TEXT PRIMARY KEY,          -- SHA-256 of the cookie's token, which is stored nowhere
  user_id INTEGER NOT NULL REFERENCES users (id),
  expires_at INTEGER NOT NULL           -- epoch ms, as every time below
);

-- The last code sent to each address; gone once used.
CREATE TABLE login_codes (
  email TEXT PRIMARY KEY,
  code_hash TEXT NOT NULL,              -- HMAC with the secret LOGIN_SECRET: a plain hash of 6 digits is reversed in a second
  tries INTEGER NOT NULL DEFAULT 0,
  expires_at INTEGER NOT NULL
);

-- How many codes were sent and tried per address and per IP. Apart from login_codes, so a new or used code does not reset it.
CREATE TABLE login_counts (
  key TEXT PRIMARY KEY,                 -- HMAC too: no IP is stored
  n INTEGER NOT NULL,
  resets_at INTEGER NOT NULL
);
