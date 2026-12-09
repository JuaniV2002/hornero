-- Avisos (docs/design-features.md 3.3, 4, 6): one row per phone that turned them on, plus the house's hour for the idea of the day.
CREATE TABLE push_subs (
  endpoint TEXT PRIMARY KEY,    -- the push service URL of the phone (https)
  p256dh TEXT NOT NULL,         -- the phone's keys for aes128gcm, base64url
  auth TEXT NOT NULL,
  daily INTEGER NOT NULL DEFAULT 1, -- 1: this phone gets the idea of the day
  created_at INTEGER NOT NULL   -- ms
);
CREATE TABLE settings (
  name TEXT PRIMARY KEY,        -- 'daily_hour': Argentine hour (6 to 21) of the idea-of-the-day push, 9 when missing
  value TEXT NOT NULL
);
-- The idea-of-the-day push goes out once: the run that sets pushed_at (ms) sends it.
ALTER TABLE daily ADD COLUMN pushed_at INTEGER;
