-- A party's own statement of our account (Reliance's SAP vendor statement, "StatementOfAccount_....xlsx"), uploaded on
-- the party's Bill-wise payments tab. Only the latest upload is kept per party: each upload replaces the lines.
-- party_statement        one per party: the file, who uploaded it and when
--   party                 the party's ledger name without year (ledgerBase), e.g. 'reliance retail limited'
-- party_statement_line   every line of the file as it is
--   bill_fy, bill_no      our bill the line is against (its financial year '26-27' and number), from REFERENCE and
--                         DOCDATE; null for lines that aren't against one bill (payments, TDS, clearing)
--   amount                as in the file: negative is what they owe us, positive what they took off
--   status                DD: ALREADY_CLEARED, OVER_DUE, DUE_LATER, DUE_TODAY
create table if not exists party_statement (
  party        text primary key,
  file_name    text not null,
  lines        int not null,
  uploaded_by  text not null,
  uploaded_at  timestamptz not null default now()
);

create table if not exists party_statement_line (
  party          text not null references party_statement (party) on delete cascade,
  line           int not null,
  doc_type       text not null,
  type_name      text,
  reference      text,
  bill_fy        text,
  bill_no        text,
  doc_date       date,
  doc_no         text,
  po_no          text,
  amount         numeric(14, 2) not null,
  due_date       date,
  status         text,
  clearing_doc   text,
  clearing_date  date,
  utr            text,
  text           text,
  posting_date   date,
  invoice_ref    text,
  primary key (party, line)
);
create index if not exists party_statement_line_bill on party_statement_line (party, bill_fy, bill_no);
