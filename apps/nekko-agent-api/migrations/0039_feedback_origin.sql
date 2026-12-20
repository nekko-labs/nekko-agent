-- Where a "Send feedback" note came from, so notes can be read by feature.
-- source is the place in the app (feedback_sheet, next_up, automations,
-- connectors) and feature the feature it is about (todos, connector_request).
-- Both are fixed words from the app's source, never text someone typed, and
-- null for notes from before this or from an app that doesn't send them.

alter table feedback
  add column source  text check (source ~ '^[a-z][a-z0-9_]{0,39}$'),
  add column feature text check (feature ~ '^[a-z][a-z0-9_]{0,39}$');

create index feedback_feature_idx on feedback (feature, received_on) where feature is not null;
