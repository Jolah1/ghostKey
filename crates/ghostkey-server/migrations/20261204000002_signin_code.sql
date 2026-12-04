-- A 6-digit code sent with the sign-in link, for the app added to the
-- home screen: a link opens in the browser, not in the app. Stored only
-- as a hash bound to the link's token hash. Five tries, then it's spent.
ALTER TABLE owner_recovery_challenges ADD COLUMN code_hash TEXT;
ALTER TABLE owner_recovery_challenges ADD COLUMN code_attempts INTEGER NOT NULL DEFAULT 0;
