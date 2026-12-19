-- Gaia D2C app: proper sign-up details, an address book, adding money to the wallet, paying subscriptions from it,
-- and Refer & Earn.
--
-- shop_customer       first / last name, date of birth and wedding anniversary (both optional), their own referral code.
--                     name stays the full name everywhere it is used today.
--                     sub_pay: how the customer's subscriptions are paid - 'autopay' (UPI Autopay packs, db/119) or
--                     'wallet' (each delivery's amount is taken from the Gaia wallet when its order is made).
-- shop_address        the customer's delivery addresses. [address] is the text printed on orders; house_no, street and
--                     landmark are how it was typed (null for an address saved before this). The default one is the same
--                     as shop_customer.address, which older app versions read and write (src/lib/shop/addresses.ts).
-- shop_wallet_topup   one attempt to add money through Easebuzz. Credited once, by one 'topup' wallet row.
-- shop_wallet_txn     new kinds: topup (Easebuzz), deposit (money taken by the office: cash, UPI, cheque - [mode], with
--                     the receipt in [note]) and order_change (a wallet-paid subscription order made smaller, bigger,
--                     paused or brought back before it left: the difference).
-- shop_referral       who brought whom. Both are paid into their wallets when the friend's first order is delivered, at
--                     the amounts promised when the friend joined.
-- shop_referral_setting  the office's amounts (Marketing > Refer & Earn). Off until switched on.
-- shop_wallet_reminder  "recharge soon" pushes sent, one per step (7, 3, 1, 0 days before) for each run-out date.

alter table shop_customer add column if not exists first_name text;
alter table shop_customer add column if not exists last_name text;
alter table shop_customer add column if not exists dob date;
alter table shop_customer add column if not exists anniversary date;
alter table shop_customer add column if not exists referral_code text;
create unique index if not exists shop_customer_referral_code_uq on shop_customer (referral_code) where referral_code is not null;
alter table shop_customer add column if not exists sub_pay text not null default 'autopay' check (sub_pay in ('autopay', 'wallet'));

create table if not exists shop_address (
  id           serial primary key,
  customer_id  integer not null references shop_customer(id) on delete cascade,
  label        text not null default 'Home',
  house_no     text,
  street       text,
  landmark     text,
  address      text not null,
  pincode      text,
  lat          double precision check (lat between -90 and 90),
  lng          double precision check (lng between -180 and 180),
  is_default   boolean not null default false,
  created_at   timestamptz not null default now(),
  updated_at   timestamptz not null default now()
);
create index if not exists shop_address_customer_ix on shop_address (customer_id);
create unique index if not exists shop_address_one_default on shop_address (customer_id) where is_default;

-- what the customer asks for on every delivery of a subscription (gate, bell, bag on the handle ...)
alter table shop_subscription add column if not exists notes text;

create table if not exists shop_wallet_topup (
  id            serial primary key,
  customer_id   integer not null references shop_customer(id),
  txnid         text not null unique,
  amount        numeric(12, 2) not null check (amount > 0),
  status        text not null default 'created',
  access_key    text,
  easepayid     text,
  mode          text,
  raw           jsonb,
  heard         jsonb not null default '{}'::jsonb,
  confirmed_by  text,
  created_at    timestamptz not null default now(),
  updated_at    timestamptz not null default now()
);
create index if not exists shop_wallet_topup_customer_ix on shop_wallet_topup (customer_id, created_at desc);

create table if not exists shop_referral_setting (
  id               boolean primary key default true check (id),
  enabled          boolean not null default false,
  referrer_amount  numeric(10, 2) not null default 50 check (referrer_amount between 0 and 5000),
  friend_amount    numeric(10, 2) not null default 50 check (friend_amount between 0 and 5000),
  min_order        numeric(10, 2) not null default 0 check (min_order between 0 and 100000),
  updated_at       timestamptz not null default now(),
  updated_by       text
);
insert into shop_referral_setting (id) values (true) on conflict do nothing;

create table if not exists shop_referral (
  id               serial primary key,
  referrer_id      integer not null references shop_customer(id) on delete cascade,
  friend_id        integer not null unique references shop_customer(id) on delete cascade,
  code             text not null,
  status           text not null default 'joined' check (status in ('joined', 'rewarded')),
  referrer_amount  numeric(10, 2) not null,
  friend_amount    numeric(10, 2) not null,
  min_order        numeric(10, 2) not null default 0,
  order_id         integer references shop_order(id),
  joined_at        timestamptz not null default now(),
  rewarded_at      timestamptz,
  check (referrer_id <> friend_id)
);
create index if not exists shop_referral_referrer_ix on shop_referral (referrer_id, joined_at desc);

alter table shop_wallet_txn add column if not exists topup_id integer references shop_wallet_topup(id);
alter table shop_wallet_txn add column if not exists referral_id integer references shop_referral(id) on delete set null;
alter table shop_wallet_txn add column if not exists mode text;
alter table shop_wallet_txn drop constraint if exists shop_wallet_txn_kind_check;
alter table shop_wallet_txn add constraint shop_wallet_txn_kind_check
  check (kind in ('opening', 'order', 'order_refund', 'complaint_refund', 'adjust', 'topup', 'deposit', 'order_change', 'referral'));
alter table shop_wallet_txn drop constraint if exists shop_wallet_txn_topup_check;
alter table shop_wallet_txn add constraint shop_wallet_txn_topup_check check (kind <> 'topup' or topup_id is not null);
-- a payment is credited once; a referral pays each side once
create unique index if not exists shop_wallet_txn_topup_once on shop_wallet_txn (topup_id) where kind = 'topup';
create unique index if not exists shop_wallet_txn_referral_once on shop_wallet_txn (referral_id, customer_id) where kind = 'referral';

create table if not exists shop_wallet_reminder (
  customer_id  integer not null references shop_customer(id) on delete cascade,
  kind         text not null check (kind in ('wallet', 'pack')),
  ends_on      date not null,
  step         integer not null,
  sent_at      timestamptz not null default now(),
  primary key (customer_id, kind, ends_on, step)
);
