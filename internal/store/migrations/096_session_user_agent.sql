-- A session keeps the browser's user agent from sign-in, which Settings names the device by.
ALTER TABLE sessions ADD COLUMN user_agent TEXT NOT NULL DEFAULT '';
