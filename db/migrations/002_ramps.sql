-- MoneyGram Ramps (widget + API keys): transaction records and webhook dedupe.
--
-- ramps_transaction  one row per Ramps transaction the wallet started. ramps_tx_id
--                    comes from onTransactionCreated; mgi_tx_id is MoneyGram's id
--                    and the webhook correlation key. wallet_address is the G…
--                    address whose ownership Loadit verified before the session.
-- ramps_webhook_event one row per distinct webhook (id + status + sub_statuses).
--                    Stored BEFORE the handler answers 200 so a redelivery is
--                    recognised and a failed store makes MoneyGram retry (503).
--
-- Apply with: npm run rail:migrate  (requires RAIL_DATABASE_URL, the write role).

create table if not exists ramps_transaction (
  ramps_tx_id text primary key,
  mgi_tx_id text,
  wallet_address text not null,
  kind text not null check (kind in ('cash-in', 'cash-out')),
  status text not null,
  last_status_at timestamptz not null,
  last_webhook_status text,
  last_webhook_at timestamptz,
  reference_number text,
  amount text,
  env text not null check (env in ('sandbox', 'production')),
  loadit_confirmation text not null default 'none' check (loadit_confirmation in ('none', 'gated', 'confirmed')),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create unique index if not exists ramps_transaction_mgi_idx on ramps_transaction (mgi_tx_id) where mgi_tx_id is not null;
create index if not exists ramps_transaction_wallet_idx on ramps_transaction (wallet_address, created_at desc);

create table if not exists ramps_webhook_event (
  dedupe_key text primary key,
  mgi_tx_id text not null,
  status text not null,
  sub_statuses jsonb not null default '[]'::jsonb,
  signed_at bigint not null,
  received_at timestamptz not null default now(),
  raw_body text not null
);

create index if not exists ramps_webhook_event_mgi_idx on ramps_webhook_event (mgi_tx_id, received_at);
