-- What the outlet said on a sales officer's visit, given at check-out in the Salesforce app:
--  - the response (outcome): order taken, already has stock, not interested, shop closed, follow up, or no order (other);
--  - a remark (notes, as before);
--  - when they expect to order next and for about how much (the future projection);
--  - any complaint the outlet raised.
-- Shown in the officer's sales summary (Salesforce > Field activity, the person's profile, and the app's Activity).
alter table sf_visit drop constraint if exists sf_visit_outcome_check;
alter table sf_visit add constraint sf_visit_outcome_check
  check (outcome in ('order', 'stock_available', 'not_interested', 'shop_closed', 'follow_up', 'no_order'));

alter table sf_visit add column if not exists next_order_on    date;
alter table sf_visit add column if not exists next_order_value numeric(12, 2) check (next_order_value is null or next_order_value >= 0);
alter table sf_visit add column if not exists complaint        text;
