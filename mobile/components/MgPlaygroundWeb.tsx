import { useCallback, useMemo, useRef, useState } from "react";
import { View, Text, TouchableOpacity, ActivityIndicator, StyleSheet, Image } from "react-native";
import { WebView, type WebViewMessageEvent } from "react-native-webview";
import { SafeAreaView } from "react-native-safe-area-context";
import { useTheme, type Theme } from "@/lib/theme";
import { registerRampsPracticeTx, signRampsPracticeCashOut, type RampsPracticeSession } from "@/lib/api";

/**
 * Cash network PLAYGROUND (Ramps widget, sandbox cluster, testnet). Not live cash.
 *
 * The widget runs in a WebView; host and widget exchange { type, payload }:
 *   RAMPS_READY → RAMPS_CONFIG → RAMPS_CHECK_BALANCE/RAMPS_BALANCE_RESULT
 *   → RAMPS_TRANSACTION_CREATED → (cash-out) RAMPS_SIGN_TRANSACTION/RAMPS_SIGN_SUCCESS|ERROR
 *   → RAMPS_TRANSACTION_COMPLETE → RAMPS_CLOSE
 * The session comes from the owner-gated practice route; signing for the
 * server-held practice wallet happens on the server (testnet only). The
 * secret API key never reaches the app.
 */

interface RampsMsg {
  type: string;
  payload?: Record<string, unknown>;
}

export function MgPlaygroundWeb({ session, token, onCreated, onDone }: { session: RampsPracticeSession; token?: string; onCreated?: (id: string) => void; onDone: () => void }) {
  const { theme: t } = useTheme();
  const styles = useMemo(() => makeStyles(t), [t]);
  const webRef = useRef<WebView>(null);
  const [webErr, setWebErr] = useState<string | null>(null);
  const [note, setNote] = useState<string>("Loading the sandbox widget…");
  const widgetOrigin = session.widgetOrigin || (session.widgetUrl ? new URL(session.widgetUrl).origin : "");

  const post = useCallback((type: string, payload?: Record<string, unknown>) => {
    const json = JSON.stringify(payload ? { type, payload } : { type });
    const encoded = btoa(unescape(encodeURIComponent(json)));
    // The injected script must end with `true;` or the WebView ignores it.
    webRef.current?.injectJavaScript(`(function(){var d=JSON.parse(decodeURIComponent(escape(atob('${encoded}'))));window.dispatchEvent(new MessageEvent('message',{data:d}));})();true;`);
  }, []);

  const usdcBalance = useCallback(async (): Promise<string> => {
    if (!session.horizon || !session.account || !session.usdcIssuer) return "0";
    try {
      const res = await fetch(`${session.horizon}/accounts/${session.account}`);
      if (!res.ok) return "0";
      const a = (await res.json()) as { balances: { asset_code?: string; asset_issuer?: string; balance: string }[] };
      return a.balances.find((b) => b.asset_code === "USDC" && b.asset_issuer === session.usdcIssuer)?.balance ?? "0";
    } catch {
      return "0";
    }
  }, [session.horizon, session.account, session.usdcIssuer]);

  const onMessage = useCallback(
    async (event: WebViewMessageEvent) => {
      if (widgetOrigin && !event.nativeEvent.url.startsWith(widgetOrigin)) return;
      let msg: RampsMsg;
      try {
        msg = JSON.parse(event.nativeEvent.data) as RampsMsg;
      } catch {
        return;
      }
      const p = msg.payload ?? {};
      switch (msg.type) {
        case "RAMPS_READY":
          post("RAMPS_CONFIG", {
            sessionToken: session.sessionToken,
            wallet: session.wallet,
            transaction: { type: session.mode ?? "on-ramp" },
            ...(session.apiBase ? { devConfig: { mockMode: false, apiBaseUrl: session.apiBase } } : {}),
          });
          setNote("Sandbox widget ready — test money only.");
          break;
        case "RAMPS_CHECK_BALANCE": {
          const balance = await usdcBalance();
          const amount = Number(p.amount ?? 0);
          post("RAMPS_BALANCE_RESULT", { balance, sufficient: Number(balance) >= amount, asset: "USDC" });
          break;
        }
        case "RAMPS_TRANSACTION_CREATED": {
          const id = String(p.id ?? "");
          if (id) {
            onCreated?.(id);
            void registerRampsPracticeTx({ id, mgiTransactionId: typeof p.mgiTransactionId === "string" ? p.mgiTransactionId : undefined, type: String(p.type ?? session.mode ?? "cash-in"), amount: typeof p.amount === "number" ? p.amount : undefined, status: "created" }, token);
          }
          setNote("Transaction created in the sandbox.");
          break;
        }
        case "RAMPS_SIGN_TRANSACTION": {
          setNote("Signing the test USDC payment on the server…");
          const r = await signRampsPracticeCashOut(p, token);
          if (r.ok && r.txHash) post("RAMPS_SIGN_SUCCESS", { txHash: r.txHash, walletAddress: r.walletAddress ?? session.account });
          else post("RAMPS_SIGN_ERROR", { error: r.message || r.reason || "sign_failed" });
          break;
        }
        case "RAMPS_TRANSACTION_COMPLETE":
          setNote("Done screen reached — not settlement. Status keeps updating from the sandbox API.");
          break;
        case "RAMPS_TRANSACTION_FAILED":
          setNote(`The sandbox reported a failure${p.reason ? `: ${String(p.reason)}` : ""}.`);
          break;
        case "RAMPS_CLOSE":
          onDone();
          break;
        default:
          break;
      }
    },
    [widgetOrigin, session, post, usdcBalance, onCreated, onDone, token]
  );

  return (
    <SafeAreaView style={styles.wrap} edges={["top", "bottom"]}>
      <View style={styles.webHead}>
        <Image source={require("../assets/mark.png")} style={styles.webBrandLogo} />
        <View style={{ flex: 1 }}>
          <Text style={styles.webTitle}>Cash network playground</Text>
          <Text style={styles.webSub}>Sandbox · cert complete 5/5 · cash-in not live yet</Text>
        </View>
        <TouchableOpacity onPress={onDone}>
          <Text style={styles.close}>Done →</Text>
        </TouchableOpacity>
      </View>
      <Text style={styles.note}>{note}</Text>
      {webErr || !session.widgetUrl ? (
        <View style={styles.webErrWrap}>
          <Text style={styles.err}>The sandbox widget couldn&apos;t load in-app: {webErr || "no widget URL in the session"}</Text>
        </View>
      ) : (
        <WebView
          ref={webRef}
          source={{ uri: session.widgetUrl }}
          style={{ flex: 1, backgroundColor: "#FFFFFF", opacity: 0.99 }}
          originWhitelist={["https://*"]}
          javaScriptEnabled
          domStorageEnabled
          cacheEnabled={false}
          setSupportMultipleWindows={false}
          onMessage={(e) => void onMessage(e)}
          onRenderProcessGone={() => setWebErr("Android WebView renderer crashed — update 'Android System WebView' and retry")}
          onContentProcessDidTerminate={() => setWebErr("iOS web content process terminated — retry")}
          startInLoadingState
          renderLoading={() => (
            <View style={[styles.webLoading, { backgroundColor: "#FFFFFF" }]}>
              <ActivityIndicator color={t.accentText} />
              <Text style={styles.loadingText}>Loading the sandbox widget…</Text>
            </View>
          )}
          onError={(e) => setWebErr(e.nativeEvent.description || "load error")}
          onHttpError={(e) => setWebErr(`HTTP ${e.nativeEvent.statusCode}`)}
        />
      )}
    </SafeAreaView>
  );
}

const makeStyles = (t: Theme) =>
  StyleSheet.create({
    wrap: { flex: 1, backgroundColor: t.bg },
    webHead: { flexDirection: "row", alignItems: "center", gap: 12, padding: 14, borderBottomColor: t.border, borderBottomWidth: 1 },
    webBrandLogo: { width: 26, height: 26, borderRadius: 8 },
    webTitle: { color: t.text, fontWeight: "600" },
    webSub: { color: t.warn, fontSize: 11, marginTop: 2 },
    close: { color: t.accentText, fontWeight: "600" },
    note: { color: t.dim, fontSize: 12, paddingHorizontal: 14, paddingVertical: 6 },
    webErrWrap: { padding: 20 },
    err: { color: t.warn, fontSize: 13, marginTop: 12 },
    webLoading: { position: "absolute", top: 0, left: 0, right: 0, bottom: 0, alignItems: "center", justifyContent: "center", gap: 10 },
    loadingText: { color: t.dim, fontSize: 14 },
  });
