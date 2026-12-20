-- Where a "Send feedback" note came from, so notes can be read by feature,
-- and its structured answers, so they can be counted without reading the note.
-- source is the place in the app (feedback_sheet, next_up, automations,
-- connectors) and feature the feature it is about (todos, connector_request).
-- Both are fixed words from the app's source, never text someone typed, and
-- null for notes from before this or from an app that doesn't send them.
-- details holds only fixed words too (src/feedback.ts parseDetails): the
-- sheet's choice {"kind": "good"|"improve"}, a "Like this feature?" thumb
-- {"rating": "up"|"down"} and the ids of the boxes ticked {"reasons": [...]}.

alter table feedback
  add column source  text check (source ~ '^[a-z][a-z0-9_]{0,39}$'),
  add column feature text check (feature ~ '^[a-z][a-z0-9_]{0,39}$'),
  add column details jsonb check (details is null or jsonb_typeof(details) = 'object');

create index feedback_feature_idx on feedback (feature, received_on) where feature is not null;
