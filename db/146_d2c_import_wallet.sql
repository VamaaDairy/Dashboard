-- D2C customers imported from the old delivery system, and the Gaia wallet.
--
-- Imported accounts (scripts/import-d2c-customers.ts) have no PIN: the customer claims the account in the Gaia app with
-- "Create account" - the SMS code proves the number is theirs, they choose a PIN, and they get the account with its
-- details. Until then the account cannot be signed into with a PIN.
--   email, area, society, city, alt_phone      contact details from the old system
--   legacy_id                                  the old system's customer id
--   imported_at                                when it came in (null for accounts made in the app)
--   legacy                                     everything else the old system knew (status, subscription status, delivery
--                                              boy, time slot, payment mode, totals, dates, location ...), kept as a record
--   blocked                                    blocked in the old system (or by the office): cannot sign in or claim
--
-- The wallet: every rupee in or out is one shop_wallet_txn row; shop_customer.wallet_balance is the running total,
-- changed only in the same transaction as the row (src/lib/shop/wallet.ts), with balance_after on every row.
--   opening           the balance carried over from the old system (may be negative: money owed)
--   order             paid an order from the wallet (negative)
--   order_refund      a wallet-paid order was cancelled: the money back (once per order)
--   complaint_refund  a complaint refunded to the wallet (CN Management)
--   adjust            added or deducted by the office, with a reason

alter table shop_customer alter column pin_hash drop not null;
alter table shop_customer add column if not exists email text;
alter table shop_customer add column if not exists area text;
alter table shop_customer add column if not exists society text;
alter table shop_customer add column if not exists city text;
alter table shop_customer add column if not exists alt_phone text;
alter table shop_customer add column if not exists legacy_id text;
alter table shop_customer add column if not exists imported_at timestamptz;
alter table shop_customer add column if not exists legacy jsonb;
alter table shop_customer add column if not exists blocked boolean not null default false;
alter table shop_customer add column if not exists wallet_balance numeric(12, 2) not null default 0;
create unique index if not exists shop_customer_legacy_id_uq on shop_customer (legacy_id) where legacy_id is not null;

create table if not exists shop_wallet_txn (
  id            serial primary key,
  customer_id   integer not null references shop_customer(id),
  amount        numeric(12, 2) not null check (amount <> 0),
  balance_after numeric(12, 2) not null,
  kind          text not null check (kind in ('opening', 'order', 'order_refund', 'complaint_refund', 'adjust')),
  order_id      integer references shop_order(id),
  complaint_id  uuid references cn_complaint(id),
  note          text,
  by_name       text,
  created_at    timestamptz not null default now(),
  check ((kind in ('order', 'order_refund') and order_id is not null) or kind not in ('order', 'order_refund')),
  check (kind <> 'complaint_refund' or complaint_id is not null)
);
create index if not exists shop_wallet_txn_customer_ix on shop_wallet_txn (customer_id, created_at desc);
-- an order is paid from the wallet once and refunded once; a complaint is refunded once; one opening balance each
create unique index if not exists shop_wallet_txn_order_once on shop_wallet_txn (order_id, kind) where kind in ('order', 'order_refund');
create unique index if not exists shop_wallet_txn_complaint_once on shop_wallet_txn (complaint_id) where kind = 'complaint_refund';
create unique index if not exists shop_wallet_txn_opening_once on shop_wallet_txn (customer_id) where kind = 'opening';

alter table shop_order drop constraint shop_order_payment_method_check;
alter table shop_order add constraint shop_order_payment_method_check check (payment_method in ('cod', 'online', 'autopay', 'prepaid', 'wallet'));
