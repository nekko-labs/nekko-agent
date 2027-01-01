-- The machine in the main region that is ready to lead again, asked of a leader elsewhere (leader.ts).
alter table api_leader add column wanted text;
