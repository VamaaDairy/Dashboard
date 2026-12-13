-- Vacation / whole-day skips are kept per customer as well, so a subscription started (or resumed) later skips
-- those days too (src/lib/shop/subscriptions.ts setWholeDay, applyVacation).
create table if not exists shop_vacation_day (
  customer_id int  not null references shop_customer(id) on delete cascade,
  day         date not null,
  primary key (customer_id, day)
);
