"use client";

import { useEffect, useRef, useState } from "react";
import type { RampsMode } from "@/lib/ramps/config";
import { loadRampsSdk, type RampsSdkHandle, type RampsTransactionRecord } from "@/lib/wallet/ramps";
import type { Wallet } from "./useWallet";
import { Btn, Notice, Spinner } from "./ui";

/**
 * Embeds the cash network's widget for one cash-in or cash-out.
 *
 *   wallet.rampsSession(mode) → load SDK from the server-named origin →
 *   createRamps({...}) → open. Cash-out: onSignTransaction pays from this
 *   wallet (wallet.signCashOut). Both: onTransactionCreated persists the ids
 *   (wallet.rampsRegister) so webhooks can be matched; onComplete hands the
 *   Ramps transaction id to the parent for status polling. The done screen is
 *   NOT settlement — the parent keeps polling /api/ramps/status.
 */
export function RampsWidget({ wallet, mode, amount, viewTransactionId, onCreated, onComplete, onClose }: { wallet: Wallet; mode: RampsMode; amount?: number; viewTransactionId?: string; onCreated?: (tx: RampsTransactionRecord) => void; onComplete: (tx: RampsTransactionRecord) => void; onClose: () => void }) {
  const container = useRef<HTMLDivElement>(null);
  const handle = useRef<RampsSdkHandle | null>(null);
  const createdRef = useRef<RampsTransactionRecord | null>(null);
  const [phase, setPhase] = useState<"session" | "loading" | "open" | "signing" | "error">("session");
  const [err, setErr] = useState<string | null>(null);

  useEffect(() => {
    let alive = true;
    (async () => {
      try {
        const session = await wallet.rampsSession(mode);
        if (!alive) return;
        setPhase("loading");
        await loadRampsSdk(session.sdkUrl);
        if (!alive || !container.current || !window.RampsSDK) return;
        const ramps = window.RampsSDK.createRamps({
          container: container.current,
          sessionToken: session.sessionToken,
          widgetUrl: session.widgetUrl,
          mode,
          wallet: { ...session.wallet, displayName: "Loadit" },
          ...(mode === "view" && viewTransactionId
            ? { viewTransaction: { id: viewTransactionId } }
            : { transaction: amount && amount > 0 ? { type: mode === "on-ramp" ? "on-ramp" : "off-ramp", amount, asset: "USDC" } : { type: mode === "on-ramp" ? "on-ramp" : "off-ramp" } }),
          theme: "dark",
          onTransactionCreated: (tx) => {
            createdRef.current = tx;
            void wallet.rampsRegister(tx);
            onCreated?.(tx);
          },
          onSignTransaction: async (tx) => {
            setPhase("signing");
            try {
              return await wallet.signCashOut(tx);
            } finally {
              if (alive) setPhase("open");
            }
          },
          onComplete: (tx) => {
            // Keep the record fresh (reference number, final widget status).
            void wallet.rampsRegister({ ...(createdRef.current ?? {}), ...tx, type: tx.type || createdRef.current?.type || (mode === "on-ramp" ? "cash-in" : "cash-out") });
            onComplete(tx);
          },
          onError: (e) => {
            if (!alive) return;
            setErr(e?.reason ? `The cash network reported: ${String(e.reason).replace(/_/g, " ")}` : "The cash network reported a problem.");
          },
          onClose: () => {
            if (!alive) return;
            // If a transaction exists, show its status instead of dropping it.
            if (createdRef.current) onComplete(createdRef.current);
            else onClose();
          },
        });
        handle.current = ramps;
        ramps.open();
        setPhase("open");
      } catch (e) {
        if (!alive) return;
        setErr(e instanceof Error ? e.message : "start_failed");
        setPhase("error");
      }
    })();
    return () => {
      alive = false;
      try {
        handle.current?.destroy();
      } catch {
        /* ignore */
      }
      handle.current = null;
    };
    // The session is one-shot per open; a re-render must not start a second session.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [mode, viewTransactionId]);

  return (
    <div className="grid gap-3">
      {phase !== "open" && phase !== "signing" && !err && (
        <div className="flex items-center justify-center gap-3 py-10 text-sm text-white/60">
          <Spinner /> {phase === "session" ? "Verifying your wallet…" : "Opening the cash network…"}
        </div>
      )}
      {phase === "signing" && <Notice tone="info">Signing the USDC payment on this device…</Notice>}
      {err && <Notice tone="error">{err}</Notice>}
      <div ref={container} className={`overflow-hidden rounded-3xl border border-white/10 bg-[#070A12] ${phase === "open" || phase === "signing" ? "min-h-[70vh]" : "h-0 border-0"}`} />
      {err && <Btn tone="secondary" onClick={onClose}>Back</Btn>}
    </div>
  );
}
