-- The answers someone gave in the app's setup (#4621), so signing in on a new
-- computer skips the questions: name, uses, theme and the two switches. Only
-- the fields SETUP_FIELDS in account-management.ts allows. Deleted with the user.
alter table users add column if not exists setup_answers jsonb;
