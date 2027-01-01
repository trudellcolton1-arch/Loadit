"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import type { RampsTxView } from "@/lib/wallet/ramps";
import type { Wallet } from "./useWallet";
import { Btn, Card, Label, Notice, Pill, Row, Spinner } from "./ui";
import { fmtUsd } from "@/lib/wallet/stellar";
import { RampsWidget } from "./RampsWidget";

/**
 * Live view of one Ramps transaction. Polls /api/ramps/status (the server
 * asks the cash network with sync=true) every 6 s until the status is
 * terminal for its kind: cash-in stops at completed; cash-out keeps going past
 * "cash ready" until it is picked up. The widget's done screen is not
 * settlement, so this view is what tells the user when the money moved.
 */
export function RampsTxStatus({ wallet, id, onDone }: { wallet: Wallet; id: string; onDone?: () => void }) {
  const [tx, setTx] = useState<RampsTxView | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [missing, setMissing] = useState(false);
  const [viewOpen, setViewOpen] = useState(false);
  const timer = useRef<number | null>(null);

  const refresh = useCallback(async () => {
    try {
      const t = await wallet.rampsStatus(id);
      if (t) {
        setTx(t);
        setErr(null);
      } else {
        setMissing(true);
      }
    } catch (e) {
      setErr(e instanceof Error ? e.message : "status_failed");
    }
  }, [wallet, id]);

  useEffect(() => {
    void refresh();
    const tick = () => {
      if (tx?.terminal || missing) return;
      timer.current = window.setTimeout(async () => {
        await refresh();
        tick();
      }, 6000);
    };
    tick();
    return () => {
      if (timer.current) window.clearTimeout(timer.current);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [id, tx?.status, missing]);

  const d = tx?.view ?? null;
  const dep = tx?.kind === "cash-in";

  if (viewOpen && tx) {
    return (
      <div className="grid gap-3">
        <RampsWidget
          wallet={wallet}
          mode="view"
          viewTransactionId={tx.id}
          onComplete={() => { setViewOpen(false); void refresh(); }}
          onClose={() => { setViewOpen(false); void refresh(); }}
        />
        <Btn tone="secondary" onClick={() => { setViewOpen(false); void refresh(); }}>Back to status</Btn>
      </div>
    );
  }

  return (
    <div className="grid gap-4">
      <Card tone={d?.tone === "good" ? "accent" : d?.tone === "warn" ? "warn" : "default"}>
        <div className="flex items-start justify-between gap-3">
          <div>
            <Label>{tx ? (dep ? "Load cash" : "Cash out") : "Transaction"}</Label>
            <h2 className="mt-1 text-xl font-semibold text-white">{d ? d.title : missing ? "Not found" : "Checking status"}</h2>
          </div>
          {tx ? <Pill tone={d!.tone === "bad" ? "bad" : d!.tone === "good" ? "good" : d!.tone === "warn" ? "warn" : "neutral"}>{tx.status.replace(/_/g, " ")}</Pill> : missing ? null : <Spinner />}
        </div>
        {d && <p className="mt-3 text-sm leading-relaxed text-white/70">{d.detail}</p>}
        {missing && <p className="mt-3 text-sm leading-relaxed text-white/70">This transaction is not linked to this wallet, or the cash network has not recorded it yet.</p>}
        {d && (
          <ol className="mt-4 grid grid-cols-4 gap-1" aria-label="Progress">
            {["Start", dep ? "Pay cash" : "Send USDC", dep ? "Confirm" : "Pickup", "Done"].map((s, i) => (
              <li key={s} className="text-center">
                <div className={`h-1 rounded-full ${i < d.step ? (d.tone === "bad" ? "bg-red-400" : "bg-rail-400") : "bg-white/10"}`} />
                <div className={`mt-1.5 text-[10px] ${i < d.step ? "text-white/80" : "text-white/35"}`}>{s}</div>
              </li>
            ))}
          </ol>
        )}
      </Card>

      {tx && (
        <Card>
          <Row k="Reference" v={tx.referenceNumber || tx.id} mono />
          {tx.referenceNumber && <Row k="Transaction ID" v={tx.id} mono />}
          {tx.amount && <Row k={dep ? "USDC to wallet" : "USDC sent"} v={`${tx.amount} USDC`} />}
          {!dep && tx.sendAmount && !tx.amount && <Row k="USDC sent" v={`${tx.sendAmount} USDC`} />}
          {tx.createdAt && <Row k="Started" v={new Date(tx.createdAt).toLocaleString()} />}
          {tx.kind === "cash-in" && tx.status === "completed" && tx.amount && <Row k="Delivered" v={fmtUsd(tx.amount).replace("$", "") + " USDC"} />}
        </Card>
      )}

      {tx?.status === "completed" && !dep && <Notice tone="good">Your reference number is live. Show it at the counter to collect your cash. This screen updates once it is picked up.</Notice>}
      {err && <Notice tone="error">{err}</Notice>}

      <div className="grid gap-2">
        {tx && !dep && tx.status !== "refunded" && tx.status !== "paid_out" && tx.status !== "failed" && tx.status !== "expired" && (
          <Btn tone="secondary" onClick={() => setViewOpen(true)}>View details / Cancel transfer</Btn>
        )}
        <Btn tone="ghost" onClick={() => void refresh()}>Refresh status</Btn>
        {onDone && <Btn tone="secondary" onClick={onDone}>{tx?.terminal ? "Done" : "Back to wallet"}</Btn>}
      </div>
    </div>
  );
}
