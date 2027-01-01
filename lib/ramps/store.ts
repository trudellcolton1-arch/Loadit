/**
 * MONEYGRAM RAMPS — transaction + webhook event store.
 *
 * Two implementations behind one interface, same pattern as lib/rail/store.ts:
 *   MemoryRampsStore — default when RAIL_DATABASE_URL is unset (tests, local
 *                      dev). Per warm instance; lost on restart.
 *   PgRampsStore     — Neon over HTTPS through lib/railDb.ts (RAIL_DATABASE_URL,
 *                      the write role). Schema: db/migrations/002_ramps.sql,
 *                      applied with `npm run rail:migrate`.
 *
 * A webhook must be stored durably before the handler answers 200, and
 * duplicates (same id + status + sub_statuses) must be recognised across
 * instances, so production needs the Postgres store. With the memory store the
 * webhook route still works but dedupe only holds per instance; the handler
 * reports `durable: false` so this is visible.
 */
import type { RailSql } from "../railDb";
import { defaultRailSql, railConfigured } from "../railDb";
import type { RampsKind } from "./status";

/** How Loadit's own cash-in confirmation went (the certification gate decides). */
export type LoaditConfirmation = "none" | "gated" | "confirmed";

export interface RampsTransactionRecord {
  /** Ramps transaction id (from onTransactionCreated / RAMPS_TRANSACTION_CREATED). */
  rampsTxId: string;
  /** MoneyGram transaction id — the webhook correlation key. Null until known. */
  mgiTxId: string | null;
  /** The wallet (G…) the session was created for; ownership was proven by Loadit. */
  walletAddress: string;
  kind: RampsKind;
  /** Last Ramps API status (authoritative vocabulary). */
  status: string;
  /** ISO time of the last status we trusted (sync poll or creation). */
  lastStatusAt: string;
  /** Last raw webhook status (any vocabulary), informational only. */
  lastWebhookStatus: string | null;
  lastWebhookAt: string | null;
  referenceNumber: string | null;
  amount: string | null;
  env: "sandbox" | "production";
  loaditConfirmation: LoaditConfirmation;
  createdAt: string;
  updatedAt: string;
}

export interface RampsWebhookEventRecord {
  dedupeKey: string;
  mgiTxId: string;
  status: string;
  subStatuses: string[];
  /** Unix seconds from the signature header. */
  signedAt: number;
  receivedAt: string;
  rawBody: string;
}

export interface RampsStore {
  readonly durable: boolean;
  upsertTransaction(rec: RampsTransactionRecord): Promise<void>;
  getTransaction(rampsTxId: string): Promise<RampsTransactionRecord | null>;
  findByMgiTxId(mgiTxId: string): Promise<RampsTransactionRecord | null>;
  listByWallet(walletAddress: string, limit?: number): Promise<RampsTransactionRecord[]>;
  /** Insert-or-ignore on dedupeKey. Returns whether the key was already present. */
  recordWebhookEvent(ev: RampsWebhookEventRecord): Promise<{ duplicate: boolean }>;
  /** Test/inspect helper. */
  listWebhookEvents(mgiTxId?: string): Promise<RampsWebhookEventRecord[]>;
}

function clone<T>(v: T): T {
  return structuredClone(v);
}

export class MemoryRampsStore implements RampsStore {
  readonly durable = false;
  private readonly txs = new Map<string, RampsTransactionRecord>();
  private readonly events = new Map<string, RampsWebhookEventRecord>();

  async upsertTransaction(rec: RampsTransactionRecord): Promise<void> {
    this.txs.set(rec.rampsTxId, clone(rec));
  }
  async getTransaction(rampsTxId: string): Promise<RampsTransactionRecord | null> {
    const r = this.txs.get(rampsTxId);
    return r ? clone(r) : null;
  }
  async findByMgiTxId(mgiTxId: string): Promise<RampsTransactionRecord | null> {
    for (const r of this.txs.values()) if (r.mgiTxId === mgiTxId) return clone(r);
    return null;
  }
  async listByWallet(walletAddress: string, limit = 100): Promise<RampsTransactionRecord[]> {
    return [...this.txs.values()]
      .filter((r) => r.walletAddress === walletAddress)
      .sort((a, b) => b.createdAt.localeCompare(a.createdAt))
      .slice(0, limit)
      .map(clone);
  }
  async recordWebhookEvent(ev: RampsWebhookEventRecord): Promise<{ duplicate: boolean }> {
    if (this.events.has(ev.dedupeKey)) return { duplicate: true };
    this.events.set(ev.dedupeKey, clone(ev));
    return { duplicate: false };
  }
  async listWebhookEvents(mgiTxId?: string): Promise<RampsWebhookEventRecord[]> {
    const all = [...this.events.values()].map(clone);
    return mgiTxId ? all.filter((e) => e.mgiTxId === mgiTxId) : all;
  }
}

interface TxRow {
  ramps_tx_id: string;
  mgi_tx_id: string | null;
  wallet_address: string;
  kind: RampsKind;
  status: string;
  last_status_at: string;
  last_webhook_status: string | null;
  last_webhook_at: string | null;
  reference_number: string | null;
  amount: string | null;
  env: "sandbox" | "production";
  loadit_confirmation: LoaditConfirmation;
  created_at: string;
  updated_at: string;
}

interface EventRow {
  dedupe_key: string;
  mgi_tx_id: string;
  status: string;
  sub_statuses: string[] | string;
  signed_at: number | string;
  received_at: string;
  raw_body: string;
}

function iso(v: string | Date): string {
  return typeof v === "string" ? v : v.toISOString();
}

function rowToRecord(r: TxRow): RampsTransactionRecord {
  return {
    rampsTxId: r.ramps_tx_id,
    mgiTxId: r.mgi_tx_id,
    walletAddress: r.wallet_address,
    kind: r.kind,
    status: r.status,
    lastStatusAt: iso(r.last_status_at),
    lastWebhookStatus: r.last_webhook_status,
    lastWebhookAt: r.last_webhook_at ? iso(r.last_webhook_at) : null,
    referenceNumber: r.reference_number,
    amount: r.amount,
    env: r.env,
    loaditConfirmation: r.loadit_confirmation,
    createdAt: iso(r.created_at),
    updatedAt: iso(r.updated_at),
  };
}

export class PgRampsStore implements RampsStore {
  readonly durable = true;
  constructor(private readonly sql: RailSql = defaultRailSql) {}

  async upsertTransaction(rec: RampsTransactionRecord): Promise<void> {
    await this.sql.query(
      `insert into ramps_transaction
         (ramps_tx_id, mgi_tx_id, wallet_address, kind, status, last_status_at, last_webhook_status,
          last_webhook_at, reference_number, amount, env, loadit_confirmation, created_at, updated_at)
       values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, now())
       on conflict (ramps_tx_id) do update set
         mgi_tx_id = coalesce(excluded.mgi_tx_id, ramps_transaction.mgi_tx_id),
         status = excluded.status,
         last_status_at = excluded.last_status_at,
         last_webhook_status = excluded.last_webhook_status,
         last_webhook_at = excluded.last_webhook_at,
         reference_number = coalesce(excluded.reference_number, ramps_transaction.reference_number),
         amount = coalesce(excluded.amount, ramps_transaction.amount),
         loadit_confirmation = excluded.loadit_confirmation,
         updated_at = now()`,
      [
        rec.rampsTxId,
        rec.mgiTxId,
        rec.walletAddress,
        rec.kind,
        rec.status,
        rec.lastStatusAt,
        rec.lastWebhookStatus,
        rec.lastWebhookAt,
        rec.referenceNumber,
        rec.amount,
        rec.env,
        rec.loaditConfirmation,
        rec.createdAt,
      ]
    );
  }

  async getTransaction(rampsTxId: string): Promise<RampsTransactionRecord | null> {
    const rows = await this.sql.query<TxRow>(`select * from ramps_transaction where ramps_tx_id = $1`, [rampsTxId]);
    return rows.length ? rowToRecord(rows[0]) : null;
  }

  async findByMgiTxId(mgiTxId: string): Promise<RampsTransactionRecord | null> {
    const rows = await this.sql.query<TxRow>(`select * from ramps_transaction where mgi_tx_id = $1 limit 1`, [mgiTxId]);
    return rows.length ? rowToRecord(rows[0]) : null;
  }

  async listByWallet(walletAddress: string, limit = 100): Promise<RampsTransactionRecord[]> {
    const rows = await this.sql.query<TxRow>(
      `select * from ramps_transaction where wallet_address = $1 order by created_at desc limit $2`,
      [walletAddress, limit]
    );
    return rows.map(rowToRecord);
  }

  async recordWebhookEvent(ev: RampsWebhookEventRecord): Promise<{ duplicate: boolean }> {
    const rows = await this.sql.query<{ dedupe_key: string }>(
      `insert into ramps_webhook_event (dedupe_key, mgi_tx_id, status, sub_statuses, signed_at, received_at, raw_body)
       values ($1, $2, $3, $4::jsonb, $5, $6, $7)
       on conflict (dedupe_key) do nothing
       returning dedupe_key`,
      [ev.dedupeKey, ev.mgiTxId, ev.status, JSON.stringify(ev.subStatuses), ev.signedAt, ev.receivedAt, ev.rawBody]
    );
    return { duplicate: rows.length === 0 };
  }

  async listWebhookEvents(mgiTxId?: string): Promise<RampsWebhookEventRecord[]> {
    const rows = await this.sql.query<EventRow>(
      mgiTxId
        ? `select * from ramps_webhook_event where mgi_tx_id = $1 order by received_at`
        : `select * from ramps_webhook_event order by received_at`,
      mgiTxId ? [mgiTxId] : []
    );
    return rows.map((r) => ({
      dedupeKey: r.dedupe_key,
      mgiTxId: r.mgi_tx_id,
      status: r.status,
      subStatuses: typeof r.sub_statuses === "string" ? (JSON.parse(r.sub_statuses) as string[]) : r.sub_statuses,
      signedAt: Number(r.signed_at),
      receivedAt: iso(r.received_at),
      rawBody: r.raw_body,
    }));
  }
}

let singleton: RampsStore | null = null;

/** Process-wide store: Postgres when RAIL_DATABASE_URL is set, memory otherwise. */
export function defaultRampsStore(): RampsStore {
  if (!singleton) singleton = railConfigured() ? new PgRampsStore() : new MemoryRampsStore();
  return singleton;
}

/** Tests only. */
export function resetRampsStoreForTests(): void {
  singleton = null;
}
