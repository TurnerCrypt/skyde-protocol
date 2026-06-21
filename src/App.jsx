import { useState, useEffect } from "react";
import { createClient } from "genlayer-js";
import { testnetBradbury } from "genlayer-js/chains";
import { createClient as createSupabaseClient } from "@supabase/supabase-js";

const CONTRACT_ADDRESS = "0x7Bd32394fbab5346894aC2489191E3551E26BCD5";

// ─── Supabase ──────────────────────────────────────────────────────────────────
const supabase = createSupabaseClient(
  "https://wzycthiehrusmuyzzqgb.supabase.co",
  "eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpc3MiOiJzdXBhYmFzZSIsInJlZiI6Ind6eWN0aGllaHJ1c211eXp6cWdiIiwicm9sZSI6ImFub24iLCJpYXQiOjE3NzkzMDk0MTAsImV4cCI6MjA5NDg4NTQxMH0.AaxsfMYraSu9b5HxWM7SdkpWogNsFOZl5JJDz9VKFv0"
);

async function sbUpsertPolicy(policy) {
  try {
    await supabase.from("skyde_policies").upsert({
      policy_id: policy.policy_id,
      holder: (policy.holder || "").toLowerCase(),
      flight_number: policy.flight_number,
      flight_date: policy.flight_date,
      origin: policy.origin,
      destination: policy.destination,
      delay_threshold_minutes: Number(policy.delay_threshold_minutes),
      premium_paid_wei: String(policy.premium_paid_wei || policy.premium_paid),
      payout_amount_wei: String(policy.payout_amount_wei || policy.payout_amount),
      status: policy.status || "active",
      claim_reason: policy.claim_reason || "",
      policy_terms: policy.policy_terms || "",
      updated_at: new Date().toISOString(),
    }, { onConflict: "policy_id" });
  } catch(e) {
    console.error("Supabase upsert error:", e);
  }
}

async function sbGetPolicies(holderAddress) {
  try {
    const { data, error } = await supabase
      .from("skyde_policies")
      .select("*")
      .eq("holder", holderAddress.toLowerCase())
      .order("policy_id", { ascending: false });
    if (error) throw error;
    return data || [];
  } catch(e) {
    console.error("Supabase fetch error:", e);
    return [];
  }
}

// ─── GenLayer clients ──────────────────────────────────────────────────────────
const readClient = createClient({ chain: testnetBradbury });

async function getWriteClient(walletAddress) {
  const client = createClient({
    chain: testnetBradbury,
    account: walletAddress,
    provider: window.ethereum,
  });
  try {
    await client.connect("testnetBradbury");
  } catch(e) {
    if (!e?.message?.includes("getSnaps") && e?.code !== -32601) throw e;
  }
  return client;
}

async function readContract(functionName, args = []) {
  return readClient.readContract({
    address: CONTRACT_ADDRESS,
    functionName,
    args,
    stateStatus: "finalized",
  });
}

async function writeContract(walletAddress, functionName, args = [], value = BigInt(0), leaderOnly = false) {
  const client = await getWriteClient(walletAddress);
  const txHash = await client.writeContract({
    address: CONTRACT_ADDRESS,
    functionName,
    args,
    value,
    leaderOnly,
  });
  return txHash;
}

async function waitForTx(txHash) {
  const timeout = new Promise((_, reject) =>
    setTimeout(() => reject(new Error("Transaction timed out after 8 minutes. The network may be congested. Please try again.")), 480000)
  );
  const receipt = await Promise.race([
    readClient.waitForTransactionReceipt({ hash: txHash, retries: 200 }),
    timeout
  ]);
  try {
    console.log("Receipt:", JSON.stringify(receipt, (_, v) => typeof v === "bigint" ? v.toString() : v, 2));
  } catch(e) {
    console.log("Receipt (raw):", receipt);
  }
  return receipt;
}

function isTxSuccess(receipt) {
  const execResult = receipt?.txExecutionResult;
  const resultHashes = receipt?.lastRound?.validatorResultHash || [];
  const allHashesIdentical = resultHashes.length > 0 && resultHashes.every(h => h === resultHashes[0]);
  const isNonZeroHash = resultHashes[0] && resultHashes[0] !== "0x0000000000000000000000000000000000000000000000000000000000000000";

  if (execResult === 1) return true;
  if (execResult === 2 && allHashesIdentical && isNonZeroHash) return true;

  try {
    const leaderResult = receipt?.consensus_data?.leader_receipt?.[0]?.execution_result;
    if (leaderResult) return leaderResult === "SUCCESS";
  } catch(e) {}

  return false;
}

function getMultiplier(threshold) {
  const t = Number(threshold);
  if (t <= 60) return 10;
  if (t <= 90) return 15;
  if (t <= 120) return 20;
  return 25;
}

function weiToEth(wei) {
  return (Number(wei) / 1e18).toFixed(4);
}

// ─── BARCODE COMPONENT ────────────────────────────────────────────────────────
function Barcode({ color, width = 120, height = 32 }) {
  const bars = [3,1,2,1,3,2,1,3,1,2,1,3,2,1,2,3,1,2,1,3,1,2,3,1,2,1,3,2,1,2];
  return (
    <div style={{ display: "flex", alignItems: "flex-end", gap: 2, height }}>
      {bars.map((w, i) => (
        <div key={i} style={{
          width: w * 1.5,
          height: i % 3 === 0 ? height : i % 2 === 0 ? height * 0.75 : height * 0.55,
          background: color,
          borderRadius: 1,
          opacity: 0.7 + (i % 3) * 0.1,
        }} />
      ))}
    </div>
  );
}

// ─── TX STATUS COMPONENT ───────────────────────────────────────────────────────
function TxStatus({ state, hash, verdict, t }) {
  if (!state) return null;
  const steps = [
    { key: "submitted",  label: "Transaction submitted" },
    { key: "consensus",  label: "GenLayer consensus running" },
    { key: "ai",         label: "AI fetching flight data" },
    { key: "evaluating", label: "LLM evaluating claim" },
    { key: "done",       label: "Verdict reached" },
  ];
  const order = ["submitted","consensus","ai","evaluating","done"];
  const current = order.indexOf(state);
  const allDone = state === "done";

  return (
    <div style={{
      background: t.bp_header,
      border: `1px solid ${t.gold}30`,
      borderRadius: 10,
      padding: "18px 20px",
      marginTop: 16,
    }}>
      <div style={{ fontSize: 10, fontWeight: 700, letterSpacing: "1.5px", textTransform: "uppercase", color: t.gold, marginBottom: 14 }}>
        Transaction Status
      </div>
      {steps.map((step, i) => {
        const done = allDone || i < current;
        const active = !allDone && i === current;
        return (
          <div key={step.key} style={{ display: "flex", alignItems: "center", gap: 10, marginBottom: 9 }}>
            <div style={{
              width: 20, height: 20, borderRadius: "50%",
              background: done ? t.gold : active ? t.gold + "30" : "transparent",
              border: `1.5px solid ${done ? t.gold : active ? t.gold : t.gold + "30"}`,
              display: "flex", alignItems: "center", justifyContent: "center",
              fontSize: 9, flexShrink: 0, color: done ? t.bp_header : t.gold,
              fontWeight: 700,
              transition: "all 0.4s",
            }}>
              {done ? "✓" : active ? <span style={{ animation: "spin 1s linear infinite", display: "inline-block", fontSize: 10 }}>◌</span> : ""}
            </div>
            <span style={{
              fontSize: 12,
              color: done ? t.beige : active ? t.beige : t.beige + "55",
              fontWeight: active ? 600 : 400,
              letterSpacing: "0.2px",
              transition: "color 0.4s",
            }}>
              {step.label}
            </span>
          </div>
        );
      })}
      {hash && (
        <div style={{ marginTop: 10, fontSize: 10, color: t.beige + "44", fontFamily: "'Courier New', monospace" }}>
          tx: {hash.slice(0,10)}...{hash.slice(-8)}
        </div>
      )}
      {verdict && (
        <div style={{
          marginTop: 14,
          padding: "14px 16px",
          borderRadius: 8,
          background: verdict.valid ? "rgba(157,224,196,0.1)" : verdict.inconclusive ? "rgba(200,169,110,0.1)" : "rgba(139,62,46,0.15)",
          border: `1px solid ${verdict.valid ? "#9de0c4" : verdict.inconclusive ? t.gold : "#8b3e2e"}44`,
        }}>
          <div style={{ fontSize: 10, fontWeight: 700, letterSpacing: "1px", textTransform: "uppercase", color: verdict.valid ? "#9de0c4" : verdict.inconclusive ? t.gold : "#c0765a", marginBottom: 8 }}>
            AI Verdict: {verdict.valid ? "Claim Approved" : verdict.inconclusive ? "Inconclusive" : "Claim Denied"}
          </div>
          <div style={{ fontSize: 12, color: t.beige + "bb", lineHeight: 1.7 }}>
            {verdict.reason}
          </div>
          {verdict.delayMins !== undefined && verdict.delayMins !== null && (
            <div style={{ marginTop: 6, fontSize: 11, color: t.beige + "55" }}>
              Detected delay: {verdict.delayMins} minutes
            </div>
          )}
          {verdict.valid && (
            <div style={{ marginTop: 10 }}>
              <div style={{ fontSize: 12, color: "#9de0c4", marginBottom: 6 }}>
                {verdict.payout} GEN approved. Click below to collect your payout.
              </div>
              <div style={{ fontSize: 11, color: t.beige + "44", lineHeight: 1.6 }}>
                Token transfers typically finalize within 30 to 45 minutes on testnet.
              </div>
            </div>
          )}
        </div>
      )}
    </div>
  );
}

// ─── MAIN APP ──────────────────────────────────────────────────────────────────
export default function SkydeApp() {
  const [tab, setTab] = useState(() => {
    const hash = window.location.hash.replace("#", "");
    if (["dashboard","buy","claim","lp"].includes(hash)) return hash;
    return localStorage.getItem("skyde-tab") || "dashboard";
  });
  const [wallet, setWallet] = useState(() => localStorage.getItem("skyde-wallet") || null);
  const [showDisconnect, setShowDisconnect] = useState(false);
  const [stats, setStats] = useState({
    pool_balance_wei: "0",
    free_liquidity_wei: "0",
    total_premiums_collected_wei: "0",
    total_claims_paid_wei: "0",
    total_policies_issued: 0,
  });
  const [policies, setPolicies] = useState([]);
  const [loadingPolicies, setLoadingPolicies] = useState(false);

  useEffect(() => {
    // Seed statuses from URL param (e.g. /app?statuses=SKD-000001:denied,SKD-000003:claimed)
    try {
      const params = new URLSearchParams(window.location.search);
      const statusParam = params.get("statuses");
      if (statusParam) {
        const addr = (localStorage.getItem("skyde-wallet") || "").toLowerCase();
        if (addr) {
          const statusKey = "skyde-statuses-" + addr;
          const saved = JSON.parse(localStorage.getItem(statusKey) || "{}");
          statusParam.split(",").forEach(pair => {
            const [id, st] = pair.split(":");
            if (id && st) saved[id.trim()] = st.trim();
          });
          localStorage.setItem(statusKey, JSON.stringify(saved));
        }
      }
    } catch(e) {}
    loadStats();
    const savedWallet = localStorage.getItem("skyde-wallet");
    if (savedWallet) {
      setTimeout(() => loadPolicies(savedWallet), 2000);
      setTimeout(() => loadLpEarnings(savedWallet), 4000);
    }
  }, []);

  useEffect(() => {
    function handleClick(e) {
      if (!e.target.closest(".wallet-dropdown")) setShowDisconnect(false);
    }
    document.addEventListener("mousedown", handleClick);
    return () => document.removeEventListener("mousedown", handleClick);
  }, []);

  const [theme, setTheme] = useState(() => localStorage.getItem("skyde-theme") || "dark");
  function toggleTheme() {
    const next = theme === "dark" ? "light" : "dark";
    setTheme(next);
    localStorage.setItem("skyde-theme", next);
  }

  function switchTab(newTab) {
    setTab(newTab);
    localStorage.setItem("skyde-tab", newTab);
    history.pushState({ tab: newTab }, "", "/app#" + newTab);
  }

  useEffect(() => {
    function handlePopState(e) {
      const t = e.state?.tab || window.location.hash.replace("#", "") || "dashboard";
      if (["dashboard","buy","claim","lp"].includes(t)) setTab(t);
    }
    window.addEventListener("popstate", handlePopState);
    // Set initial history state
    history.replaceState({ tab }, "", "/app#" + tab);
    return () => window.removeEventListener("popstate", handlePopState);
  }, []);

  const [buyForm, setBuyForm] = useState({
    flightNumber: "", flightDate: "", origin: "", destination: "",
    threshold: 60, terms: "", premium: "0.005",
  });
  const [buyTxState, setBuyTxState] = useState(null);
  const [buyTxHash, setBuyTxHash] = useState(null);
  const [newPolicyId, setNewPolicyId] = useState(null);

  const [claimPolicyId, setClaimPolicyId] = useState("");
  const [claimTxState, setClaimTxState] = useState(null);
  const [claimTxHash, setClaimTxHash] = useState(null);
  const [claimVerdict, setClaimVerdict] = useState(null);

  const [lpAmount, setLpAmount] = useState("1.0");
  const [withdrawAmount, setWithdrawAmount] = useState("");
  const [withdrawTxState, setWithdrawTxState] = useState(null);
  const [collectTxState, setCollectTxState] = useState({});
  const [earningsTxState, setEarningsTxState] = useState(null);
  const [lpEarnings, setLpEarnings] = useState(null);
  const [lpTxState, setLpTxState] = useState(null);

  const isDark = theme === "dark";

  // ── Theme tokens ──────────────────────────────────────────────────────────
  const t = isDark ? {
    // Base
    bg: "#0d1a14",
    bg2: "#111e17",
    bg3: "#172218",
    beige: "#f0ede6",
    gold: "#c8a96e",
    green: "#1a3a2e",
    red: "#8b3e2e",
    // Text
    txt: "#f0ede6",
    txt2: "rgba(240,237,230,0.65)",
    txt3: "rgba(240,237,230,0.35)",
    // Boarding pass specific
    bp_header: "#1a3a2e",
    bp_body: "#111e17",
    bp_perf: "rgba(200,169,110,0.22)",
    bp_border: "rgba(200,169,110,0.15)",
    bp_shadow: "0 12px 40px rgba(0,0,0,0.45)",
    // Accents
    accent: "#c8a96e",
    cyan: "#9de0c4",
    violet: "#c8a96e",
    // Component
    vbg: "rgba(200,169,110,0.08)",
    vbd: "rgba(200,169,110,0.25)",
    cbg: "rgba(157,224,196,0.07)",
    cbd: "rgba(157,224,196,0.2)",
    border: "rgba(200,169,110,0.12)",
    border2: "rgba(200,169,110,0.22)",
    navBg: "#1a3a2e",
    inpBg: "#1a2e22",
    cardShadow: "0 2px 16px rgba(0,0,0,0.3)",
  } : {
    bg: "#f0ede6",
    bg2: "#f8f5ee",
    bg3: "#e8e4dc",
    beige: "#0d1a14",
    gold: "#c8a96e",
    green: "#1a3a2e",
    red: "#8b3e2e",
    txt: "#0d1f1a",
    txt2: "#4a5e58",
    txt3: "#9a8f7e",
    bp_header: "#1a3a2e",
    bp_body: "#f8f5ee",
    bp_perf: "rgba(26,58,46,0.18)",
    bp_border: "rgba(26,58,46,0.12)",
    bp_shadow: "0 12px 40px rgba(0,0,0,0.12)",
    accent: "#c8a96e",
    cyan: "#1a3a2e",
    violet: "#1a3a2e",
    vbg: "rgba(26,58,46,0.07)",
    vbd: "rgba(26,58,46,0.2)",
    cbg: "rgba(26,58,46,0.06)",
    cbd: "rgba(26,58,46,0.16)",
    border: "rgba(26,58,46,0.1)",
    border2: "rgba(26,58,46,0.2)",
    navBg: "#1a3a2e",
    inpBg: "#ede9e0",
    cardShadow: "0 2px 12px rgba(0,0,0,0.07)",
  };

  const STUDIONET = {
    chainId: "0x107D",
    chainName: "GenLayer Testnet Bradbury",
    nativeCurrency: { name: "GEN", symbol: "GEN", decimals: 18 },
    rpcUrls: ["https://rpc-bradbury.genlayer.com"],
    blockExplorerUrls: ["https://explorer-bradbury.genlayer.com"],
  };

  async function connectWallet() {
    if (!window.ethereum) {
      alert("Please install a Web3 wallet (MetaMask, Rabby, OKX, Zerion, Trust) to use Skyde.");
      return;
    }
    try {
      const accounts = await window.ethereum.request({ method: "eth_requestAccounts" });
      const chainId = await window.ethereum.request({ method: "eth_chainId" });
      if (chainId.toLowerCase() !== STUDIONET.chainId.toLowerCase()) {
        try {
          await window.ethereum.request({ method: "wallet_addEthereumChain", params: [STUDIONET] });
        } catch (addErr) {
          try {
            await window.ethereum.request({ method: "wallet_switchEthereumChain", params: [{ chainId: STUDIONET.chainId }] });
          } catch (switchErr) {
            console.error("Chain switch failed:", switchErr);
          }
        }
        const newChainId = await window.ethereum.request({ method: "eth_chainId" });
        if (newChainId.toLowerCase() !== STUDIONET.chainId.toLowerCase()) {
          alert("Please switch to GenLayer Testnet Bradbury (Chain ID: 4221) to use Skyde.");
          return;
        }
      }
      setWallet(accounts[0]); localStorage.setItem("skyde-wallet", accounts[0]);
      await loadStats();
      await loadPolicies(accounts[0]);
      await loadLpEarnings(accounts[0]);
    } catch (e) {
      console.error("Wallet connect error:", e);
      alert("Could not connect wallet. Please try again.");
    }
  }

  async function loadLpEarnings(address) {
    try {
      await new Promise(r => setTimeout(r, 500));
      const raw = await readContract("get_lp_earnings", [address.toLowerCase()]);
      const data = typeof raw === "string" ? JSON.parse(raw) : raw;
      setLpEarnings(data);
    } catch(e) {
      console.log("loadLpEarnings error:", e.message);
    }
  }

  async function loadStats() {
    try {
      const raw = await readContract("get_pool_stats");
      const data = typeof raw === "string" ? JSON.parse(raw) : raw;
      setStats(data);
      try { localStorage.setItem("skyde-pool-stats", JSON.stringify(data)); } catch(e) {}
      try {
        const claimsRaw = await readContract("get_all_claims");
        const claims = typeof claimsRaw === "string" ? JSON.parse(claimsRaw) : claimsRaw;
        if (Array.isArray(claims)) localStorage.setItem("skyde-all-claims", JSON.stringify(claims));
      } catch(e) {}
    } catch (e) {
      console.error("Failed to load stats:", e);
    }
  }

  async function loadPolicies(address) {
    const addr = address.toLowerCase();
    const TERMINAL = ["denied", "claimed", "approved"];
    const statusKey = "skyde-statuses-" + addr;
    let savedStatuses = {};
    try { savedStatuses = JSON.parse(localStorage.getItem(statusKey) || "{}"); } catch(e) {}

    // 1. Try Supabase first (cross-device, always fresh)
    const sbPolicies = await sbGetPolicies(addr);
    if (sbPolicies.length > 0) {
      const mapped = sbPolicies.map(p => ({
        ...p,
        premium_paid_wei: String(p.premium_paid_wei),
        payout_amount_wei: String(p.payout_amount_wei),
        // Apply saved local statuses over Supabase data as final override
        status: (savedStatuses[p.policy_id] && TERMINAL.includes(savedStatuses[p.policy_id].toLowerCase()))
          ? savedStatuses[p.policy_id] : p.status,
      }));
      setPolicies(mapped);
      // Update savedStatuses with any terminal statuses from Supabase
      mapped.forEach(p => {
        if (TERMINAL.includes((p.status || "").toLowerCase())) {
          savedStatuses[p.policy_id] = p.status;
        }
      });
      try { localStorage.setItem(statusKey, JSON.stringify(savedStatuses)); } catch(e) {}
      return;
    }

    // 2. Try localStorage cache - sync ALL policy keys to Supabase
    try {
      for (let i = 0; i < localStorage.length; i++) {
        const k = localStorage.key(i);
        if (k && k.toLowerCase().endsWith("-" + addr) && k.toLowerCase().startsWith("skyde-policies-")) {
          const raw = localStorage.getItem(k);
          if (raw) {
            const parsed = JSON.parse(raw);
            if (parsed.length > 0) {
              const merged = parsed.map(p => {
                const saved = savedStatuses[p.policy_id];
                return (saved && TERMINAL.includes(saved.toLowerCase())) ? { ...p, status: saved } : p;
              });
              setPolicies(merged);
              // Always sync to Supabase so other devices can see these policies
              merged.forEach(p => sbUpsertPolicy({ ...p, holder: addr }));
              return;
            }
          }
        }
      }
    } catch(e) {}

    // 3. Chain scan as last resort
    setLoadingPolicies(true);
    try {
      await new Promise(r => setTimeout(r, 500));
      const statsRaw = await readContract("get_pool_stats");
      const statsData = typeof statsRaw === "string" ? JSON.parse(statsRaw) : statsRaw;
      const total = Number(statsData?.total_policies_issued || 0);
      if (!total) { setPolicies([]); return; }

      const loaded = [];
      for (let i = 1; i <= total; i++) {
        const policyId = `SKD-${String(i).padStart(6, "0")}`;
        try {
          const pRaw = await readContract("get_policy", [policyId]);
          const p = typeof pRaw === "string" ? JSON.parse(pRaw) : pRaw;
          if (p && p.holder && p.holder.toLowerCase() === addr) {
            const saved = savedStatuses[p.policy_id];
            const status = (saved && TERMINAL.includes(saved.toLowerCase())) ? saved : p.status;
            loaded.push({
              ...p,
              status,
              premium_paid_wei: String(p.premium_paid),
              payout_amount_wei: String(p.payout_amount),
            });
          }
        } catch(e) {}
        await new Promise(r => setTimeout(r, 300));
      }

      // Second pass with finalized state for any still-active policies
      for (let i = 0; i < loaded.length; i++) {
        if ((loaded[i].status || "").toLowerCase() === "active") {
          try {
            const pRaw2 = await readClient.readContract({
              address: CONTRACT_ADDRESS,
              functionName: "get_policy",
              args: [loaded[i].policy_id],
              stateStatus: "finalized",
            });
            const p2 = typeof pRaw2 === "string" ? JSON.parse(pRaw2) : pRaw2;
            if (p2 && p2.status && (p2.status || "").toLowerCase() !== "active") {
              loaded[i] = { ...loaded[i], status: p2.status, claim_reason: p2.claim_reason || loaded[i].claim_reason };
              if (TERMINAL.includes(p2.status.toLowerCase())) savedStatuses[loaded[i].policy_id] = p2.status;
            }
          } catch(e) {}
        }
      }

      try { localStorage.setItem(statusKey, JSON.stringify(savedStatuses)); } catch(e) {}
      setPolicies(loaded);
      // Sync to Supabase
      loaded.forEach(p => sbUpsertPolicy(p));
      const cacheKey = "skyde-policies-" + CONTRACT_ADDRESS.slice(-6).toLowerCase() + "-" + addr;
      try { localStorage.setItem(cacheKey, JSON.stringify(loaded)); } catch(e) {}
    } catch(e) {
      console.error("loadPolicies chain error:", e);
    } finally {
      setLoadingPolicies(false);
    }
  }

  // Merge known claim outcomes into policies loaded from chain
  function mergeClaimOutcomes(policies) {
    try {
      const outcomes = JSON.parse(localStorage.getItem("skyde-claim-outcomes") || "{}");
      if (!Object.keys(outcomes).length) return policies;
      return policies.map(p => {
        const known = outcomes[p.policy_id];
        if (known && p.status === "active") return { ...p, status: known.status, claim_reason: known.claim_reason || p.claim_reason };
        return p;
      });
    } catch(e) { return policies; }
  }

  useEffect(() => {
    if (buyForm.flightNumber && buyForm.threshold) {
      setBuyForm(f => ({
        ...f,
        terms: `Pay out full coverage amount if flight ${f.flightNumber.toUpperCase()} is delayed more than ${f.threshold} minutes from scheduled departure.`,
      }));
    }
  }, [buyForm.flightNumber, buyForm.threshold]);

  async function handleBuyPolicy() {
    if (!wallet || !buyForm.flightNumber || !buyForm.flightDate) return;
    setBuyTxState("submitted");
    try {
      const accounts = await window.ethereum.request({ method: "eth_requestAccounts" });
      const activeWallet = accounts[0];
      if (!activeWallet) { setBuyTxState(null); return; }
      setWallet(activeWallet); localStorage.setItem("skyde-wallet", activeWallet);

      const premiumWei = BigInt(Math.round(parseFloat(buyForm.premium) * 1e18));
      const txHash = await writeContract(
        activeWallet, "create_policy",
        [buyForm.flightNumber, buyForm.flightDate, buyForm.origin || "UNK", buyForm.destination || "UNK", buyForm.threshold, buyForm.terms],
        premiumWei
      );
      setBuyTxHash(txHash);
      setBuyTxState("consensus");
      const receipt = await waitForTx(txHash);
      if (isTxSuccess(receipt)) {
        setBuyTxState("done");
        await new Promise(r => setTimeout(r, 2000));
        let policyId = null;
        try {
          const statsRaw = await readContract("get_pool_stats");
          const statsData = typeof statsRaw === "string" ? JSON.parse(statsRaw) : statsRaw;
          const total = Number(statsData.total_policies_issued || 0);
          if (total > 0) policyId = `SKD-${String(total).padStart(6, "0")}`;
        } catch(e) {}
        if (!policyId) {
          try {
            const pols = await readContract("get_policies_by_holder", [activeWallet]);
            const list = typeof pols === "string" ? JSON.parse(pols) : pols;
            if (list && list.length > 0) policyId = list[list.length - 1];
          } catch(e) {}
        }
        if (!policyId) policyId = "SKD-000001";
        setNewPolicyId(policyId);
        const newPolicy = {
          policy_id: policyId,
          holder: activeWallet,
          flight_number: buyForm.flightNumber.toUpperCase().trim(),
          flight_date: buyForm.flightDate,
          origin: buyForm.origin.toUpperCase().trim(),
          destination: buyForm.destination.toUpperCase().trim(),
          delay_threshold_minutes: buyForm.threshold,
          premium_paid: String(Math.round(parseFloat(buyForm.premium) * 1e18)),
          premium_paid_wei: String(Math.round(parseFloat(buyForm.premium) * 1e18)),
          payout_amount: String(Math.round(parseFloat(buyForm.premium) * 1e18 * getMultiplier(buyForm.threshold))),
          payout_amount_wei: String(Math.round(parseFloat(buyForm.premium) * 1e18 * getMultiplier(buyForm.threshold))),
          policy_terms: buyForm.terms,
          status: "active",
          claim_reason: "",
        };
        const cacheKey = "skyde-policies-" + CONTRACT_ADDRESS.slice(-6).toLowerCase() + "-" + activeWallet.toLowerCase();
        try {
          const existing = JSON.parse(localStorage.getItem(cacheKey) || "[]");
          existing.push(newPolicy);
          localStorage.setItem(cacheKey, JSON.stringify(existing));
          setPolicies(existing);
        } catch(e) {}
        // Sync to Supabase for cross-device access
        sbUpsertPolicy(newPolicy);
        setBuyForm({ flightNumber: "", flightDate: "", origin: "", destination: "", threshold: 60, terms: "", premium: "0.005" });
        setTimeout(() => { loadStats(); loadLpEarnings(activeWallet); }, 2000);
      } else {
        setBuyTxState(null);
        alert("Transaction failed. Check console for details.");
      }
    } catch (e) {
      setBuyTxState(null);
      console.error(e);
      alert(`Error: ${e.message}`);
    }
  }

  async function handleFileClaim() {
    if (!wallet || !claimPolicyId) return;
    setClaimVerdict(null);
    setClaimTxState("submitted");
    try {
      const accounts = await window.ethereum.request({ method: "eth_requestAccounts" });
      const activeWallet = accounts[0];
      if (!activeWallet) { setClaimTxState(null); return; }
      setWallet(activeWallet); localStorage.setItem("skyde-wallet", activeWallet);
      const txHash = await writeContract(activeWallet, "file_claim", [claimPolicyId]);
      setClaimTxHash(txHash);
      setClaimTxState("consensus");
      const receipt = await waitForTx(txHash);
      setClaimTxState("ai");
      await new Promise(r => setTimeout(r, 800));
      setClaimTxState("evaluating");
      await new Promise(r => setTimeout(r, 800));
      setClaimTxState("done");

      let verdictData = null;
      try {
        const eqHex = receipt?.eqBlocksOutputs;
        if (eqHex && eqHex !== "0x" && eqHex.length > 2) {
          const hexStr = eqHex.startsWith("0x") ? eqHex.slice(2) : eqHex;
          const bytes = new Uint8Array(hexStr.match(/.{1,2}/g).map(b => parseInt(b, 16)));
          const text = new TextDecoder().decode(bytes);
          const jsonStart = text.indexOf("{");
          const jsonEnd = text.lastIndexOf("}") + 1;
          if (jsonStart !== -1 && jsonEnd > jsonStart) {
            verdictData = JSON.parse(text.slice(jsonStart, jsonEnd));
          }
        }
      } catch(e) {}

      if (!verdictData) {
        try {
          const pRaw = await readContract("get_policy", [claimPolicyId]);
          const policy = typeof pRaw === "string" ? JSON.parse(pRaw) : pRaw;
          if (policy.status === "claimed" || policy.status === "denied") {
            const isValid = policy.status === "claimed";
            const isDenied = policy.status === "denied";
            setClaimVerdict({
              valid: isValid,
              reason: policy.claim_reason || (isDenied ? "Flight did not meet delay threshold." : "Evaluation inconclusive."),
              payout: isValid ? weiToEth(String(policy.payout_amount)) : "0",
            });
            await loadPolicies(wallet);
            await loadStats();
            return;
          }
        } catch(e) {}
      }

      try {
        const leaderOutputRaw = receipt?.consensus_data?.leader_receipt?.[0]?.eq_outputs?.["0"]?.payload?.readable;
        if (leaderOutputRaw) {
          const parsed = typeof leaderOutputRaw === "string" ? JSON.parse(leaderOutputRaw) : leaderOutputRaw;
          verdictData = typeof parsed === "string" ? JSON.parse(parsed) : parsed;
        }
      } catch(e) {}

      const statusName = receipt?.status_name || "";
      const executionResult = receipt?.txExecutionResultName || "";
      const hasEmptyOutputs = !receipt?.eqBlocksOutputs || receipt?.eqBlocksOutputs === "0x";
      if ((statusName === "LEADER_TIMEOUT" || executionResult === "NOT_VOTED") && hasEmptyOutputs) {
        setClaimVerdict({
          valid: false,
          inconclusive: true,
          reason: "The claim could not be evaluated at this time. Your policy remains active and you can retry the claim.",
          payout: "0",
        });
        await loadStats();
        return;
      }

      if (verdictData) {
        const verdict = (verdictData.verdict || "inconclusive").toLowerCase();
        const thresholdMet = verdictData.threshold_met;
        const delayMinsRaw = verdictData.delay_minutes;
        const policyForCheck = policies.find(p => p.policy_id === claimPolicyId);
        const policyThreshold = policyForCheck ? Number(policyForCheck.delay_threshold_minutes) : null;
        const delayBelowThreshold = (delayMinsRaw !== null && delayMinsRaw !== undefined && policyThreshold !== null)
          ? Number(delayMinsRaw) < policyThreshold : false;
        const isValid = verdict === "valid" && thresholdMet === true && !delayBelowThreshold;
        const isInconclusive = verdict === "inconclusive";
        const isDenied = verdict === "denied" || (!isInconclusive && (thresholdMet === false || delayBelowThreshold));
        const reasoning = verdictData.reasoning || "";
        const delayMins = verdictData.delay_minutes;
        const policyRaw = await readContract("get_policy", [claimPolicyId]).catch(() => null);
        const policy = policyRaw ? (typeof policyRaw === "string" ? JSON.parse(policyRaw) : policyRaw) : {};
        setClaimVerdict({
          valid: isValid,
          inconclusive: isInconclusive,
          reason: reasoning || (isDenied ? "Flight did not meet delay threshold." : isInconclusive ? "Flight data was unavailable for the policy date." : "Evaluation inconclusive."),
          payout: isValid ? weiToEth(String(policy.payout_amount || 0)) : "0",
          delayMins,
        });
      } else {
        setClaimVerdict({
          valid: false,
          reason: "Could not retrieve verdict. Check contract state.",
          payout: "0",
        });
      }

      try {
        const addr = wallet.toLowerCase();
        const cacheKey = "skyde-policies-" + CONTRACT_ADDRESS.slice(-6).toLowerCase() + "-" + addr;
        const newStatus = claimVerdict?.valid ? "claimed" : claimVerdict?.inconclusive ? "active" : "denied";
        const cached = JSON.parse(localStorage.getItem(cacheKey) || "[]");
        const updated = cached.map(p => {
          if (p.policy_id === claimPolicyId) {
            return { ...p, status: newStatus, claim_reason: claimVerdict?.reason || "" };
          }
          return p;
        });
        localStorage.setItem(cacheKey, JSON.stringify(updated));
        setPolicies(updated);
        // Sync verdict to Supabase for cross-device access
        const updatedPolicy = updated.find(p => p.policy_id === claimPolicyId);
        if (updatedPolicy) sbUpsertPolicy(updatedPolicy);
        // Save terminal statuses permanently
        if (newStatus !== "active") {
          try {
            const statusKey = "skyde-statuses-" + addr;
            const savedStatuses = JSON.parse(localStorage.getItem(statusKey) || "{}");
            savedStatuses[claimPolicyId] = newStatus;
            localStorage.setItem(statusKey, JSON.stringify(savedStatuses));
          } catch(e) {}
        }
      } catch(e) {}
      await loadStats();
      try {
        await new Promise(r => setTimeout(r, 1500));
        const claimsRaw = await readContract("get_all_claims");
        const claims = typeof claimsRaw === "string" ? JSON.parse(claimsRaw) : claimsRaw;
        localStorage.setItem("skyde-all-claims", JSON.stringify(claims));
      } catch(e) {}
    } catch (e) {
      setClaimTxState(null);
      console.error(e);
      alert(`Error: ${e.message}`);
    }
  }

  async function handleFundPool() {
    if (!wallet) { connectWallet(); return; }
    setLpTxState("submitting");
    try {
      const accounts = await window.ethereum.request({ method: "eth_requestAccounts" });
      const activeWallet = accounts[0];
      if (!activeWallet) { alert("No wallet connected"); setLpTxState(null); return; }
      setWallet(activeWallet); localStorage.setItem("skyde-wallet", activeWallet);
      const amountWei = BigInt(Math.round(parseFloat(lpAmount) * 1e18));
      const txHash = await writeContract(activeWallet, "fund_pool", [], amountWei);
      const receipt = await waitForTx(txHash);
      if (isTxSuccess(receipt)) {
        setLpTxState("confirmed");
        await loadStats();
        await loadLpEarnings(activeWallet);
      } else {
        setLpTxState(null);
        alert("Transaction failed. Check console for details.");
      }
    } catch (e) {
      setLpTxState(null);
      console.error(e);
      alert(`Error: ${e.message}`);
    }
  }

  async function handleWithdraw() {
    if (!wallet || !withdrawAmount) return;
    setWithdrawTxState("submitting");
    try {
      const accounts = await window.ethereum.request({ method: "eth_requestAccounts" });
      const activeWallet = accounts[0];
      if (!activeWallet) { setWithdrawTxState(null); return; }
      setWallet(activeWallet); localStorage.setItem("skyde-wallet", activeWallet);
      const amountWei = BigInt(Math.round(parseFloat(withdrawAmount) * 1e18));
      const userStake = BigInt(lpEarnings ? String(lpEarnings.amount_staked_wei || 0) : "0");
      const freeLiq = BigInt(stats.free_liquidity_wei || "0");
      if (userStake === BigInt(0)) { alert("You have no staked GEN to withdraw."); setWithdrawTxState(null); return; }
      if (amountWei > userStake) { alert(`Cannot withdraw more than your staked balance (${weiToEth(String(userStake))} GEN).`); setWithdrawTxState(null); return; }
      if (amountWei > freeLiq) { alert(`Insufficient free liquidity. Available: ${weiToEth(stats.free_liquidity_wei)} GEN.`); setWithdrawTxState(null); return; }
      const txHash = await writeContract(activeWallet, "withdraw_liquidity", [amountWei], BigInt(0), true);
      const receipt = await waitForTx(txHash);
      if (isTxSuccess(receipt)) {
        setWithdrawTxState("confirmed");
        setWithdrawAmount("");
        await loadStats();
        setTimeout(() => loadLpEarnings(activeWallet), 2000);
      } else {
        setWithdrawTxState(null);
        alert("Withdrawal failed. Please try again.");
      }
    } catch (e) {
      setWithdrawTxState(null);
      console.error(e);
      alert(`Error: ${e.message}`);
    }
  }

  async function handleClaimEarnings() {
    if (!wallet) return;
    setEarningsTxState("submitting");
    try {
      const accounts = await window.ethereum.request({ method: "eth_requestAccounts" });
      const activeWallet = accounts[0];
      if (!activeWallet) { setEarningsTxState(null); return; }
      const txHash = await writeContract(activeWallet, "claim_earnings", [], BigInt(0), true);
      const receipt = await waitForTx(txHash);
      if (isTxSuccess(receipt)) {
        setEarningsTxState("confirmed");
        await loadStats();
        setTimeout(() => loadLpEarnings(activeWallet), 2000);
      } else {
        setEarningsTxState(null);
        alert("Earnings claim failed. Please try again.");
      }
    } catch (e) {
      setEarningsTxState(null);
      console.error(e);
      alert(`Error: ${e.message}`);
    }
  }

  async function handleCollectPayout(policyId) {
    if (!wallet) return;
    setCollectTxState(s => ({ ...s, [policyId]: "submitting" }));
    try {
      const accounts = await window.ethereum.request({ method: "eth_requestAccounts" });
      const activeWallet = accounts[0];
      if (!activeWallet) { setCollectTxState(s => ({ ...s, [policyId]: null })); return; }
      const txHash = await writeContract(activeWallet, "collect_payout", [policyId], BigInt(0), true);
      const receipt = await waitForTx(txHash);
      if (isTxSuccess(receipt)) {
        setCollectTxState(s => ({ ...s, [policyId]: "confirmed" }));
        const cacheKey = "skyde-policies-" + CONTRACT_ADDRESS.slice(-6).toLowerCase() + "-" + activeWallet.toLowerCase();
        try {
          const cached = JSON.parse(localStorage.getItem(cacheKey) || "[]");
          const updated = cached.map(p => p.policy_id === policyId ? { ...p, status: "claimed" } : p);
          localStorage.setItem(cacheKey, JSON.stringify(updated));
          setPolicies(updated);
          const claimedPolicy = updated.find(p => p.policy_id === policyId);
          if (claimedPolicy) sbUpsertPolicy(claimedPolicy);
        } catch(e) {}
        await loadStats();
      } else {
        setCollectTxState(s => ({ ...s, [policyId]: null }));
        alert("Payout collection failed. Please try again.");
      }
    } catch (e) {
      setCollectTxState(s => ({ ...s, [policyId]: null }));
      console.error(e);
      alert(`Error: ${e.message}`);
    }
  }

  // ── Shared styles ─────────────────────────────────────────────────────────
  const inp = {
    background: t.inpBg,
    border: `1px solid ${t.border2}`,
    borderRadius: 8,
    padding: "11px 14px",
    fontSize: 13,
    color: t.txt,
    fontFamily: "'DM Mono', 'Courier New', monospace",
    outline: "none",
    width: "100%",
    maxWidth: "100%",
    boxSizing: "border-box",
    transition: "border-color 0.2s",
  };

  const label = {
    fontSize: 10,
    color: t.txt3,
    fontWeight: 600,
    letterSpacing: "1.2px",
    textTransform: "uppercase",
    marginBottom: 7,
    display: "block",
    fontFamily: "'DM Mono', monospace",
  };

  // Boarding pass card
  const bpCard = {
    background: t.bp_body,
    border: `1px solid ${t.border}`,
    borderRadius: 14,
    boxShadow: t.bp_shadow,
    overflow: "hidden",
  };

  // Boarding pass header strip
  const bpHeader = (label) => (
    <div style={{
      background: t.bp_header,
      padding: "11px 22px",
      display: "flex",
      alignItems: "center",
      justifyContent: "center",
    }}>
      <div style={{ fontSize: 12, fontWeight: 700, color: t.gold, letterSpacing: "2px", textTransform: "uppercase", fontFamily: "'DM Mono', monospace" }}>
        {label}
      </div>
    </div>
  );

  // Perforated divider
  const perfDivider = (
    <div style={{
      position: "relative",
      height: 1,
      margin: "0",
      background: `repeating-linear-gradient(to right, ${t.bp_perf} 0px, ${t.bp_perf} 6px, transparent 6px, transparent 12px)`,
    }}>
      <div style={{ position: "absolute", left: -12, top: "50%", transform: "translateY(-50%)", width: 22, height: 22, borderRadius: "50%", background: isDark ? t.bg : t.bg3, border: `1px solid ${t.border}`, marginTop: 0 }} />
      <div style={{ position: "absolute", right: -12, top: "50%", transform: "translateY(-50%)", width: 22, height: 22, borderRadius: "50%", background: isDark ? t.bg : t.bg3, border: `1px solid ${t.border}`, marginTop: 0 }} />
    </div>
  );

  const btnPrimary = {
    background: t.bp_header,
    color: t.gold,
    border: `1px solid ${t.gold}44`,
    borderRadius: 7,
    padding: "11px 22px",
    fontSize: 12,
    fontWeight: 700,
    fontFamily: "'DM Mono', monospace",
    letterSpacing: "0.8px",
    textTransform: "uppercase",
    cursor: "pointer",
    transition: "all 0.2s",
  };

  const btnGold = {
    background: t.gold,
    color: t.bp_header,
    border: "none",
    borderRadius: 7,
    padding: "11px 22px",
    fontSize: 12,
    fontWeight: 700,
    fontFamily: "'DM Mono', monospace",
    letterSpacing: "0.8px",
    textTransform: "uppercase",
    cursor: "pointer",
    transition: "opacity 0.2s",
  };

  // Row with two values (boarding-pass info cell style)
  function InfoCell({ label: lbl, value, mono, accent, wide }) {
    return (
      <div style={{ padding: "12px 16px", borderRight: `1px solid ${t.border}`, flex: wide ? 2 : 1, minWidth: 0 }}>
        <div style={{ fontSize: 9, letterSpacing: "1.5px", textTransform: "uppercase", color: t.txt3, fontWeight: 600, marginBottom: 4, fontFamily: "'DM Mono', monospace" }}>{lbl}</div>
        <div style={{ fontSize: 14, fontWeight: 700, color: accent || t.gold, letterSpacing: mono ? "0.5px" : "-0.3px", fontFamily: mono ? "'DM Mono', monospace" : "inherit", whiteSpace: "nowrap", overflow: "hidden", textOverflow: "ellipsis" }}>{value}</div>
      </div>
    );
  }

  // Status chip
  const statusChip = (status) => {
    const cfg = {
      active:  { bg: "rgba(200,169,110,0.12)", color: "#c8a96e", border: "rgba(200,169,110,0.3)", label: "ACTIVE" },
      claimed: { bg: "rgba(157,224,196,0.1)",  color: "#9de0c4", border: "rgba(157,224,196,0.3)", label: "PAID OUT" },
      denied:  { bg: "rgba(139,62,46,0.15)",   color: "#c0765a", border: "rgba(139,62,46,0.3)",   label: "DENIED" },
      expired: { bg: "rgba(136,136,136,0.1)",  color: "#888",    border: "rgba(136,136,136,0.25)", label: "EXPIRED" },
    };
    const c = cfg[status] || cfg.active;
    return (
      <span style={{ fontSize: 9, fontWeight: 700, letterSpacing: "1.2px", color: c.color, background: c.bg, border: `1px solid ${c.border}`, padding: "3px 9px", borderRadius: 4, fontFamily: "'DM Mono', monospace" }}>
        {c.label}
      </span>
    );
  };

  // ─── RENDER ────────────────────────────────────────────────────────────────
  return (
    <div style={{
      background: t.bg,
      color: t.txt,
      minHeight: "100vh",
      width: "100%",
      fontFamily: "'DM Sans', 'Inter', sans-serif",
      transition: "background 0.3s, color 0.3s",
    }}>
      <style>{`
        @import url('https://fonts.googleapis.com/css2?family=DM+Sans:wght@300;400;500;600;700&family=DM+Mono:wght@400;500;600&display=swap');
        *, *::before, *::after { box-sizing: border-box; margin: 0; padding: 0; }
        html, body, #root { width: 100%; min-height: 100vh; }
        body { overflow-x: hidden; }
        input::placeholder { color: rgba(200,169,110,0.25); font-family: 'DM Mono', monospace; }
        textarea::placeholder { color: rgba(200,169,110,0.25); font-family: 'DM Mono', monospace; }
        input:focus, textarea:focus, select:focus { border-color: rgba(200,169,110,0.5) !important; outline: none !important; }
        @keyframes spin { from{transform:rotate(0deg)} to{transform:rotate(360deg)} }
        @keyframes fadeIn { from{opacity:0;transform:translateY(10px)} to{opacity:1;transform:translateY(0)} }
        @keyframes pulse { 0%,100%{opacity:1} 50%{opacity:0.4} }
        .tab-content { animation: fadeIn 0.2s ease; }
        ::-webkit-scrollbar { width: 4px; }
        ::-webkit-scrollbar-track { background: transparent; }
        ::-webkit-scrollbar-thumb { background: rgba(200,169,110,0.25); border-radius: 2px; }
        input[type="date"] { width: 100% !important; box-sizing: border-box !important; }
        input[type="date"]::-webkit-calendar-picker-indicator { opacity: 0.4; cursor: pointer; filter: ${isDark ? "invert(1)" : "none"}; }
        button:hover { opacity: 0.85; }
        .bp-nav-tab { transition: all 0.2s; }
        .bp-nav-tab:hover { opacity: 1 !important; }

        @media (max-width: 768px) {
          .sk-nav-tabs { display: none !important; }
          .sk-mobile-tabs {
            display: flex !important;
            position: fixed; bottom: 0; left: 0; right: 0;
            z-index: 200; padding: 10px 16px 20px;
            gap: 4px; justify-content: space-around;
            background: #1a3a2e;
            border-top: 1px solid rgba(200,169,110,0.15);
          }
          .sk-content { padding: 20px 14px 100px !important; }
          .sk-two-col { grid-template-columns: 1fr !important; }
          .sk-flight-grid { grid-template-columns: 1fr !important; }
          .sk-stats-grid { grid-template-columns: 1fr 1fr !important; }
          .sk-nav { padding: 0 16px !important; }
          .bp-info-row { flex-wrap: wrap !important; }
          .bp-info-row > div { min-width: 45% !important; }
        }
        @media (max-width: 480px) {
          .sk-stats-grid { grid-template-columns: 1fr !important; }
          .bp-info-row { flex-wrap: wrap !important; }
        }
      `}</style>

      {/* ── NAV ── */}
      <nav className="sk-nav" style={{
        display: "flex", alignItems: "center", justifyContent: "space-between",
        padding: "0 32px",
        height: 56,
        borderBottom: `1px solid ${t.gold}22`,
        position: "sticky", top: 0, zIndex: 100,
        background: "#1a3a2e",
      }}>
        {/* Logo */}
        <div style={{ display: "flex", alignItems: "center", gap: 10, cursor: "pointer" }}
          onClick={() => window.location.href = "/"}>
          <img src="/skyde-logo.png" style={{ width: 28, height: 28, objectFit: "contain", borderRadius: 6 }} alt="Skyde" />
          <span style={{ fontSize: 15, fontWeight: 700, letterSpacing: "1px", color: "#f0ede6", textTransform: "uppercase" }}>Skyde</span>
        </div>

        {/* Tabs */}
        <div className="sk-nav-tabs" style={{ display: "flex", gap: 2 }}>
          {[
            { key: "dashboard", label: "Overview" },
            { key: "buy",       label: "Buy Policy" },
            { key: "claim",     label: "File Claim" },
            { key: "lp",        label: "LP Pool" },
          ].map(item => (
            <button key={item.key}
              className="bp-nav-tab"
              onClick={() => { switchTab(item.key); }}
              style={{
                fontSize: 11, fontWeight: 700, fontFamily: "'DM Mono', monospace",
                letterSpacing: "0.8px", textTransform: "uppercase",
                padding: "6px 18px", borderRadius: 5, border: "none", cursor: "pointer",
                background: tab === item.key ? t.gold : "transparent",
                color: tab === item.key ? "#1a3a2e" : "rgba(240,237,230,0.5)",
                transition: "all 0.2s",
              }}>{item.label}</button>
          ))}
        </div>

        {/* Right controls */}
        <div style={{ display: "flex", alignItems: "center", gap: 10 }}>
          <button onClick={toggleTheme} style={{
            width: 30, height: 30, borderRadius: "50%",
            background: "rgba(248,245,238,0.08)",
            border: "0.5px solid rgba(248,245,238,0.12)",
            cursor: "pointer", fontSize: 13,
            display: "flex", alignItems: "center", justifyContent: "center",
            color: "rgba(248,245,238,0.55)",
            transition: "all 0.2s",
            flexShrink: 0,
          }}>
            {isDark ? "☀" : "☽"}
          </button>

          <div className="wallet-dropdown" style={{ position: "relative" }}>
            <button onClick={() => wallet ? setShowDisconnect(s => !s) : connectWallet()} style={{
              ...btnGold, padding: "6px 14px", fontSize: 11,
            }}>
              {wallet ? `${wallet.slice(0,6)}...${wallet.slice(-4)}` : "Connect Wallet"}
            </button>
            {showDisconnect && wallet && (
              <div style={{
                position: "absolute", top: "calc(100% + 8px)", right: 0,
                background: "#1a3a2e", border: `1px solid ${t.gold}33`,
                borderRadius: 8, overflow: "hidden", minWidth: 170,
                boxShadow: "0 12px 32px rgba(0,0,0,0.4)", zIndex: 200,
              }}>
                <div style={{ padding: "10px 14px", fontSize: 10, color: "rgba(240,237,230,0.4)", borderBottom: `1px solid ${t.gold}22`, fontFamily: "'DM Mono', monospace" }}>
                  {wallet.slice(0,10)}...{wallet.slice(-6)}
                </div>
                <button onClick={() => { setWallet(null); setPolicies([]); setShowDisconnect(false); localStorage.removeItem("skyde-wallet"); }} style={{
                  width: "100%", padding: "11px 14px", background: "transparent",
                  border: "none", cursor: "pointer", fontFamily: "'DM Mono', monospace",
                  fontSize: 11, letterSpacing: "0.5px", textTransform: "uppercase", color: "#c0765a", textAlign: "left",
                }}>
                  Disconnect
                </button>
              </div>
            )}
          </div>
        </div>
      </nav>

      {/* ── MOBILE BOTTOM NAV ── */}
      <div className="sk-mobile-tabs" style={{ display: "none" }}>
        {[
          { key: "dashboard", label: "Overview" },
          { key: "buy",       label: "Buy" },
          { key: "claim",     label: "Claim" },
          { key: "lp",        label: "Pool" },
        ].map(item => (
          <button key={item.key} onClick={() => { switchTab(item.key); }} style={{
            flex: 1, fontSize: 10, fontWeight: 700, fontFamily: "'DM Mono', monospace",
            letterSpacing: "0.8px", textTransform: "uppercase",
            padding: "8px 4px", borderRadius: 6, border: "none", cursor: "pointer",
            background: tab === item.key ? t.gold : "transparent",
            color: tab === item.key ? "#1a3a2e" : "rgba(240,237,230,0.45)",
          }}>{item.label}</button>
        ))}
      </div>

      {/* ── CONTENT ── */}
      <div className="sk-content" style={{ maxWidth: 960, margin: "0 auto", padding: "36px 24px" }}>

        {/* ─── DASHBOARD ─────────────────────────────────────────────────── */}
        {tab === "dashboard" && (
          <div className="tab-content">

            {/* Page header - boarding pass style */}
            <div style={{ ...bpCard, marginBottom: 24 }}>
              {bpHeader("Protocol Overview")}

              {/* Stats row */}
              <div className="bp-info-row" style={{ display: "flex", borderBottom: `1px solid ${t.border}` }}>
                <InfoCell label="Pool Balance" value={`${weiToEth(stats.pool_balance_wei)} GEN`} />
                <InfoCell label="Free Liquidity" value={`${weiToEth(stats.free_liquidity_wei)} GEN`} accent={t.cyan} />
                <InfoCell label="Policies Issued" value={stats.total_policies_issued} />
              </div>
              <div className="bp-info-row" style={{ display: "flex" }}>
                <InfoCell label="Premiums Collected" value={`${weiToEth(stats.total_premiums_collected_wei)} GEN`} />
                <InfoCell label="Claims Paid" value={`${weiToEth(stats.total_claims_paid_wei)} GEN`} accent="#c0765a" />
                <InfoCell label="Human Involvement" value="0 sec" accent={t.cyan} />
              </div>
            </div>

            {/* My Policies */}
            <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", marginBottom: 14 }}>
              <div style={{ fontSize: 10, fontWeight: 700, letterSpacing: "2px", textTransform: "uppercase", color: t.txt3, fontFamily: "'DM Mono', monospace" }}>
                My Policies
              </div>
              {wallet && (
                <button onClick={() => { setPolicies([]); loadPolicies(wallet); }} style={{ fontSize: 10, color: t.gold, background: "none", border: "none", cursor: "pointer", fontFamily: "'DM Mono', monospace", letterSpacing: "0.5px", textTransform: "uppercase" }}>
                  {loadingPolicies ? "Scanning chain..." : "Refresh"}
                </button>
              )}
            </div>

            {loadingPolicies ? (
              <div style={{ ...bpCard, textAlign: "center", padding: "32px 24px" }}>
                <div style={{ fontSize: 13, color: t.gold, fontFamily: "'DM Mono', monospace", marginBottom: 8 }}>Scanning chain for your policies...</div>
                <div style={{ fontSize: 11, color: t.txt3 }}>This takes 20 to 30 seconds on first load</div>
              </div>
            ) : policies.length === 0 ? (
              <div style={{ ...bpCard, textAlign: "center", padding: "40px 24px" }}>
                <div style={{ fontSize: 13, color: t.txt3, marginBottom: 12 }}>No boarding passes yet.</div>
                <button onClick={() => switchTab("buy")} style={{ ...btnGold, padding: "9px 20px", fontSize: 11 }}>
                  Buy First Policy
                </button>
              </div>
            ) : (
              <div style={{ display: "flex", flexDirection: "column", gap: 12 }}>
                {policies.map(p => (
                  <div key={p.policy_id} style={bpCard}>
                    {/* Mini boarding pass header */}
                    <div style={{
                      background: t.bp_header,
                      padding: "10px 18px",
                      display: "flex", alignItems: "center", justifyContent: "space-between",
                    }}>
                      <div style={{ display: "flex", alignItems: "center", gap: 10 }}>
                        <span style={{ fontSize: 13, fontWeight: 700, color: "#f0ede6", letterSpacing: "1px" }}>{p.flight_number}</span>
                        {statusChip(p.status)}
                        <span style={{ fontSize: 10, color: t.gold + "77", fontFamily: "'DM Mono', monospace" }}>{p.policy_id}</span>
                      </div>
                      <div style={{ fontSize: 11, color: "rgba(240,237,230,0.4)", fontFamily: "'DM Mono', monospace" }}>
                        {p.flight_date}
                      </div>
                    </div>

                    {/* Route */}
                    <div style={{ padding: "14px 18px", display: "flex", alignItems: "center", gap: 12, borderBottom: `1px solid ${t.border}`, flexWrap: "wrap" }}>
                      <div style={{ display: "flex", alignItems: "center", gap: 8, flex: 1, minWidth: 0 }}>
                        <span style={{ fontSize: 26, fontWeight: 800, color: t.gold, letterSpacing: "-1px", lineHeight: 1, flexShrink: 0 }}>{p.origin || "???"}</span>
                        <div style={{ flex: 1, display: "flex", alignItems: "center", gap: 4, minWidth: 0 }}>
                          <div style={{ height: 1.5, flex: 1, background: `repeating-linear-gradient(to right, ${t.gold}55 0px, ${t.gold}55 5px, transparent 5px, transparent 10px)` }} />
                          <span style={{ fontSize: 16, color: t.gold + "99", flexShrink: 0 }}>✈</span>
                          <div style={{ height: 1.5, flex: 1, background: `repeating-linear-gradient(to right, ${t.gold}55 0px, ${t.gold}55 5px, transparent 5px, transparent 10px)` }} />
                        </div>
                        <span style={{ fontSize: 26, fontWeight: 800, color: t.gold, letterSpacing: "-1px", lineHeight: 1, flexShrink: 0 }}>{p.destination || "???"}</span>
                      </div>
                      <div style={{ textAlign: "right", flexShrink: 0 }}>
                        <div style={{ fontSize: 10, color: t.txt3, marginBottom: 2, fontFamily: "'DM Mono', monospace" }}>Coverage</div>
                        <div style={{ fontSize: 15, fontWeight: 700, color: t.txt, letterSpacing: "-0.5px" }}>{weiToEth(p.payout_amount_wei)} GEN</div>
                        <div style={{ fontSize: 10, color: t.txt3, fontFamily: "'DM Mono', monospace" }}>Premium: {weiToEth(p.premium_paid_wei)} GEN</div>
                      </div>
                    </div>

                    {/* Info row */}
                    <div style={{ padding: "10px 18px", display: "flex", alignItems: "center", justifyContent: "space-between", gap: 16 }}>
                      <div style={{ fontSize: 11, color: t.txt3, fontFamily: "'DM Mono', monospace" }}>
                        {p.delay_threshold_minutes}min threshold &nbsp;·&nbsp; {getMultiplier(p.delay_threshold_minutes)}x multiplier
                      </div>
                      {(() => {
                        const st = (p.status || "").toLowerCase().trim();
                        const cr = (p.claim_reason || '').toLowerCase(); const isFinalized = cr.includes('verdict: denied') || cr.includes('verdict: valid') || cr.includes('verdict: approved') || (p.status || '').toLowerCase().trim() === 'denied' || (p.status || '').toLowerCase().trim() === 'claimed'; const hasClaim = isFinalized;
                        if (st === "active" && !hasClaim) return (
                          <button onClick={() => { setClaimPolicyId(p.policy_id); switchTab("claim"); }} style={{ ...btnPrimary, padding: "6px 14px", fontSize: 10 }}>
                            File Claim
                          </button>
                        );
                        if (st === "approved") return (
                          <button onClick={() => handleCollectPayout(p.policy_id)} style={{ ...btnGold, padding: "6px 14px", fontSize: 10, opacity: collectTxState[p.policy_id] === "submitting" ? 0.5 : 1 }}>
                            {collectTxState[p.policy_id] === "confirmed" ? "Collected!" : collectTxState[p.policy_id] === "submitting" ? "Processing..." : "Collect Payout"}
                          </button>
                        );
                        if (st === "claimed") return (
                          <span style={{ fontSize: 11, fontWeight: 700, color: "#9de0c4", fontFamily: "'DM Mono', monospace" }}>
                            + {weiToEth(p.payout_amount_wei)} GEN received
                          </span>
                        );
                        if (st === "denied" || hasClaim) return (
                          <span style={{ fontSize: 11, fontWeight: 700, color: "#c0765a", fontFamily: "'DM Mono', monospace" }}>
                            Claim Denied
                          </span>
                        );
                        return null;
                      })()}
                    </div>

                    {p.claim_reason && (
                      <div style={{
                        margin: "0 18px 14px",
                        padding: "10px 14px",
                        background: t.bp_header + "88",
                        borderRadius: 6,
                        borderLeft: `3px solid ${( p.status || '' ).toLowerCase().trim() === "claimed" ? "#9de0c4" : ( p.status || '' ).toLowerCase().trim() === "denied" ? "#c0765a" : t.gold}`,
                        fontSize: 11, color: t.txt2, lineHeight: 1.65, fontFamily: "'DM Mono', monospace",
                      }}>
                        <span style={{ fontWeight: 700, color: ( p.status || '' ).toLowerCase().trim() === "claimed" ? "#9de0c4" : ( p.status || '' ).toLowerCase().trim() === "denied" ? "#c0765a" : t.gold }}>
                          {( p.status || '' ).toLowerCase().trim() === "claimed" ? "APPROVED" : ( p.status || '' ).toLowerCase().trim() === "denied" ? "DENIED" : "INCONCLUSIVE"}:{" "}
                        </span>
                        {p.claim_reason.split("|").find(s => s.includes("Reasoning"))?.replace("Reasoning:", "").trim() || p.claim_reason.slice(0, 140)}
                      </div>
                    )}
                  </div>
                ))}
              </div>
            )}
          </div>
        )}

        {/* ─── MY POLICIES (tab="policies") ─────────────────────────────────── */}
        {tab === "policies" && (
          <div className="tab-content">
            <div style={{ marginBottom: 28 }}>
              <div style={{ fontSize: 11, fontWeight: 700, letterSpacing: "2px", textTransform: "uppercase", color: t.gold, marginBottom: 6, fontFamily: "'DM Mono', monospace" }}>My Policies</div>
              <p style={{ fontSize: 14, color: t.txt2 }}>Your full policy and claim history on this contract.</p>
            </div>
            {!wallet ? (
              <div style={{ ...bpCard, textAlign: "center", color: t.txt3, fontSize: 13, padding: "40px 24px" }}>
                Connect your wallet to view your policies.
              </div>
            ) : policies.length === 0 ? (
              <div style={{ ...bpCard, textAlign: "center", color: t.txt3, fontSize: 13, padding: "40px 24px" }}>
                No policies found.{" "}
                <button onClick={() => switchTab("buy")} style={{ background: "none", border: "none", color: t.gold, cursor: "pointer", fontFamily: "inherit", fontSize: 13 }}>Buy your first policy</button>
              </div>
            ) : (
              <div style={{ display: "flex", flexDirection: "column", gap: 10 }}>
                {["active", "claimed", "denied"].map(statusGroup => {
                  const group = policies.filter(p => (p.status || '').toLowerCase().trim() === statusGroup);
                  if (!group.length) return null;
                  return (
                    <div key={statusGroup}>
                      <div style={{ fontSize: 9, fontWeight: 700, letterSpacing: "2px", textTransform: "uppercase", color: statusGroup === "active" ? t.gold : statusGroup === "claimed" ? "#9de0c4" : "#c0765a", marginBottom: 10, marginTop: 16, fontFamily: "'DM Mono', monospace" }}>
                        {statusGroup.toUpperCase()} ({group.length})
                      </div>
                      {group.map(p => {
                        return (
                          <div key={p.policy_id} style={{ ...bpCard, marginBottom: 10 }}>
                            <div style={{ background: t.bp_header, padding: "10px 18px", display: "flex", alignItems: "center", justifyContent: "space-between" }}>
                              <div style={{ display: "flex", alignItems: "center", gap: 10 }}>
                                <span style={{ fontSize: 13, fontWeight: 700, color: "#f0ede6", letterSpacing: "0.8px" }}>{p.flight_number}</span>
                                {statusChip(p.status)}
                                <span style={{ fontSize: 10, color: t.gold + "66", fontFamily: "'DM Mono', monospace" }}>{p.policy_id}</span>
                              </div>
                              <span style={{ fontSize: 11, color: "rgba(240,237,230,0.4)", fontFamily: "'DM Mono', monospace" }}>{p.flight_date}</span>
                            </div>
                            <div style={{ padding: "14px 18px", display: "flex", alignItems: "center", justifyContent: "space-between", gap: 16, flexWrap: "wrap" }}>
                              <div style={{ flex: 1, minWidth: 0 }}>
                                <div style={{ fontSize: 12, color: t.txt2, marginBottom: 5, fontFamily: "'DM Mono', monospace" }}>
                                  {p.origin} to {p.destination} &nbsp; {p.delay_threshold_minutes}min threshold
                                </div>
                                {p.policy_terms && (
                                  <div style={{ fontSize: 11, color: t.txt3, lineHeight: 1.6, fontStyle: "italic" }}>
                                    "{p.policy_terms.length > 140 ? p.policy_terms.slice(0, 140) + "..." : p.policy_terms}"
                                  </div>
                                )}
                                {p.claim_reason && (
                                  <div style={{ marginTop: 10, padding: "10px 14px", background: t.bp_header + "66", borderRadius: 6, borderLeft: `3px solid ${( p.status || '' ).toLowerCase().trim() === "claimed" ? "#9de0c4" : ( p.status || '' ).toLowerCase().trim() === "denied" ? "#c0765a" : t.gold}`, fontSize: 11, color: t.txt2, lineHeight: 1.65, fontFamily: "'DM Mono', monospace" }}>
                                    <span style={{ fontWeight: 700, color: ( p.status || '' ).toLowerCase().trim() === "claimed" ? "#9de0c4" : ( p.status || '' ).toLowerCase().trim() === "denied" ? "#c0765a" : t.gold }}>
                                      {( p.status || '' ).toLowerCase().trim() === "claimed" ? "APPROVED" : ( p.status || '' ).toLowerCase().trim() === "denied" ? "DENIED" : "INCONCLUSIVE"}:{" "}
                                    </span>
                                    {p.claim_reason.split("|").find(s => s.includes("Reasoning"))?.replace("Reasoning:", "").trim() || p.claim_reason.slice(0, 160)}
                                  </div>
                                )}
                              </div>
                              <div style={{ textAlign: "right", flexShrink: 0 }}>
                                <div style={{ fontSize: 10, color: t.txt3, marginBottom: 3, fontFamily: "'DM Mono', monospace" }}>Coverage</div>
                                <div style={{ fontSize: 20, fontWeight: 700, color: t.txt, letterSpacing: "-0.5px", marginBottom: 3 }}>{weiToEth(p.payout_amount_wei)} GEN</div>
                                <div style={{ fontSize: 10, color: t.txt3, fontFamily: "'DM Mono', monospace" }}>Premium: {weiToEth(p.premium_paid_wei)} GEN</div>
                                {( p.status || '' ).toLowerCase().trim() === "claimed" && (
                                  <div style={{ fontSize: 11, fontWeight: 700, color: "#9de0c4", marginTop: 5, fontFamily: "'DM Mono', monospace" }}>
                                    + {weiToEth(p.payout_amount_wei)} GEN received
                                  </div>
                                )}
                                {( p.status || '' ).toLowerCase().trim() === "active" && (
                                  <button onClick={() => { setClaimPolicyId(p.policy_id); switchTab("claim"); }} style={{ ...btnPrimary, marginTop: 8, padding: "6px 14px", fontSize: 10 }}>
                                    File Claim
                                  </button>
                                )}
                              </div>
                            </div>
                          </div>
                        );
                      })}
                    </div>
                  );
                })}
              </div>
            )}
          </div>
        )}

        {/* ─── BUY POLICY ────────────────────────────────────────────────── */}
        {tab === "buy" && (
          <div className="tab-content">
            <div style={{ marginBottom: 28 }}>
              <div style={{ fontSize: 11, fontWeight: 700, letterSpacing: "2px", textTransform: "uppercase", color: t.gold, marginBottom: 6, fontFamily: "'DM Mono', monospace" }}>
                Issue Policy
              </div>
              <h2 style={{ fontSize: 24, fontWeight: 700, letterSpacing: "-0.5px", marginBottom: 5 }}>Buy Flight Insurance</h2>
              <p style={{ fontSize: 13, color: t.txt2 }}>Set your terms. Pay your premium. The AI handles the rest.</p>
            </div>

            <div className="sk-two-col" style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 16 }}>
              {/* Left: form */}
              <div style={{ display: "flex", flexDirection: "column", gap: 14 }}>
                {/* Flight details boarding pass card */}
                <div style={bpCard}>
                  {bpHeader("Flight Details")}
                  <div style={{ padding: "20px 22px" }}>
                    <div className="sk-flight-grid" style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 12, marginBottom: 14 }}>
                      <div>
                        <span style={label}>Flight No.</span>
                        <input style={inp} placeholder="LH490" value={buyForm.flightNumber}
                          onChange={e => setBuyForm(f => ({ ...f, flightNumber: e.target.value }))} />
                      </div>
                      <div>
                        <span style={label}>Date</span>
                        <input style={{ ...inp, appearance: "none", WebkitAppearance: "none" }} type="date" value={buyForm.flightDate}
                          onChange={e => setBuyForm(f => ({ ...f, flightDate: e.target.value }))} />
                      </div>
                    </div>
                    <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 12, marginBottom: 18 }}>
                      <div>
                        <span style={label}>Origin</span>
                        <input style={inp} placeholder="FRA" maxLength={3} value={buyForm.origin}
                          onChange={e => setBuyForm(f => ({ ...f, origin: e.target.value.toUpperCase() }))} />
                      </div>
                      <div>
                        <span style={label}>Destination</span>
                        <input style={inp} placeholder="LOS" maxLength={3} value={buyForm.destination}
                          onChange={e => setBuyForm(f => ({ ...f, destination: e.target.value.toUpperCase() }))} />
                      </div>
                    </div>
                    <span style={label}>Delay Threshold</span>
                    <div style={{ display: "grid", gridTemplateColumns: "repeat(4,1fr)", gap: 8 }}>
                      {[60, 90, 120, 180].map(m => (
                        <button key={m} onClick={() => setBuyForm(f => ({ ...f, threshold: m }))} style={{
                          padding: "10px 0", borderRadius: 6, fontFamily: "'DM Mono', monospace",
                          fontSize: 12, fontWeight: 700, cursor: "pointer",
                          background: buyForm.threshold === m ? t.bp_header : "transparent",
                          border: `1px solid ${buyForm.threshold === m ? t.gold : t.border}`,
                          color: buyForm.threshold === m ? t.gold : t.txt3,
                          transition: "all 0.15s",
                        }}>{m}m</button>
                      ))}
                    </div>
                  </div>
                </div>

                {/* Policy terms */}
                <div style={bpCard}>
                  {bpHeader("Policy Terms")}
                  <div style={{ padding: "18px 22px" }}>
                    <span style={label}>Plain-English Terms (the AI reads this)</span>
                    <textarea style={{ ...inp, height: 80, resize: "none", lineHeight: 1.6 }}
                      value={buyForm.terms}
                      onChange={e => setBuyForm(f => ({ ...f, terms: e.target.value }))}
                      placeholder="Describe when you should be paid out..." />
                    <div style={{ fontSize: 11, color: t.txt3, marginTop: 8, lineHeight: 1.6 }}>
                      Be specific. The AI will match actual flight data against exactly what you write here.
                    </div>
                  </div>
                </div>
              </div>

              {/* Right: summary + pay */}
              <div style={{ display: "flex", flexDirection: "column", gap: 14 }}>
                <div style={bpCard}>
                  {bpHeader("Coverage Summary")}

                  {/* Route preview */}
                  <div style={{ padding: "18px 22px", display: "flex", alignItems: "center", gap: 10, borderBottom: `1px solid ${t.border}` }}>
                    <span style={{ fontSize: 32, fontWeight: 800, color: t.gold, letterSpacing: "-1px" }}>{buyForm.origin || "???"}</span>
                    <div style={{ flex: 1, display: "flex", alignItems: "center", gap: 6 }}>
                      <div style={{ height: 1.5, flex: 1, background: `repeating-linear-gradient(to right, ${t.gold}44 0px, ${t.gold}44 5px, transparent 5px, transparent 10px)` }} />
                      <span style={{ fontSize: 18, color: t.gold + "88" }}>✈</span>
                      <div style={{ height: 1.5, flex: 1, background: `repeating-linear-gradient(to right, ${t.gold}44 0px, ${t.gold}44 5px, transparent 5px, transparent 10px)` }} />
                    </div>
                    <span style={{ fontSize: 32, fontWeight: 800, color: t.gold, letterSpacing: "-1px" }}>{buyForm.destination || "???"}</span>
                  </div>

                  <div style={{ padding: "16px 22px" }}>
                    <span style={label}>Premium (GEN)</span>
                    {(() => {
                      const freeLiq = parseFloat(weiToEth(stats.free_liquidity_wei || "0"));
                      const maxPremium = (freeLiq / getMultiplier(buyForm.threshold)).toFixed(4);
                      const currentPayout = parseFloat(buyForm.premium || 0) * getMultiplier(buyForm.threshold);
                      const exceedsLiquidity = currentPayout > freeLiq;
                      return (
                        <>
                          <input style={{ ...inp, fontSize: 24, fontWeight: 700, letterSpacing: "-0.5px", padding: "12px 14px", marginBottom: 8, borderColor: exceedsLiquidity ? "#8b3e2e" : undefined }}
                            type="number" step="0.001" min="0.001" max={maxPremium}
                            value={buyForm.premium}
                            onChange={e => setBuyForm(f => ({ ...f, premium: e.target.value }))} />
                          {freeLiq > 0 && !exceedsLiquidity && (
                            <div style={{ fontSize: 10, color: t.txt3, marginBottom: 14, fontFamily: "'DM Mono', monospace" }}>
                              Max: <span style={{ color: t.gold }}>{maxPremium} GEN</span> based on pool liquidity
                            </div>
                          )}
                          {exceedsLiquidity && (
                            <div style={{ background: "rgba(139,62,46,0.1)", border: "1px solid rgba(139,62,46,0.3)", borderRadius: 7, padding: "10px 14px", marginBottom: 14, fontSize: 11, color: "#c0765a", lineHeight: 1.6 }}>
                              Coverage of {currentPayout.toFixed(4)} GEN exceeds pool liquidity. Reduce premium to {maxPremium} GEN.
                            </div>
                          )}
                        </>
                      );
                    })()}

                    {/* Summary cells */}
                    <div style={{ border: `1px solid ${t.border}`, borderRadius: 8, overflow: "hidden", marginBottom: 16 }}>
                      {[
                        { label: "Premium paid", value: `${buyForm.premium} GEN` },
                        { label: "Multiplier", value: `${getMultiplier(buyForm.threshold)}x` },
                        { label: "Flight", value: buyForm.flightNumber.toUpperCase() || "TBD" },
                        { label: "Threshold", value: `${buyForm.threshold} min delay` },
                      ].map((row, i) => (
                        <div key={row.label} style={{ display: "flex", justifyContent: "space-between", padding: "10px 14px", borderBottom: i < 3 ? `1px solid ${t.border}` : "none" }}>
                          <span style={{ fontSize: 11, color: t.txt3, fontFamily: "'DM Mono', monospace" }}>{row.label}</span>
                          <span style={{ fontSize: 11, fontWeight: 700, color: t.txt, fontFamily: "'DM Mono', monospace" }}>{row.value}</span>
                        </div>
                      ))}
                    </div>

                    {/* Payout total */}
                    <div style={{ background: t.bp_header, borderRadius: 8, padding: "14px 16px", marginBottom: 16, display: "flex", justifyContent: "space-between", alignItems: "center" }}>
                      <span style={{ fontSize: 11, color: "rgba(240,237,230,0.5)", fontFamily: "'DM Mono', monospace" }}>Payout if delayed</span>
                      <span style={{ fontSize: 20, fontWeight: 800, color: t.gold, letterSpacing: "-0.5px" }}>
                        {(parseFloat(buyForm.premium || 0) * getMultiplier(buyForm.threshold)).toFixed(4)} GEN
                      </span>
                    </div>

                    {(() => {
                      const today = new Date().toISOString().split("T")[0];
                      const isNotFuture = buyForm.flightDate && buyForm.flightDate <= today;
                      const exceedsLiq = wallet && parseFloat(buyForm.premium || 0) * getMultiplier(buyForm.threshold) > parseFloat(weiToEth(stats.free_liquidity_wei || "0"));
                      const isDisabled = wallet && (!buyForm.flightNumber || !buyForm.flightDate || exceedsLiq || isNotFuture);
                      return (
                        <>
                          {isNotFuture && buyForm.flightDate && (
                            <div style={{ background: "rgba(139,62,46,0.1)", border: "1px solid rgba(139,62,46,0.25)", borderRadius: 7, padding: "10px 14px", marginBottom: 12, fontSize: 11, color: "#c0765a", lineHeight: 1.6 }}>
                              Policies cannot be purchased for same-day flights. Please select a flight date from tomorrow onwards.
                            </div>
                          )}
                          <button onClick={!wallet ? connectWallet : handleBuyPolicy}
                            style={{ ...btnGold, width: "100%", padding: "13px", opacity: isDisabled ? 0.4 : 1 }}
                            disabled={isDisabled}>
                            {!wallet ? "Connect Wallet" : buyTxState === "submitted" || buyTxState === "consensus" ? "Processing..." : buyTxState === "done" ? "Policy Issued!" : "Buy Policy"}
                          </button>
                        </>
                      );
                    })()}
                  </div>
                </div>

                {buyTxState && (
                  <div style={bpCard}>
                    {bpHeader("Transaction Status")}
                    <div style={{ padding: "18px 22px" }}>
                      <TxStatus state={buyTxState} hash={buyTxHash} t={t} />
                      {newPolicyId && buyTxState === "done" && (
                        <div style={{ marginTop: 16, padding: "14px 16px", background: t.bp_header, border: `1px solid ${t.gold}33`, borderRadius: 8 }}>
                          <div style={{ fontSize: 10, color: t.gold + "99", fontWeight: 700, letterSpacing: "1px", textTransform: "uppercase", marginBottom: 5, fontFamily: "'DM Mono', monospace" }}>Policy Issued</div>
                          <div style={{ fontSize: 16, color: t.gold, fontWeight: 700, fontFamily: "'DM Mono', monospace" }}>{newPolicyId}</div>
                          <div style={{ fontSize: 11, color: "rgba(240,237,230,0.4)", marginTop: 4 }}>Save this ID to file a claim later</div>
                        </div>
                      )}
                    </div>
                  </div>
                )}

                <div style={{ ...bpCard, border: `1px solid ${t.gold}22` }}>
                  <div style={{ background: t.bp_header, padding: "10px 22px" }}>
                    <div style={{ fontSize: 10, fontWeight: 700, letterSpacing: "1.2px", textTransform: "uppercase", color: t.gold, fontFamily: "'DM Mono', monospace" }}>How Claims Work</div>
                  </div>
                  <div style={{ padding: "14px 22px", fontSize: 12, color: t.txt2, lineHeight: 1.8 }}>
                    When you file a claim, the contract fetches live flight data and passes it to an LLM inside GenLayer consensus. The AI reads your policy terms against the actual flight record. If the delay threshold is met, your payout transfers automatically. No adjuster, no waiting, no approval.
                  </div>
                </div>
              </div>
            </div>
          </div>
        )}

        {/* ─── FILE CLAIM ─────────────────────────────────────────────────── */}
        {tab === "claim" && (
          <div className="tab-content">
            <div style={{ marginBottom: 28 }}>
              <div style={{ fontSize: 11, fontWeight: 700, letterSpacing: "2px", textTransform: "uppercase", color: t.gold, marginBottom: 6, fontFamily: "'DM Mono', monospace" }}>
                Claim
              </div>
              <h2 style={{ fontSize: 24, fontWeight: 700, letterSpacing: "-0.5px", marginBottom: 5 }}>File a Claim</h2>
              <p style={{ fontSize: 13, color: t.txt2 }}>The AI evaluates your claim against live flight data. Automatic payout if valid.</p>
            </div>

            {/* Timing advisory */}
            <div style={{ ...bpCard, marginBottom: 20, borderLeft: `3px solid ${t.gold}` }}>
              <div style={{ padding: "12px 18px", fontSize: 12, color: t.txt2, lineHeight: 1.7 }}>
                <span style={{ fontWeight: 700, color: t.gold, fontFamily: "'DM Mono', monospace" }}>BEST TIME TO FILE:</span> A few minutes before takeoff, during the flight, or shortly after landing. Once a flight has been on the ground for an extended period, data availability cannot be guaranteed. If you receive an inconclusive result, your policy remains active and you can retry.
              </div>
            </div>

            <div className="sk-two-col" style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 16 }}>
              <div style={{ display: "flex", flexDirection: "column", gap: 14 }}>
                <div style={bpCard}>
                  {bpHeader("Select Policy")}
                  <div style={{ padding: "18px 22px" }}>
                    <span style={label}>Policy ID</span>
                    <input style={{ ...inp, marginBottom: 16 }} placeholder="SKD-000021"
                      value={claimPolicyId}
                      onChange={e => setClaimPolicyId(e.target.value)} />

                    <div style={{ fontSize: 10, color: t.txt3, marginBottom: 10, letterSpacing: "0.5px", textTransform: "uppercase", fontFamily: "'DM Mono', monospace" }}>Or select an active policy:</div>
                    <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
                      {policies.filter(p => {
                        const st = (p.status || "").toLowerCase().trim();
                        const cr = (p.claim_reason || '').toLowerCase(); const isFinalized = cr.includes('verdict: denied') || cr.includes('verdict: valid') || cr.includes('verdict: approved') || (p.status || '').toLowerCase().trim() === 'denied' || (p.status || '').toLowerCase().trim() === 'claimed'; const hasClaim = isFinalized;
                        return st === "active" && !hasClaim;
                      }).map(p => (
                        <button key={p.policy_id} onClick={() => setClaimPolicyId(p.policy_id)} style={{
                          background: claimPolicyId === p.policy_id ? t.bp_header : "transparent",
                          border: `1px solid ${claimPolicyId === p.policy_id ? t.gold + "66" : t.border}`,
                          borderRadius: 8, padding: "12px 14px", cursor: "pointer",
                          textAlign: "left", fontFamily: "inherit", transition: "all 0.15s",
                        }}>
                          <div style={{ display: "flex", alignItems: "center", gap: 8, marginBottom: 3 }}>
                            <span style={{ fontSize: 13, fontWeight: 700, color: claimPolicyId === p.policy_id ? t.gold : t.txt }}>{p.flight_number}</span>
                            <span style={{ fontSize: 10, color: t.txt3, fontFamily: "'DM Mono', monospace" }}>{p.origin} to {p.destination}</span>
                          </div>
                          <div style={{ fontSize: 10, color: t.txt3, fontFamily: "'DM Mono', monospace", marginBottom: 3 }}>
                            {p.policy_id} &nbsp; {p.flight_date} &nbsp; {p.delay_threshold_minutes}min
                          </div>
                          <div style={{ fontSize: 11, fontWeight: 700, color: t.gold, fontFamily: "'DM Mono', monospace" }}>
                            {weiToEth(p.payout_amount_wei)} GEN coverage
                          </div>
                        </button>
                      ))}
                      {policies.filter(p => {
                        const st = (p.status || "").toLowerCase().trim();
                        const cr = (p.claim_reason || '').toLowerCase(); const isFinalized = cr.includes('verdict: denied') || cr.includes('verdict: valid') || cr.includes('verdict: approved') || (p.status || '').toLowerCase().trim() === 'denied' || (p.status || '').toLowerCase().trim() === 'claimed'; const hasClaim = isFinalized;
                        return st === "active" && !hasClaim;
                      }).length === 0 && (
                        <div style={{ fontSize: 12, color: t.txt3, textAlign: "center", padding: "20px 0", fontFamily: "'DM Mono', monospace" }}>
                          No active policies found
                        </div>
                      )}
                    </div>
                  </div>
                </div>

                <button onClick={!wallet ? connectWallet : handleFileClaim}
                  style={{ ...btnGold, width: "100%", padding: "13px", fontSize: 12 }}
                  disabled={!claimPolicyId}>
                  {!wallet ? "Connect Wallet" : `File Claim on ${claimPolicyId || "..."}`}
                </button>
              </div>

              <div style={{ display: "flex", flexDirection: "column", gap: 14 }}>
                {claimTxState && (
                  <div style={bpCard}>
                    {bpHeader("Claim Evaluation")}
                    <div style={{ padding: "18px 22px" }}>
                      <TxStatus state={claimTxState} hash={claimTxHash} verdict={claimVerdict} t={t} />
                      {claimVerdict?.valid && (
                        <button onClick={() => handleCollectPayout(claimPolicyId)} style={{ ...btnGold, width: "100%", marginTop: 14 }}>
                          {collectTxState[claimPolicyId] === "confirmed" ? "Payout Collected!" : collectTxState[claimPolicyId] === "submitting" ? "Processing..." : `Collect ${claimVerdict.payout} GEN`}
                        </button>
                      )}
                    </div>
                  </div>
                )}

                {!claimTxState && (
                  <div style={bpCard}>
                    {bpHeader("What Happens When You File")}
                    <div style={{ padding: "6px 22px 18px" }}>
                      {[
                        { num: "01", title: "Tx submitted to GenLayer", desc: "Your claim transaction enters the consensus network." },
                        { num: "02", title: "AI fetches live flight data", desc: "The contract retrieves real-time flight status directly onchain from live aviation data sources." },
                        { num: "03", title: "LLM evaluates your policy", desc: "AI reads your plain-English terms against the actual flight record." },
                        { num: "04", title: "Instant payout if valid", desc: "GEN transfers to your wallet automatically. No human in the loop." },
                      ].map((step, i) => (
                        <div key={step.title} style={{
                          display: "flex", alignItems: "flex-start", gap: 14,
                          padding: "14px 0",
                          borderBottom: i < 3 ? `1px solid ${t.border}` : "none",
                        }}>
                          <div style={{
                            width: 34, height: 34, borderRadius: 8, flexShrink: 0,
                            background: t.bp_header,
                            border: `1px solid ${t.gold}33`,
                            display: "flex", alignItems: "center", justifyContent: "center",
                            fontSize: 11, fontWeight: 700, color: t.gold, letterSpacing: "0.5px",
                            fontFamily: "'DM Mono', monospace",
                          }}>{step.num}</div>
                          <div style={{ flex: 1 }}>
                            <div style={{ fontSize: 12, fontWeight: 700, color: t.txt, marginBottom: 4 }}>{step.title}</div>
                            <div style={{ fontSize: 12, color: t.txt2, lineHeight: 1.65 }}>{step.desc}</div>
                          </div>
                        </div>
                      ))}
                    </div>
                  </div>
                )}
              </div>
            </div>
          </div>
        )}

        {/* ─── LP POOL ─────────────────────────────────────────────────────── */}
        {tab === "lp" && (
          <div className="tab-content">
            <div style={{ marginBottom: 28 }}>
              <div style={{ fontSize: 11, fontWeight: 700, letterSpacing: "2px", textTransform: "uppercase", color: t.gold, marginBottom: 6, fontFamily: "'DM Mono', monospace" }}>
                Liquidity
              </div>
              <h2 style={{ fontSize: 24, fontWeight: 700, letterSpacing: "-0.5px", marginBottom: 5 }}>LP Pool</h2>
              <p style={{ fontSize: 13, color: t.txt2 }}>Stake GEN to fund coverage. Earn premiums. The AI manages risk.</p>
            </div>

            <div className="sk-two-col" style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 16 }}>
              <div style={{ display: "flex", flexDirection: "column", gap: 14 }}>

                {/* Stake */}
                <div style={bpCard}>
                  {bpHeader("Stake GEN")}
                  <div style={{ padding: "18px 22px" }}>
                    <span style={label}>Amount to stake (GEN)</span>
                    <input style={{ ...inp, fontSize: 24, fontWeight: 700, letterSpacing: "-0.5px", padding: "12px 14px", marginBottom: 14 }}
                      type="number" step="0.1" min="0.1"
                      value={lpAmount}
                      onChange={e => setLpAmount(e.target.value)} />

                    <div style={{ border: `1px solid ${t.border}`, borderRadius: 8, overflow: "hidden", marginBottom: 16 }}>
                      {[
                        { label: "Your current stake", value: `${lpEarnings ? weiToEth(String(lpEarnings.amount_staked_wei || 0)) : "0.0000"} GEN` },
                        { label: "Adding", value: `${lpAmount} GEN` },
                        { label: "Coverage backed", value: `${((parseFloat(lpEarnings ? weiToEth(String(lpEarnings.amount_staked_wei || 0)) : "0") + parseFloat(lpAmount || 0)) * 0.8).toFixed(4)} GEN` },
                        { label: "Lock period", value: "None" },
                      ].map((row, i) => (
                        <div key={row.label} style={{ display: "flex", justifyContent: "space-between", padding: "10px 14px", borderBottom: i < 3 ? `1px solid ${t.border}` : "none" }}>
                          <span style={{ fontSize: 11, color: t.txt3, fontFamily: "'DM Mono', monospace" }}>{row.label}</span>
                          <span style={{ fontSize: 11, fontWeight: 700, color: t.txt, fontFamily: "'DM Mono', monospace" }}>{row.value}</span>
                        </div>
                      ))}
                    </div>

                    <button onClick={!wallet ? connectWallet : handleFundPool} style={{ ...btnGold, width: "100%", padding: "13px" }}>
                      {!wallet ? "Connect Wallet" : lpTxState === "submitting" ? "Submitting..." : lpTxState === "confirmed" ? "Staked!" : "Stake GEN"}
                    </button>

                    {lpTxState === "confirmed" && (
                      <div style={{ marginTop: 10, padding: "12px 14px", background: t.bp_header, border: `1px solid ${t.gold}22`, borderRadius: 8, fontSize: 12, color: t.gold, textAlign: "center", fontFamily: "'DM Mono', monospace" }}>
                        {lpAmount} GEN staked. You are now earning premiums.
                      </div>
                    )}
                  </div>
                </div>

                {/* Withdraw */}
                <div style={bpCard}>
                  {bpHeader("Withdraw GEN")}
                  <div style={{ padding: "18px 22px" }}>
                    <span style={label}>Amount to withdraw (GEN)</span>
                    <input style={{ ...inp, fontSize: 24, fontWeight: 700, letterSpacing: "-0.5px", padding: "12px 14px", marginBottom: 10 }}
                      type="number" step="0.1" min="0.1"
                      value={withdrawAmount || ""}
                      onChange={e => setWithdrawAmount(e.target.value)} />

                    <div style={{ fontSize: 11, color: t.txt2, marginBottom: 10, lineHeight: 1.6, fontFamily: "'DM Mono', monospace" }}>
                      Available: <span style={{ color: t.gold, fontWeight: 700 }}>
                        {lpEarnings ? weiToEth(String(Math.min(Number(lpEarnings.amount_staked_wei || 0), Number(stats.free_liquidity_wei || 0)))) : "0.0000"} GEN
                      </span>
                      <span style={{ fontSize: 10, color: t.txt3, marginLeft: 6 }}>(stake: {lpEarnings ? weiToEth(String(lpEarnings.amount_staked_wei || 0)) : "0.0000"} GEN)</span>
                    </div>

                    <div style={{ padding: "10px 14px", background: t.bp_header + "88", border: `1px solid ${t.border}`, borderRadius: 7, marginBottom: 14, fontSize: 11, color: t.txt2, lineHeight: 1.7 }}>
                      Token transfers on Skyde typically finalize within 30 to 45 minutes on testnet. You can safely close this page after submitting.
                    </div>

                    <button onClick={!wallet ? connectWallet : handleWithdraw} style={{ ...btnPrimary, width: "100%", padding: "13px" }}>
                      {!wallet ? "Connect Wallet" : withdrawTxState === "submitting" ? "Processing..." : withdrawTxState === "confirmed" ? "Withdrawal Submitted!" : "Withdraw GEN"}
                    </button>

                    {withdrawTxState === "confirmed" && (
                      <div style={{ marginTop: 10, padding: "12px 14px", background: t.bp_header, border: `1px solid #9de0c422`, borderRadius: 8, fontSize: 12, color: "#9de0c4", fontFamily: "'DM Mono', monospace" }}>
                        Withdrawal submitted. Your GEN will arrive within 30 to 45 minutes on testnet.
                      </div>
                    )}
                  </div>
                </div>

                {/* Claim Earnings */}
                {wallet && lpEarnings && Number(lpEarnings.earnings_wei || 0) > 0 && (
                  <div style={bpCard}>
                    {bpHeader("Claim Earnings")}
                    <div style={{ padding: "18px 22px" }}>
                      <div style={{ fontSize: 13, color: t.txt2, marginBottom: 12 }}>
                        You have <span style={{ color: t.gold, fontWeight: 700 }}>{weiToEth(String(lpEarnings.earnings_wei))} GEN</span> in uncollected earnings from premiums.
                      </div>
                      <div style={{ padding: "10px 14px", background: t.bp_header + "88", border: `1px solid ${t.border}`, borderRadius: 7, marginBottom: 14, fontSize: 11, color: t.txt2, lineHeight: 1.7 }}>
                        Token transfers on Skyde typically finalize within 30 to 45 minutes on testnet. You can safely close this page after submitting.
                      </div>
                      <button onClick={handleClaimEarnings} style={{ ...btnGold, width: "100%", padding: "13px" }}>
                        {earningsTxState === "submitting" ? "Processing..." : earningsTxState === "confirmed" ? "Submitted!" : `Collect ${weiToEth(String(lpEarnings.earnings_wei))} GEN`}
                      </button>
                      {earningsTxState === "confirmed" && (
                        <div style={{ marginTop: 10, padding: "12px 14px", background: t.bp_header, border: `1px solid #9de0c422`, borderRadius: 8, fontSize: 12, color: "#9de0c4", fontFamily: "'DM Mono', monospace" }}>
                          Earnings claim submitted. Your GEN will arrive within 30 to 45 minutes.
                        </div>
                      )}
                    </div>
                  </div>
                )}
              </div>

              {/* Right: pool health */}
              <div style={{ display: "flex", flexDirection: "column", gap: 14 }}>
                <div style={bpCard}>
                  {bpHeader("Pool Health")}
                  <div style={{ padding: "6px 0 6px" }}>
                    {[
                      { label: "Total pool balance", value: `${weiToEth(stats.pool_balance_wei)} GEN`, color: t.txt },
                      { label: "Free liquidity", value: `${weiToEth(stats.free_liquidity_wei)} GEN`, color: "#9de0c4" },
                      { label: "Active coverage locked", value: `${(weiToEth(stats.pool_balance_wei) - weiToEth(stats.free_liquidity_wei)).toFixed(4)} GEN`, color: t.gold },
                      { label: "Reserve ratio", value: "20%", color: t.txt },
                      { label: "Claims paid lifetime", value: `${weiToEth(stats.total_claims_paid_wei)} GEN`, color: "#c0765a" },
                      { label: "Premiums collected lifetime", value: `${weiToEth(stats.total_premiums_collected_wei)} GEN`, color: t.txt },
                      { label: "Your earnings", value: wallet ? (lpEarnings ? `${weiToEth(String(lpEarnings.earnings_wei || 0))} GEN` : "Loading...") : "Connect wallet", color: "#9de0c4" },
                      { label: "Your stake", value: wallet ? (lpEarnings ? `${weiToEth(String(lpEarnings.amount_staked_wei || 0))} GEN` : "Loading...") : "Connect wallet", color: t.gold },
                    ].map((row, i) => (
                      <div key={row.label} style={{ display: "flex", justifyContent: "space-between", padding: "12px 22px", borderBottom: i < 7 ? `1px solid ${t.border}` : "none" }}>
                        <span style={{ fontSize: 11, color: t.txt3, fontFamily: "'DM Mono', monospace" }}>{row.label}</span>
                        <span style={{ fontSize: 11, fontWeight: 700, color: row.color, fontFamily: "'DM Mono', monospace" }}>{row.value}</span>
                      </div>
                    ))}
                  </div>
                </div>

                {/* Barcode + risk model */}
                <div style={bpCard}>
                  <div style={{ background: t.bp_header, padding: "10px 22px", display: "flex", alignItems: "center", justifyContent: "space-between" }}>
                    <div style={{ fontSize: 10, fontWeight: 700, letterSpacing: "1.2px", textTransform: "uppercase", color: t.gold, fontFamily: "'DM Mono', monospace" }}>Risk Model</div>
                    <Barcode color={t.gold} height={24} />
                  </div>
                  {perfDivider}
                  <div style={{ padding: "14px 22px", fontSize: 12, color: t.txt2, lineHeight: 1.8 }}>
                    The pool maintains a 20% reserve buffer above all active coverage obligations. Premiums flow to LPs proportionally. The AI claim adjudication reduces fraudulent claims. Only verifiably delayed flights trigger payouts.
                  </div>
                </div>
              </div>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
