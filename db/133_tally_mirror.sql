-- A copy of Tally in our database, kept in step with it, so ledgers, balances and vouchers show even when Tally is
-- closed. Filled and updated by the Tally sync (src/lib/tally/sync.ts): every minute it asks Tally whether anything
-- changed (the company's voucher / master change counters) and, if so, copies only what changed; deleted vouchers are
-- found by comparing voucher ids month by month. Only ever read from Tally (export requests); nothing is written to it.

-- the account groups (Sundry Debtors, its sub-groups ...)
create table if not exists tally_group (
  name       text primary key,
  parent     text,
  -- debit positive, as the Balance Sheet prints it
  closing    numeric(16, 2) not null default 0,
  synced_at  timestamptz not null default now()
);

-- every ledger (parties, sales, taxes, banks ...)
create table if not exists tally_ledger (
  name       text primary key,
  parent     text,
  -- debit positive: what the party owes
  opening    numeric(16, 2) not null default 0,
  closing    numeric(16, 2) not null default 0,
  gstin      text,
  phone      text,
  email      text,
  synced_at  timestamptz not null default now()
);
create index if not exists tally_ledger_parent on tally_ledger (parent);

-- every voucher (sales, receipts, credit notes, journals ...), by Tally's own id
create table if not exists tally_voucher (
  id         bigint primary key,          -- Tally MASTERID
  guid       text,
  alter_id   bigint not null default 0,   -- Tally ALTERID: grows with every change
  date       date not null,
  type       text not null,               -- voucher type name: Sales, Receipt, Credit Note ...
  number     text,
  narration  text,
  reference  text,
  synced_at  timestamptz not null default now()
);
create index if not exists tally_voucher_date on tally_voucher (date);

-- each ledger line of a voucher, the party's own line too. Amount as Tally keeps it: negative is a debit.
create table if not exists tally_voucher_entry (
  voucher_id bigint not null references tally_voucher (id) on delete cascade,
  line       int not null,
  ledger     text not null,
  amount     numeric(16, 2) not null,
  primary key (voucher_id, line)
);
create index if not exists tally_voucher_entry_ledger on tally_voucher_entry (ledger, voucher_id);

-- the items billed (invoice vouchers)
create table if not exists tally_voucher_item (
  voucher_id bigint not null references tally_voucher (id) on delete cascade,
  line       int not null,
  item       text not null,
  qty        text,
  rate       text,
  discount   numeric(8, 2) not null default 0,
  amount     numeric(16, 2) not null,
  batch      text,
  primary key (voucher_id, line)
);

-- bill-wise allocations on a ledger line (New Ref / Agst Ref ...)
create table if not exists tally_voucher_bill (
  voucher_id bigint not null references tally_voucher (id) on delete cascade,
  line       int not null,
  ledger     text not null,
  name       text not null,
  type       text,
  amount     numeric(16, 2) not null,
  primary key (voucher_id, line)
);

-- where the sync stands (one row)
create table if not exists tally_sync (
  id             int primary key default 1 check (id = 1),
  -- Tally's change counters as last copied
  alt_vch_id     bigint not null default 0,
  alt_mst_id     bigint not null default 0,
  -- the highest voucher ALTERID copied; later changes are fetched above it
  vch_alter_id   bigint not null default 0,
  -- the first copy, a week at a time from today back to the start of the books: the copy has everything dated
  -- after this day; null once it reaches the start
  backfill_to    date,
  books_from     date,
  -- deletions are found month by month, round the whole of the books: the month checked next
  check_month    date,
  masters_at     timestamptz,
  last_ok        timestamptz,
  last_change    timestamptz,
  last_error     text,
  last_error_at  timestamptz
);
insert into tally_sync (id) values (1) on conflict do nothing;
