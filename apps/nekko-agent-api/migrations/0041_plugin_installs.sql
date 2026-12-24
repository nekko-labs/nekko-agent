-- How many times each plugin in Nekko's catalog was installed (#4931).
-- A total per plugin and nothing about who: no account, device, address or time.
create table plugin_install_counts (
  plugin_id  text primary key,
  installs   bigint not null default 0
);
-- The random id an app makes for one install, only so that a retry isn't counted
-- twice. It names neither the plugin nor the app, and goes after 7 days.
create table plugin_install_receipts (
  receipt_id  uuid primary key,
  created_on  date not null default current_date
);
create index plugin_install_receipts_created on plugin_install_receipts (created_on);
