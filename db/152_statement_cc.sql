-- Outstanding statements are copied to the party's sales contact and that person's reporting manager (the sales head),
-- when they have an email. The log keeps who was copied (comma separated; in test mode, who would have been).
alter table os_email_log add column if not exists cc_recipients text not null default '';
