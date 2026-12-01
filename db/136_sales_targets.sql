-- Monthly sales targets (₹) the office gives each person in the sales team. Achieved = their distributors' orders
-- in the month (placed by the officer or by the distributor itself); retailer orders are tracked apart and do not count.
create table if not exists sf_target (
  staff_uid  uuid not null references fp_staff (uid) on delete cascade,
  month      date not null check (extract(day from month) = 1),
  value      numeric(14, 2) not null check (value >= 0),
  set_by     text not null,
  set_at     timestamptz not null default now(),
  primary key (staff_uid, month)
);

-- every change to a target: who, when, old -> new
create table if not exists sf_target_log (
  id         bigserial primary key,
  staff_uid  uuid not null references fp_staff (uid) on delete cascade,
  month      date not null,
  old_value  numeric(14, 2),
  new_value  numeric(14, 2),
  actor      text not null,
  at         timestamptz not null default now()
);
create index if not exists sf_target_log_staff on sf_target_log (staff_uid, month);
