import { useState, useEffect } from "react";
import { createClient } from "genlayer-js";
import { testnetBradbury } from "genlayer-js/chains";

const CONTRACT_ADDRESS = "0x7Bd32394fbab5346894aC2489191E3551E26BCD5";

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
    // Rabby doesn't support wallet_getSnaps safe to ignore
    if (!e?.message?.includes("getSnaps") && e?.code !== -32601) throw e;
  }
  return client;
}

async function readContract(functionName, args = []) {
  return readClient.readContract({
    address: CONTRACT_ADDRESS,
    functionName,
    args,
    stateStatus: "accepted",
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
    setTimeout(() => reject(new Error("Transaction timed out after 8 minutes. The network may be congested — please try again.")), 480000)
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
  // Per GenLayer team: identical validatorResultHash values = unanimous consensus = success
  // txExecutionResult 1 = FINISHED_WITH_RETURN (explicit success)
  // txExecutionResult 2 with identical result hashes = also succeeded (send_tokens path)
  const execResult = receipt?.txExecutionResult;
  const resultHashes = receipt?.lastRound?.validatorResultHash || [];
  const allHashesIdentical = resultHashes.length > 0 && resultHashes.every(h => h === resultHashes[0]);
  const isNonZeroHash = resultHashes[0] && resultHashes[0] !== "0x0000000000000000000000000000000000000000000000000000000000000000";

  if (execResult === 1) return true;
  if (execResult === 2 && allHashesIdentical && isNonZeroHash) return true;

  // Fallback for studionet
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

// ─── STATUS COLORS ─────────────────────────────────────────────────────────────
const statusConfig = {
  active:   { color: "#7b6fff", bg: "rgba(123,111,255,0.1)", border: "rgba(123,111,255,0.25)", label: "Active" },
  claimed:  { color: "#20dcb4", bg: "rgba(32,220,180,0.1)",  border: "rgba(32,220,180,0.25)",  label: "Paid out" },
  denied:   { color: "#ff6b6b", bg: "rgba(255,107,107,0.1)", border: "rgba(255,107,107,0.25)", label: "Denied" },
  expired:  { color: "#888",    bg: "rgba(136,136,136,0.1)", border: "rgba(136,136,136,0.25)", label: "Expired" },
};

// ─── TX STATUS COMPONENT ───────────────────────────────────────────────────────
function TxStatus({ state, hash, verdict }) {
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
      background: "rgba(123,111,255,0.06)",
      border: "0.5px solid rgba(123,111,255,0.2)",
      borderRadius: 12,
      padding: "20px 24px",
      marginTop: 20,
    }}>
      <div style={{ fontSize: 11, fontWeight: 600, letterSpacing: "0.8px", textTransform: "uppercase", color: "#7b6fff", marginBottom: 16 }}>
        Transaction status
      </div>
      {steps.map((step, i) => {
        const done = allDone || i < current;
        const active = !allDone && i === current;
        return (
          <div key={step.key} style={{ display: "flex", alignItems: "center", gap: 12, marginBottom: 10 }}>
            <div style={{
              width: 20, height: 20, borderRadius: "50%",
              background: done ? "#20dcb4" : active ? "#7b6fff" : "rgba(255,255,255,0.06)",
              border: `1px solid ${done ? "#20dcb4" : active ? "#7b6fff" : "rgba(255,255,255,0.1)"}`,
              display: "flex", alignItems: "center", justifyContent: "center",
              fontSize: 10, flexShrink: 0,
              boxShadow: active ? "0 0 10px rgba(123,111,255,0.5)" : "none",
              transition: "all 0.4s",
            }}>
              {done ? "✓" : active ? <span style={{ animation: "spin 1s linear infinite", display: "inline-block" }}>◌</span> : ""}
            </div>
            <span style={{
              fontSize: 12,
              color: done ? "#20dcb4" : active ? "#f0f0ff" : "rgba(255,255,255,0.50)",
              fontWeight: active ? 500 : 400,
              transition: "color 0.4s",
            }}>
              {step.label}
            </span>
          </div>
        );
      })}
      {hash && (
        <div style={{ marginTop: 12, fontSize: 10, color: "rgba(255,255,255,0.55)", fontFamily: "monospace" }}>
          tx: {hash.slice(0,10)}...{hash.slice(-8)}
        </div>
      )}
      {verdict && (
        <div style={{
          marginTop: 16,
          padding: "14px 16px",
          borderRadius: 10,
          background: verdict.valid ? "rgba(32,220,180,0.08)" : verdict.inconclusive ? "rgba(255,200,50,0.08)" : "rgba(255,107,107,0.08)",
          border: `0.5px solid ${verdict.valid ? "rgba(32,220,180,0.25)" : verdict.inconclusive ? "rgba(255,200,50,0.25)" : "rgba(255,107,107,0.25)"}`,
        }}>
          <div style={{ fontSize: 10, fontWeight: 600, letterSpacing: "0.6px", textTransform: "uppercase", color: verdict.valid ? "#20dcb4" : verdict.inconclusive ? "#ffc832" : "#ff6b6b", marginBottom: 8 }}>
            AI Verdict: {verdict.valid ? "✓ Claim Approved" : verdict.inconclusive ? "⚠ Inconclusive" : "✗ Claim Denied"}
          </div>
          <div style={{ fontSize: 12, color: "rgba(255,255,255,0.6)", lineHeight: 1.7 }}>
            {verdict.reason}
          </div>

          {verdict.delayMins !== undefined && verdict.delayMins !== null && (
            <div style={{ marginTop: 8, fontSize: 11, color: "rgba(255,255,255,0.4)" }}>
              Detected delay: {verdict.delayMins} minutes
            </div>
          )}
          {verdict.valid && (
            <div style={{ marginTop: 12 }}>
              <div style={{ fontSize: 12, color: "#20dcb4", marginBottom: 10 }}>
                {verdict.payout} GEN approved. Click below to collect your payout.
              </div>
              <div style={{ fontSize: 11, color: "rgba(255,255,255,0.4)", marginBottom: 10, lineHeight: 1.6 }}>
                Token transfers typically finalize within 30 to 45 minutes on testnet. You can safely close this page — the payout will arrive automatically.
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
  const [tab, setTab] = useState(() => localStorage.getItem("skyde-tab") || "dashboard");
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

  // Load real pool stats on mount
  useEffect(() => {
    loadStats();
    const savedWallet = localStorage.getItem("skyde-wallet");
    if (savedWallet) {
      setTimeout(() => loadPolicies(savedWallet), 2000);
      setTimeout(() => loadLpEarnings(savedWallet), 4000);
    }
  }, []);

  // Close disconnect dropdown on outside click
  useEffect(() => {
    function handleClick(e) {
      if (!e.target.closest(".wallet-dropdown")) setShowDisconnect(false);
    }
    document.addEventListener("mousedown", handleClick);
    return () => document.removeEventListener("mousedown", handleClick);
  }, []);

  // Theme persisted in localStorage so landing page toggle syncs
  const [theme, setTheme] = useState(() => localStorage.getItem("skyde-theme") || "dark");
  function toggleTheme() {
    const next = theme === "dark" ? "light" : "dark";
    setTheme(next);
    localStorage.setItem("skyde-theme", next);
  }

  // Buy Policy state
  const [buyForm, setBuyForm] = useState({
    flightNumber: "", flightDate: "", origin: "", destination: "",
    threshold: 60, terms: "", premium: "0.005",
  });
  const [buyTxState, setBuyTxState] = useState(null);
  const [buyTxHash, setBuyTxHash] = useState(null);
  const [newPolicyId, setNewPolicyId] = useState(null);

  // File Claim state
  const [claimPolicyId, setClaimPolicyId] = useState("");
  const [claimTxState, setClaimTxState] = useState(null);
  const [claimTxHash, setClaimTxHash] = useState(null);
  const [claimVerdict, setClaimVerdict] = useState(null);

  // LP state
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
    bg: "#0d1410", bg2: "#121a16", bg3: "#1a2520",
    border: "rgba(200,169,110,0.1)", border2: "rgba(200,169,110,0.2)",
    txt: "#f0ede6", txt2: "rgba(240,237,230,0.7)", txt3: "rgba(240,237,230,0.38)",
    violet: "#c8a96e", cyan: "#9de0c4",
    vbg: "rgba(200,169,110,0.1)", vbd: "rgba(200,169,110,0.25)",
    cbg: "rgba(157,224,196,0.08)", cbd: "rgba(157,224,196,0.2)",
    green: "#1a3a2e", gold: "#c8a96e", red: "#8b3e2e",
    navBg: "#1a3a2e", accent: "#c8a96e",
  } : {
    bg: "#f0ede6", bg2: "#f8f5ee", bg3: "#e8e4dc",
    border: "rgba(26,58,46,0.1)", border2: "rgba(26,58,46,0.2)",
    txt: "#0d1f1a", txt2: "#4a5e58", txt3: "#9a8f7e",
    violet: "#1a3a2e", cyan: "#1a3a2e",
    vbg: "rgba(26,58,46,0.08)", vbd: "rgba(26,58,46,0.2)",
    cbg: "rgba(26,58,46,0.06)", cbd: "rgba(26,58,46,0.16)",
    green: "#1a3a2e", gold: "#c8a96e", red: "#8b3e2e",
    navBg: "#1a3a2e", accent: "#c8a96e",
  };

  // ── Studionet network config ──────────────────────────────────────────────
  const STUDIONET = {
    chainId: "0x107D",  // 4221 in hex
    chainName: "GenLayer Testnet Bradbury",
    nativeCurrency: { name: "GEN", symbol: "GEN", decimals: 18 },
    rpcUrls: ["https://rpc-bradbury.genlayer.com"],
    blockExplorerUrls: ["https://explorer-bradbury.genlayer.com"],
  };

  // ── Connect wallet + auto-switch to Bradbury ────────────────────────────────
  async function connectWallet() {
    if (!window.ethereum) {
      alert("Please install a Web3 wallet (MetaMask, Rabby, OKX, Zerion, Trust) to use Skyde.");
      return;
    }
    try {
      // Request accounts first
      const accounts = await window.ethereum.request({ method: "eth_requestAccounts" });

      // Check current network
      const chainId = await window.ethereum.request({ method: "eth_chainId" });

      if (chainId.toLowerCase() !== STUDIONET.chainId.toLowerCase()) {
        // Try addEthereumChain first - works on all wallets (Zerion, OKX, Trust, Coinbase, MetaMask, Rabby)
        // If network already exists the wallet just switches to it silently
        try {
          await window.ethereum.request({ method: "wallet_addEthereumChain", params: [STUDIONET] });
        } catch (addErr) {
          // Fallback to switchEthereumChain for wallets that prefer it
          try {
            await window.ethereum.request({ method: "wallet_switchEthereumChain", params: [{ chainId: STUDIONET.chainId }] });
          } catch (switchErr) {
            console.error("Chain switch failed:", switchErr);
          }
        }
        // Verify we landed on the right chain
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
      // Also sync all claims so landing page stays current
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
    // Always show cached first instantly
    try {
      const cached = localStorage.getItem("skyde-policies-" + CONTRACT_ADDRESS.slice(-6) + "-" + address);
      if (cached) {
        setPolicies(JSON.parse(cached));
        return; // Use cache, avoid rate limit
      }
    } catch(e) {}

    // Only hit RPC if no cache at all
    try {
      await new Promise(r => setTimeout(r, 1000));
      const raw = await readContract("get_policies_by_holder", [address]);
      const ids = typeof raw === "string" ? JSON.parse(raw) : raw;
      const loaded = [];
      for (const id of ids) {
        await new Promise(r => setTimeout(r, 800));
        const pRaw = await readContract("get_policy", [id]);
        const p = typeof pRaw === "string" ? JSON.parse(pRaw) : pRaw;
        loaded.push({
          ...p,
          premium_paid_wei: String(p.premium_paid),
          payout_amount_wei: String(p.payout_amount),
        });
      }
      setPolicies(loaded);
      try { localStorage.setItem("skyde-policies-" + CONTRACT_ADDRESS.slice(-6) + "-" + address, JSON.stringify(loaded)); } catch(e) {}
    } catch (e) {
      console.error("Failed to load policies:", e);
    }
  }

  // ── Auto-generate policy terms ────────────────────────────────────────────
  useEffect(() => {
    if (buyForm.flightNumber && buyForm.threshold) {
      setBuyForm(f => ({
        ...f,
        terms: `Pay out full coverage amount if flight ${f.flightNumber.toUpperCase()} is delayed more than ${f.threshold} minutes from scheduled departure.`,
      }));
    }
  }, [buyForm.flightNumber, buyForm.threshold]);

  // ── Real buy policy ───────────────────────────────────────────────────────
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
        activeWallet,
        "create_policy",
        [
          buyForm.flightNumber,
          buyForm.flightDate,
          buyForm.origin || "UNK",
          buyForm.destination || "UNK",
          buyForm.threshold,
          buyForm.terms,
        ],
        premiumWei
      );
      setBuyTxHash(txHash);
      setBuyTxState("consensus");
      const receipt = await waitForTx(txHash);
      if (isTxSuccess(receipt)) {
        setBuyTxState("done");
        // Wait for state to propagate before reading policy count
        await new Promise(r => setTimeout(r, 2000));

        // Get policy ID from pool stats total count (most reliable on Bradbury)
        let policyId = null;
        try {
          const statsRaw = await readContract("get_pool_stats");
          const statsData = typeof statsRaw === "string" ? JSON.parse(statsRaw) : statsRaw;
          const total = Number(statsData.total_policies_issued || 0);
          if (total > 0) {
            policyId = `SKD-${String(total).padStart(6, "0")}`;
          }
        } catch(e) {}

        // Fallback: read from holder's policy list
        if (!policyId) {
          try {
            const policies = await readContract("get_policies_by_holder", [activeWallet]);
            const list = typeof policies === "string" ? JSON.parse(policies) : policies;
            if (list && list.length > 0) policyId = list[list.length - 1];
          } catch(e) {}
        }

        if (!policyId) policyId = "SKD-000001";
        console.log("Policy ID extracted:", policyId);
        setNewPolicyId(policyId);

        // Save policy to localStorage immediately - no extra RPC needed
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
        const cacheKey = "skyde-policies-" + CONTRACT_ADDRESS.slice(-6) + "-" + activeWallet;
        try {
          const existing = JSON.parse(localStorage.getItem(cacheKey) || "[]");
          existing.push(newPolicy);
          localStorage.setItem(cacheKey, JSON.stringify(existing));
          setPolicies(existing);
        } catch(e) {}

        // Clear the form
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

  // ── Real file claim ───────────────────────────────────────────────────────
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

      // Extract verdict - on Bradbury decode from eqBlocksOutputs first
      let verdictData = null;

      // Try eqBlocksOutputs (Bradbury encodes verdict here)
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
            console.log("Verdict from eqBlocksOutputs:", verdictData);
          }
        }
      } catch(e) {
        console.log("eqBlocksOutputs decode failed:", e);
      }

      // Try contract state (works when UNDETERMINED doesn't prevent state update)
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
        } catch(e) {
          console.log("Contract state read failed:", e);
        }
      }

      // Fallback: try receipt eq_outputs (studionet)
      try {
        const leaderOutputRaw = receipt?.consensus_data?.leader_receipt?.[0]?.eq_outputs?.["0"]?.payload?.readable;
        if (leaderOutputRaw) {
          const parsed = typeof leaderOutputRaw === "string" ? JSON.parse(leaderOutputRaw) : leaderOutputRaw;
          verdictData = typeof parsed === "string" ? JSON.parse(parsed) : parsed;
        }
      } catch(e) {}


      // Use receipt verdict
      // Handle timeout only if no verdict data in eqBlocksOutputs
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
        // Hard math check — never approve if delay is less than threshold
        const policyForCheck = policies.find(p => p.policy_id === claimPolicyId);
        const policyThreshold = policyForCheck ? Number(policyForCheck.delay_threshold_minutes) : null;
        const delayBelowThreshold = (delayMinsRaw !== null && delayMinsRaw !== undefined && policyThreshold !== null)
          ? Number(delayMinsRaw) < policyThreshold
          : false;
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

      // Update cached policy with verdict
      try {
        const cacheKey = "skyde-policies-" + CONTRACT_ADDRESS.slice(-6) + "-" + wallet;
        const cached = JSON.parse(localStorage.getItem(cacheKey) || "[]");
        const updated = cached.map(p => {
          if (p.policy_id === claimPolicyId) {
            return { ...p, status: claimVerdict?.valid ? "claimed" : "denied", claim_reason: claimVerdict?.reason || "" };
          }
          return p;
        });
        localStorage.setItem(cacheKey, JSON.stringify(updated));
        setPolicies(updated);
      } catch(e) {}
      await loadStats();
      // Sync all claims to localStorage for landing page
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

  // ── Real fund pool ────────────────────────────────────────────────────────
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
      if (userStake === BigInt(0)) {
        alert("You have no staked GEN to withdraw.");
        setWithdrawTxState(null); return;
      }
      if (amountWei > userStake) {
        alert(`Cannot withdraw more than your staked balance (${weiToEth(String(userStake))} GEN).`);
        setWithdrawTxState(null); return;
      }
      if (amountWei > freeLiq) {
        alert(`Insufficient free liquidity. Available: ${weiToEth(stats.free_liquidity_wei)} GEN.`);
        setWithdrawTxState(null); return;
      }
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
        // Update cached policy status to claimed
        const cacheKey = "skyde-policies-" + CONTRACT_ADDRESS.slice(-6) + "-" + activeWallet;
        try {
          const cached = JSON.parse(localStorage.getItem(cacheKey) || "[]");
          const updated = cached.map(p => p.policy_id === policyId ? { ...p, status: "claimed" } : p);
          localStorage.setItem(cacheKey, JSON.stringify(updated));
          setPolicies(updated);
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

  function delay(ms) { return new Promise(r => setTimeout(r, ms)); }

  // ── Shared input style ────────────────────────────────────────────────────
  const inp = {
    background: t.bg3,
    border: `0.5px solid ${t.border2}`,
    borderRadius: 10,
    padding: "11px 14px",
    fontSize: 13,
    color: t.txt,
    fontFamily: "inherit",
    outline: "none",
    width: "100%",
    maxWidth: "100%",
    boxSizing: "border-box",
    transition: "border-color 0.2s",
  };

  const label = {
    fontSize: 11,
    color: t.txt3,
    fontWeight: 500,
    letterSpacing: "0.3px",
    marginBottom: 6,
    display: "block",
  };

  const card = {
    background: t.bg2,
    border: `0.5px solid ${t.border}`,
    borderRadius: 14,
    padding: "24px",
    overflow: "hidden",
  };

  const btnPrimary = {
    background: `linear-gradient(130deg, ${t.violet}, ${t.cyan})`,
    color: "#fff",
    border: "none",
    borderRadius: 100,
    padding: "12px 28px",
    fontSize: 13,
    fontWeight: 500,
    fontFamily: "inherit",
    cursor: "pointer",
    transition: "opacity 0.2s",
  };

  // ─── RENDER ────────────────────────────────────────────────────────────────
  return (
    <div style={{
      background: t.bg,
      color: t.txt,
      minHeight: "100vh",
      width: "100%",
      fontFamily: "'Inter Tight', 'Inter', sans-serif",
      transition: "background 0.3s, color 0.3s",
    }}>
      <style>{`
        @import url('https://fonts.googleapis.com/css2?family=Inter+Tight:wght@300;400;500;600&display=swap');
        *, *::before, *::after { box-sizing: border-box; margin: 0; padding: 0; }
        html, body, #root { width: 100%; min-height: 100vh; }
        body { overflow-x: hidden; }
        input::placeholder { color: rgba(200,200,220,0.3); }
        textarea::placeholder { color: rgba(200,200,220,0.3); }
        input:focus, textarea:focus, select:focus { border-color: rgba(123,111,255,0.5) !important; }
        @keyframes spin { from{transform:rotate(0deg)} to{transform:rotate(360deg)} }
        @keyframes fadeIn { from{opacity:0;transform:translateY(8px)} to{opacity:1;transform:translateY(0)} }
        .tab-content { animation: fadeIn 0.25s ease; }
        ::-webkit-scrollbar { width: 4px; }
        ::-webkit-scrollbar-track { background: transparent; }
        ::-webkit-scrollbar-thumb { background: rgba(123,111,255,0.3); border-radius: 2px; }
        input[type="date"] { width: 100% !important; max-width: 100% !important; box-sizing: border-box !important; }
        input[type="date"]::-webkit-calendar-picker-indicator { opacity: 0.5; cursor: pointer; }

        @media (max-width: 768px) {
          .sk-nav-tabs { display: none !important; }
          .sk-mobile-tabs {
            display: flex !important;
            position: fixed; bottom: 0; left: 0; right: 0;
            z-index: 200; padding: 10px 16px 20px;
            gap: 4px; justify-content: space-around;
            background: var(--bg2, #0c0c18);
            border-top: 0.5px solid rgba(255,255,255,0.07);
          }
          .sk-content { padding: 20px 16px 100px !important; }
          .sk-two-col { grid-template-columns: 1fr !important; }
          .sk-flight-grid { grid-template-columns: 1fr !important; }
          .sk-stats-grid { grid-template-columns: 1fr 1fr !important; }
          .sk-flow-grid { grid-template-columns: 1fr 1fr !important; }
          .sk-pool-grid { grid-template-columns: 1fr !important; }
          .sk-nav { padding: 14px 16px !important; }
          .sk-nav-right .sk-wallet-btn span { display: none; }
        }
        @media (max-width: 480px) {
          .sk-stats-grid { grid-template-columns: 1fr !important; }
          .sk-flow-grid { grid-template-columns: 1fr !important; }
        }
      `}</style>

      {/* ── NAV ── */}
      <nav style={{
        display: "flex", alignItems: "center", justifyContent: "space-between",
        padding: "18px 32px",
        borderBottom: `0.5px solid ${t.border}`,
        position: "sticky", top: 0, zIndex: 100,
        background: t.bg,
        backdropFilter: "blur(12px)",
      }}>
        <div style={{ display: "flex", alignItems: "center", gap: 10, cursor: "pointer" }}
          onClick={() => window.location.href = "/"}>
          <div style={{
            width: 28, height: 28, borderRadius: 7,
            background: "linear-gradient(135deg, #7b6fff, #20dcb4)",
            display: "flex", alignItems: "center", justifyContent: "center",
            fontSize: 14,
          }}><img src="/skyde-logo.png" style={{width:28,height:28,objectFit:"contain",borderRadius:6}} alt="Skyde"/></div>
          <span style={{ fontSize: 16, fontWeight: 500, letterSpacing: "-0.3px" }}>Skyde</span>
          <span style={{
            fontSize: 10, fontWeight: 500, letterSpacing: "0.6px",
            textTransform: "uppercase", color: t.accent,
            background: t.cbg, border: `0.5px solid ${t.cbd}`,
            padding: "2px 8px", borderRadius: 100, marginLeft: 4,
          }}>App</span>
        </div>

        {/* Tabs */}
        <div className="sk-nav-tabs" style={{ display: "flex", gap: 4, background: t.bg3, padding: 4, borderRadius: 10 }}>
          {[
            { key: "dashboard", label: "Dashboard" },
            { key: "buy",       label: "Buy Policy" },
            { key: "claim",     label: "File Claim" },
            { key: "lp",        label: "LP Pool" },
          ].map(item => (
            <button key={item.key} onClick={() => { setTab(item.key); localStorage.setItem("skyde-tab", item.key); }} style={{
              fontSize: 12, fontWeight: 500, fontFamily: "inherit",
              padding: "7px 16px", borderRadius: 7, border: "none", cursor: "pointer",
              background: tab === item.key ? t.bg2 : "transparent",
              color: tab === item.key ? t.txt : t.txt3,
              boxShadow: tab === item.key ? `0 1px 4px rgba(0,0,0,0.15)` : "none",
              transition: "all 0.2s",
            }}>{item.label}</button>
          ))}
        </div>

        <div style={{ display: "flex", alignItems: "center", gap: 10 }}>
          <button onClick={toggleTheme} style={{
            width: 38, height: 21, borderRadius: 11,
            background: t.bg3, border: `0.5px solid ${t.border2}`,
            cursor: "pointer", fontSize: 11, position: "relative",
            display: "flex", alignItems: "center", padding: "0 4px",
            justifyContent: isDark ? "flex-start" : "flex-end",
            transition: "all 0.3s",
          }}>
            <span>{isDark ? "☀️" : "🌙"}</span>
          </button>

          {/* Wallet button with disconnect dropdown */}
          <div className="wallet-dropdown" style={{ position: "relative" }}>
            <button onClick={() => wallet ? setShowDisconnect(s => !s) : connectWallet()} style={{
              ...btnPrimary, padding: "8px 18px", fontSize: 12,
            }}>
              {wallet ? `${wallet.slice(0,6)}...${wallet.slice(-4)}` : "Connect Wallet"}
            </button>
            {showDisconnect && wallet && (
              <div style={{
                position: "absolute", top: "calc(100% + 8px)", right: 0,
                background: t.bg2, border: `0.5px solid ${t.border2}`,
                borderRadius: 10, overflow: "hidden", minWidth: 160,
                boxShadow: "0 8px 24px rgba(0,0,0,0.3)", zIndex: 200,
              }}>
                <div style={{ padding: "10px 14px", fontSize: 11, color: t.txt3, borderBottom: `0.5px solid ${t.border}` }}>
                  {wallet.slice(0,10)}...{wallet.slice(-6)}
                </div>
                <button onClick={() => { setWallet(null); setPolicies([]); setShowDisconnect(false); localStorage.removeItem("skyde-wallet"); }} style={{
                  width: "100%", padding: "11px 14px", background: "transparent",
                  border: "none", cursor: "pointer", fontFamily: "inherit",
                  fontSize: 12, color: "#ff6b6b", textAlign: "left",
                  transition: "background 0.15s",
                }}
                  onMouseEnter={e => e.target.style.background = "rgba(255,107,107,0.08)"}
                  onMouseLeave={e => e.target.style.background = "transparent"}
                >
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
          { key: "dashboard", label: "Home" },
          { key: "buy",       label: "Buy" },
          { key: "claim",     label: "Claim" },
          { key: "lp",        label: "Pool" },
        ].map(item => (
          <button key={item.key} onClick={() => { setTab(item.key); localStorage.setItem("skyde-tab", item.key); }} style={{
            flex: 1, fontSize: 11, fontWeight: 500, fontFamily: "inherit",
            padding: "8px 4px", borderRadius: 8, border: "none", cursor: "pointer",
            background: tab === item.key ? t.vbg : "transparent",
            color: tab === item.key ? t.violet : t.txt3,
            transition: "all 0.2s",
          }}>{item.label}</button>
        ))}
      </div>

      {/* ── CONTENT ── */}
      <div style={{ maxWidth: 900, margin: "0 auto", padding: "40px 24px" }}>

        {/* ─── DASHBOARD ─────────────────────────────────────────────────── */}
        {tab === "dashboard" && (
          <div className="tab-content">
            <div style={{ marginBottom: 32 }}>
              <h2 style={{ fontSize: 26, fontWeight: 300, letterSpacing: "-0.8px", marginBottom: 6 }}>Protocol Overview</h2>
              <p style={{ fontSize: 14, color: t.txt2 }}>Live pool metrics and your policy positions</p>
            </div>

            {/* Stats grid */}
            <div style={{ display: "grid", gridTemplateColumns: "repeat(3,1fr)", gap: 1, background: t.border, borderRadius: 14, overflow: "hidden", marginBottom: 24 }}>
              {[
                { label: "Pool Balance", value: weiToEth(stats.pool_balance_wei), unit: "GEN" },
                { label: "Free Liquidity", value: weiToEth(stats.free_liquidity_wei), unit: "GEN" },
                { label: "Policies Issued", value: stats.total_policies_issued, unit: "" },
                { label: "Premiums Collected", value: weiToEth(stats.total_premiums_collected_wei), unit: "GEN" },
                { label: "Claims Paid", value: weiToEth(stats.total_claims_paid_wei), unit: "GEN" },
                { label: "Human Involvement", value: "0", unit: "sec" },
              ].map(s => (
                <div key={s.label} style={{ background: t.bg2, padding: "22px 20px" }}>
                  <div style={{ fontSize: 10, color: t.txt3, letterSpacing: "0.3px", marginBottom: 6 }}>{s.label}</div>
                  <div style={{ fontSize: 26, fontWeight: 700, letterSpacing: "-1px", color: t.accent }}>
                    {s.value}
                    <span style={{ fontSize: 14, fontWeight: 300, background: `linear-gradient(130deg,${t.violet},${t.cyan})`, WebkitBackgroundClip: "text", WebkitTextFillColor: "transparent" }}>
                      {s.unit && ` ${s.unit}`}
                    </span>
                  </div>
                </div>
              ))}
            </div>

            {/* My Policies */}
            <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", marginBottom: 16 }}>
              <div style={{ fontSize: 10, fontWeight: 500, letterSpacing: "1.2px", textTransform: "uppercase", color: t.txt3 }}>
                My Policies
              </div>
              {wallet && (
                <button onClick={() => loadPolicies(wallet)} style={{ fontSize: 11, color: t.txt3, background: "none", border: "none", cursor: "pointer", fontFamily: "inherit" }}>
                  Refresh
                </button>
              )}
            </div>
            {policies.length === 0 ? (
              <div style={{ ...card, textAlign: "center", color: t.txt3, fontSize: 13, padding: "40px 24px" }}>
                No policies yet. <button onClick={() => setTab("buy")} style={{ background: "none", border: "none", color: t.violet, cursor: "pointer", fontFamily: "inherit", fontSize: 13 }}>Buy your first policy →</button>
              </div>
            ) : (
              <div style={{ display: "flex", flexDirection: "column", gap: 10 }}>
                {policies.map(p => {
                  const sc = statusConfig[p.status] || statusConfig.active;
                  return (
                    <div key={p.policy_id} style={{
                      ...card, display: "flex",
                      alignItems: "flex-start", justifyContent: "space-between",
                      gap: 16, flexWrap: "wrap",
                    }}>
                      <div style={{ flex: 1, minWidth: 200 }}>
                        <div style={{ display: "flex", alignItems: "center", gap: 10, marginBottom: 10 }}>
                          <span style={{ fontSize: 13, fontWeight: 500, color: t.txt }}>{p.flight_number}</span>
                          <span style={{ fontSize: 9, fontWeight: 500, letterSpacing: "0.5px", textTransform: "uppercase", color: sc.color, background: sc.bg, border: `0.5px solid ${sc.border}`, padding: "2px 8px", borderRadius: 100 }}>
                            {sc.label}
                          </span>
                          <span style={{ fontSize: 10, color: t.txt3, fontFamily: "monospace" }}>{p.policy_id}</span>
                        </div>
                        <div style={{ fontSize: 12, color: t.txt2, marginBottom: 6 }}>
                          {p.origin} → {p.destination} &nbsp;·&nbsp; {p.flight_date} &nbsp;·&nbsp; {p.delay_threshold_minutes} min threshold
                        </div>
                        {p.policy_terms && (
                          <div style={{ fontSize: 11, color: t.txt3, lineHeight: 1.6, marginBottom: 6, fontStyle: "italic" }}>
                            "{p.policy_terms.length > 120 ? p.policy_terms.slice(0, 120) + "..." : p.policy_terms}"
                          </div>
                        )}
                        {p.claim_reason && (
                          <div style={{ fontSize: 11, color: t.txt3, lineHeight: 1.6, marginTop: 8, background: t.bg3, padding: "10px 12px", borderRadius: 8 }}>
                            <span style={{ color: p.status === "claimed" ? t.cyan : p.status === "denied" ? "#ff6b6b" : "#ffc832", fontWeight: 500 }}>AI verdict: </span>
                            {p.claim_reason.split("|").find(s => s.includes("Reasoning"))?.replace("Reasoning:", "").trim() || p.claim_reason.slice(0, 120)}
                          </div>
                        )}
                      </div>
                      <div style={{ textAlign: "right", flexShrink: 0 }}>
                        <div style={{ fontSize: 11, color: t.txt3, marginBottom: 2 }}>Coverage</div>
                        <div style={{ fontSize: 18, fontWeight: 500, color: t.txt, letterSpacing: "-0.5px" }}>{weiToEth(p.payout_amount_wei)} GEN</div>
                        <div style={{ fontSize: 11, color: t.txt3, marginBottom: 2 }}>Premium paid: {weiToEth(p.premium_paid_wei)} GEN</div>
                        {p.status === "claimed" && (
                          <div style={{ fontSize: 11, fontWeight: 500, color: t.accent, marginTop: 4 }}>
                            {weiToEth(p.payout_amount_wei)} GEN paid out
                          </div>
                        )}
                        {p.status === "active" && (
                          <button onClick={() => { setClaimPolicyId(p.policy_id); setTab("claim"); }} style={{
                            marginTop: 10, fontSize: 11, fontFamily: "inherit", cursor: "pointer",
                            color: t.violet, background: t.vbg, border: `0.5px solid ${t.vbd}`,
                            padding: "5px 12px", borderRadius: 100,
                          }}>File claim →</button>
                        )}
                      </div>
                    </div>
                  );
                })}
              </div>
            )}
          </div>
        )}


        {/* ─── MY POLICIES ───────────────────────────────────────────────────── */}
        {tab === "policies" && (
          <div className="tab-content">
            <div style={{ marginBottom: 32 }}>
              <h2 style={{ fontSize: 26, fontWeight: 300, letterSpacing: "-0.8px", marginBottom: 6 }}>My Policies</h2>
              <p style={{ fontSize: 14, color: t.txt2 }}>Your full policy and claim history on this contract.</p>
            </div>

            {!wallet ? (
              <div style={{ ...card, textAlign: "center", color: t.txt3, fontSize: 13, padding: "40px 24px" }}>
                Connect your wallet to view your policies.
              </div>
            ) : policies.length === 0 ? (
              <div style={{ ...card, textAlign: "center", color: t.txt3, fontSize: 13, padding: "40px 24px" }}>
                No policies found. <button onClick={() => setTab("buy")} style={{ background: "none", border: "none", color: t.violet, cursor: "pointer", fontFamily: "inherit", fontSize: 13 }}>Buy your first policy →</button>
              </div>
            ) : (
              <div style={{ display: "flex", flexDirection: "column", gap: 12 }}>
                {["active", "claimed", "denied"].map(statusGroup => {
                  const group = policies.filter(p => p.status === statusGroup);
                  if (!group.length) return null;
                  const groupLabel = statusGroup === "active" ? "Active" : statusGroup === "claimed" ? "Paid out" : "Denied";
                  const groupColor = statusGroup === "active" ? t.violet : statusGroup === "claimed" ? t.cyan : "#ff6b6b";
                  return (
                    <div key={statusGroup}>
                      <div style={{ fontSize: 10, fontWeight: 700, letterSpacing: "1px", textTransform: "uppercase", color: groupColor, marginBottom: 10, marginTop: 8 }}>
                        {groupLabel} ({group.length})
                      </div>
                      {group.map(p => {
                        const sc = statusConfig[p.status] || statusConfig.active;
                        return (
                          <div key={p.policy_id} style={{ ...card, marginBottom: 10 }}>
                            <div style={{ display: "flex", alignItems: "flex-start", justifyContent: "space-between", gap: 16, flexWrap: "wrap" }}>
                              <div style={{ flex: 1, minWidth: 200 }}>
                                <div style={{ display: "flex", alignItems: "center", gap: 10, marginBottom: 10, flexWrap: "wrap" }}>
                                  <span style={{ fontSize: 14, fontWeight: 500, color: t.txt }}>{p.flight_number}</span>
                                  <span style={{ fontSize: 9, fontWeight: 500, letterSpacing: "0.5px", textTransform: "uppercase", color: sc.color, background: sc.bg, border: `0.5px solid ${sc.border}`, padding: "2px 8px", borderRadius: 100 }}>{sc.label}</span>
                                  <span style={{ fontSize: 10, color: t.txt3, fontFamily: "monospace" }}>{p.policy_id}</span>
                                </div>
                                <div style={{ fontSize: 12, color: t.txt2, marginBottom: 6 }}>
                                  {p.origin} → {p.destination} &nbsp;·&nbsp; {p.flight_date} &nbsp;·&nbsp; {p.delay_threshold_minutes} min threshold
                                </div>
                                {p.policy_terms && (
                                  <div style={{ fontSize: 11, color: t.txt3, lineHeight: 1.6, marginBottom: 8, fontStyle: "italic" }}>
                                    "{p.policy_terms.length > 150 ? p.policy_terms.slice(0, 150) + "..." : p.policy_terms}"
                                  </div>
                                )}
                                {p.claim_reason && (
                                  <div style={{ fontSize: 11, lineHeight: 1.7, background: t.bg3, padding: "10px 14px", borderRadius: 8, borderLeft: `2px solid ${p.status === "claimed" ? t.cyan : p.status === "denied" ? "#ff6b6b" : "#ffc832"}` }}>
                                    <span style={{ fontWeight: 600, color: p.status === "claimed" ? t.cyan : p.status === "denied" ? "#ff6b6b" : "#ffc832" }}>
                                      {p.status === "claimed" ? "Approved" : p.status === "denied" ? "Denied" : "Inconclusive"}:
                                    </span>
                                    <span style={{ color: t.txt2 }}> {p.claim_reason.split("|").find(s => s.includes("Reasoning"))?.replace("Reasoning:", "").trim() || p.claim_reason.slice(0, 160)}</span>
                                  </div>
                                )}
                              </div>
                              <div style={{ textAlign: "right", flexShrink: 0, minWidth: 120 }}>
                                <div style={{ fontSize: 11, color: t.txt3, marginBottom: 3 }}>Coverage</div>
                                <div style={{ fontSize: 20, fontWeight: 500, color: t.txt, letterSpacing: "-0.5px", marginBottom: 3 }}>{weiToEth(p.payout_amount_wei)} GEN</div>
                                <div style={{ fontSize: 11, color: t.txt3 }}>Premium: {weiToEth(p.premium_paid_wei)} GEN</div>
                                {p.status === "claimed" && (
                                  <div style={{ fontSize: 12, fontWeight: 600, color: t.accent, marginTop: 6 }}>
                                    + {weiToEth(p.payout_amount_wei)} GEN received
                                  </div>
                                )}
                                {p.status === "active" && (
                                  <button onClick={() => { setClaimPolicyId(p.policy_id); setTab("claim"); }} style={{
                                    marginTop: 10, fontSize: 11, fontFamily: "inherit", cursor: "pointer",
                                    color: t.violet, background: t.vbg, border: `0.5px solid ${t.vbd}`,
                                    padding: "6px 14px", borderRadius: 100,
                                  }}>File claim →</button>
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
            <div style={{ marginBottom: 32 }}>
              <h2 style={{ fontSize: 26, fontWeight: 300, letterSpacing: "-0.8px", marginBottom: 6 }}>Buy Flight Insurance</h2>
              <p style={{ fontSize: 14, color: t.txt2 }}>Set your terms. Pay your premium. The AI handles the rest.</p>
            </div>

            <div className="sk-two-col" style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 16 }}>
              {/* Left: form */}
              <div style={{ display: "flex", flexDirection: "column", gap: 14 }}>
                <div style={card}>
                  <div style={{ fontSize: 10, fontWeight: 600, letterSpacing: "1px", textTransform: "uppercase", color: t.txt3, marginBottom: 14 }}>Flight Details</div>

                  {/* Flight No + Date side by side */}
                  <div className="sk-flight-grid" style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 10, marginBottom: 10 }}>
                    <div>
                      <span style={label}>Flight No.</span>
                      <input style={{ ...inp, padding: "9px 10px", fontSize: 12 }} placeholder="LH490" value={buyForm.flightNumber}
                        onChange={e => setBuyForm(f => ({ ...f, flightNumber: e.target.value }))} />
                    </div>
                    <div>
                      <span style={label}>Date</span>
                      <input style={{ ...inp, padding: "9px 10px", fontSize: 12, appearance: "none", WebkitAppearance: "none" }} type="date" value={buyForm.flightDate}
                        onChange={e => setBuyForm(f => ({ ...f, flightDate: e.target.value }))} />
                    </div>
                  </div>

                  {/* Origin + Destination side by side */}
                  <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 10, marginBottom: 14 }}>
                    <div>
                      <span style={label}>Origin</span>
                      <input style={{ ...inp, padding: "9px 10px", fontSize: 12 }} placeholder="FRA" maxLength={3} value={buyForm.origin}
                        onChange={e => setBuyForm(f => ({ ...f, origin: e.target.value.toUpperCase() }))} />
                    </div>
                    <div>
                      <span style={label}>Destination</span>
                      <input style={{ ...inp, padding: "9px 10px", fontSize: 12 }} placeholder="LOS" maxLength={3} value={buyForm.destination}
                        onChange={e => setBuyForm(f => ({ ...f, destination: e.target.value.toUpperCase() }))} />
                    </div>
                  </div>

                  <div>
                    <span style={label}>Delay Threshold</span>
                    <div style={{ display: "grid", gridTemplateColumns: "repeat(4,1fr)", gap: 8 }}>
                      {[60, 90, 120, 180].map(m => (
                        <button key={m} onClick={() => setBuyForm(f => ({ ...f, threshold: m }))} style={{
                          padding: "10px 0", borderRadius: 8, fontFamily: "inherit",
                          fontSize: 12, fontWeight: 500, cursor: "pointer",
                          background: buyForm.threshold === m ? t.vbg : t.bg3,
                          border: `0.5px solid ${buyForm.threshold === m ? t.vbd : t.border}`,
                          color: buyForm.threshold === m ? t.violet : t.txt2,
                          transition: "all 0.15s",
                        }}>{m}m</button>
                      ))}
                    </div>
                  </div>
                </div>

                <div style={card}>
                  <div style={{ fontSize: 10, fontWeight: 600, letterSpacing: "1px", textTransform: "uppercase", color: t.txt3, marginBottom: 18 }}>Policy Terms</div>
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

              {/* Right: summary + pay */}
              <div style={{ display: "flex", flexDirection: "column", gap: 14 }}>
                <div style={card}>
                  <div style={{ fontSize: 10, fontWeight: 600, letterSpacing: "1px", textTransform: "uppercase", color: t.txt3, marginBottom: 18 }}>Coverage Summary</div>

                  <div style={{ marginBottom: 14 }}>
                    <span style={label}>Premium (GEN)</span>
                    {(() => {
                      const freeLiq = parseFloat(weiToEth(stats.free_liquidity_wei || "0"));
                      const maxPremium = (freeLiq / getMultiplier(buyForm.threshold)).toFixed(4);
                      const currentPayout = parseFloat(buyForm.premium || 0) * getMultiplier(buyForm.threshold);
                      const exceedsLiquidity = currentPayout > freeLiq;
                      return (
                        <>
                          <input style={{ ...inp, fontSize: 22, fontWeight: 300, letterSpacing: "-0.5px", padding: "14px", borderColor: exceedsLiquidity ? "#ff6b6b" : undefined }}
                            type="number" step="0.001" min="0.001" max={maxPremium}
                            value={buyForm.premium}
                            onChange={e => setBuyForm(f => ({ ...f, premium: e.target.value }))} />
                          {freeLiq > 0 && (
                            <div style={{ fontSize: 11, color: t.txt3, marginTop: 5 }}>
                              Max premium: <span style={{ color: t.accent, fontWeight: 500 }}>{maxPremium} GEN</span> based on available pool liquidity
                            </div>
                          )}
                          {exceedsLiquidity && (
                            <div style={{
                              display: "flex", alignItems: "flex-start", gap: 8,
                              background: "rgba(255,107,107,0.06)", border: "0.5px solid rgba(255,107,107,0.2)",
                              borderRadius: 8, padding: "10px 12px", marginTop: 8,
                            }}>
                              <span style={{ color: "#ff6b6b", flexShrink: 0 }}>⚠</span>
                              <span style={{ fontSize: 11, color: "rgba(255,107,107,0.8)", lineHeight: 1.6 }}>
                                The requested coverage of {currentPayout.toFixed(4)} GEN ({getMultiplier(buyForm.threshold)}x premium) exceeds the pool's available liquidity of {freeLiq.toFixed(4)} GEN. Reduce your premium to {maxPremium} GEN or less.
                              </span>
                            </div>
                          )}
                        </>
                      );
                    })()}
                  </div>

                  <div style={{ background: t.bg3, borderRadius: 10, padding: "16px", marginBottom: 16 }}>
                    {[
                      { label: "Premium paid", value: `${buyForm.premium} GEN` },
                      { label: "Coverage multiplier", value: `${getMultiplier(buyForm.threshold)}×` },
                      { label: `Max payout (${getMultiplier(buyForm.threshold)}x)`, value: `${(parseFloat(buyForm.premium || 0) * getMultiplier(buyForm.threshold)).toFixed(4)} GEN` },
                      { label: "Flight", value: buyForm.flightNumber.toUpperCase() || "TBD" },
                      { label: "Threshold", value: `${buyForm.threshold} min delay` },
                    ].map(row => (
                      <div key={row.label} style={{ display: "flex", justifyContent: "space-between", marginBottom: 10, fontSize: 12 }}>
                        <span style={{ color: t.txt3 }}>{row.label}</span>
                        <span style={{ color: t.txt, fontWeight: 500 }}>{row.value}</span>
                      </div>
                    ))}
                    <div style={{ borderTop: `0.5px solid ${t.border}`, paddingTop: 10, display: "flex", justifyContent: "space-between" }}>
                      <span style={{ fontSize: 12, color: t.txt3 }}>You receive if delayed</span>
                      <span style={{ fontSize: 16, fontWeight: 500, color: t.cyan }}>
                        {(parseFloat(buyForm.premium || 0) * getMultiplier(buyForm.threshold)).toFixed(4)} GEN
                      </span>
                    </div>
                  </div>

                  {(() => {
                    const today = new Date().toISOString().split("T")[0];
                    const isNotFuture = buyForm.flightDate && buyForm.flightDate <= today;
                    const exceedsLiq = wallet && parseFloat(buyForm.premium || 0) * getMultiplier(buyForm.threshold) > parseFloat(weiToEth(stats.free_liquidity_wei || "0"));
                    const isDisabled = wallet && (!buyForm.flightNumber || !buyForm.flightDate || exceedsLiq || isNotFuture);
                    return (
                      <>
                        {isNotFuture && buyForm.flightDate && (
                          <div style={{
                            display: "flex", alignItems: "flex-start", gap: 8,
                            background: "rgba(255,107,107,0.06)", border: "0.5px solid rgba(255,107,107,0.2)",
                            borderRadius: 8, padding: "10px 12px", marginBottom: 12,
                          }}>
                            <span style={{ color: "#ff6b6b", flexShrink: 0 }}>⚠</span>
                            <span style={{ fontSize: 11, color: "rgba(255,107,107,0.8)", lineHeight: 1.6 }}>
                              Policies cannot be purchased for same-day flights. Please select a flight date from tomorrow onwards.
                            </span>
                          </div>
                        )}
                        <button onClick={!wallet ? connectWallet : handleBuyPolicy}
                          style={{ ...btnPrimary, width: "100%", padding: "13px", opacity: isDisabled ? 0.4 : 1 }}
                          disabled={isDisabled}>
                          {!wallet ? "Connect Wallet" : "Buy Policy"}
                        </button>
                      </>
                    );
                  })()}
                </div>

                {buyTxState && (
                  <div style={card}>
                    <TxStatus state={buyTxState} hash={buyTxHash} />
                    {newPolicyId && buyTxState === "done" && (
                      <div style={{ marginTop: 16, padding: "14px 16px", background: t.cbg, border: `0.5px solid ${t.cbd}`, borderRadius: 10 }}>
                        <div style={{ fontSize: 11, color: t.accent, fontWeight: 500, marginBottom: 4 }}>Policy created</div>
                        <div style={{ fontSize: 14, color: t.txt, fontWeight: 500, fontFamily: "monospace" }}>{newPolicyId}</div>
                        <div style={{ fontSize: 11, color: t.txt3, marginTop: 4 }}>Save this ID to file a claim later</div>
                      </div>
                    )}
                  </div>
                )}

                <div style={{ ...card, background: t.vbg, border: `0.5px solid ${t.vbd}` }}>
                  <div style={{ fontSize: 10, fontWeight: 600, letterSpacing: "0.8px", textTransform: "uppercase", color: t.violet, marginBottom: 10 }}>How claims work</div>
                  <div style={{ fontSize: 12, color: t.txt2, lineHeight: 1.75 }}>
                    When you file a claim, the contract fetches live flight data and passes it to an LLM running inside GenLayer consensus. The AI reads your policy terms and the actual flight record. If the delay threshold is met, your payout transfers automatically. No adjuster, no waiting, no approval.
                  </div>
                </div>
              </div>
            </div>
          </div>
        )}

        {/* ─── FILE CLAIM ─────────────────────────────────────────────────── */}
        {tab === "claim" && (
          <div className="tab-content">
            <div style={{ marginBottom: 32 }}>
              <h2 style={{ fontSize: 26, fontWeight: 300, letterSpacing: "-0.8px", marginBottom: 6 }}>File a Claim</h2>
              <p style={{ fontSize: 14, color: t.txt2 }}>The AI evaluates your claim against live flight data. Automatic payout if valid.</p>
            </div>

            <div style={{
              background: isDark ? "rgba(255,200,50,0.06)" : "rgba(180,130,0,0.08)", border: `0.5px solid ${isDark ? "rgba(255,200,50,0.2)" : "rgba(180,130,0,0.3)"}`,
              borderRadius: 10, padding: "12px 16px", marginBottom: 20,
            }}>
              <div style={{ fontSize: 12, color: isDark ? "rgba(255,200,50,0.9)" : "#7a5800", lineHeight: 1.7 }}>
                <span style={{ fontWeight: 600 }}>Best time to file:</span> A few minutes before takeoff, during the flight, or shortly after landing. Once a flight has been on the ground for an extended period, data availability cannot be guaranteed. If you receive an inconclusive result, your policy remains active and you can retry.
              </div>
            </div>

            <div className="sk-two-col" style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 16 }}>
              <div style={{ display: "flex", flexDirection: "column", gap: 14 }}>
                <div style={card}>
                  <div style={{ fontSize: 10, fontWeight: 600, letterSpacing: "1px", textTransform: "uppercase", color: t.txt3, marginBottom: 18 }}>Select Policy</div>

                  <span style={label}>Policy ID</span>
                  <div style={{ display: "flex", gap: 8, marginBottom: 16 }}>
                    <input style={{ ...inp, flex: 1 }} placeholder="SKD-000021"
                      value={claimPolicyId}
                      onChange={e => setClaimPolicyId(e.target.value)} />
                  </div>

                  {/* Quick select from active policies */}
                  <div style={{ fontSize: 10, color: t.txt3, marginBottom: 10, letterSpacing: "0.3px" }}>Or select an active policy:</div>
                  <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
                    {policies.filter(p => p.status === "active").map(p => (
                      <button key={p.policy_id} onClick={() => setClaimPolicyId(p.policy_id)} style={{
                        background: claimPolicyId === p.policy_id ? t.vbg : t.bg3,
                        border: `0.5px solid ${claimPolicyId === p.policy_id ? t.vbd : t.border}`,
                        borderRadius: 10, padding: "12px 14px", cursor: "pointer",
                        textAlign: "left", fontFamily: "inherit", transition: "all 0.15s",
                      }}>
                        <div style={{ fontSize: 12, fontWeight: 500, color: t.txt, marginBottom: 3 }}>
                          {p.flight_number} · {p.origin}→{p.destination}
                        </div>
                        <div style={{ fontSize: 11, color: t.txt3 }}>
                          {p.policy_id} · {p.flight_date} · {p.delay_threshold_minutes}min threshold
                        </div>
                        <div style={{ fontSize: 11, color: t.accent, marginTop: 3 }}>
                          Coverage: {weiToEth(p.payout_amount_wei)} GEN
                        </div>
                      </button>
                    ))}
                    {policies.filter(p => p.status === "active").length === 0 && (
                      <div style={{ fontSize: 12, color: t.txt3, textAlign: "center", padding: "20px 0" }}>
                        No active policies found
                      </div>
                    )}
                  </div>
                </div>

                <button onClick={!wallet ? connectWallet : handleFileClaim} style={{ ...btnPrimary, width: "100%", padding: "13px" }}
                  disabled={!claimPolicyId}>
                  {!wallet ? "Connect Wallet" : `File Claim on ${claimPolicyId || "..."}`}
                </button>
              </div>

              {/* Right: live status */}
              <div style={{ display: "flex", flexDirection: "column", gap: 14 }}>
                {claimTxState && (
                  <div style={card}>
                    <div style={{ fontSize: 10, fontWeight: 600, letterSpacing: "1px", textTransform: "uppercase", color: t.txt3, marginBottom: 4 }}>
                      Claim Evaluation
                    </div>
                    <TxStatus state={claimTxState} hash={claimTxHash} verdict={claimVerdict} />
                  </div>
                )}

                {!claimTxState && (
                  <div style={card}>
                    <div style={{ fontSize: 10, fontWeight: 600, letterSpacing: "0.8px", textTransform: "uppercase", color: t.txt3, marginBottom: 20 }}>
                      What happens when you file
                    </div>
                    {[
                      { icon: "01", title: "Tx submitted to GenLayer", desc: "Your claim transaction enters the consensus network." },
                      { icon: "02", title: "AI fetches live flight data", desc: "The contract retrieves real-time flight status directly onchain from live aviation data sources." },
                      { icon: "03", title: "LLM evaluates your policy", desc: "AI reads your plain-English terms against the actual flight record." },
                      { icon: "04", title: "Instant payout if valid", desc: "GEN transfers to your wallet automatically. No human in the loop." },
                    ].map((step, i) => (
                      <div key={step.title} style={{
                        display: "flex", alignItems: "flex-start", gap: 14,
                        padding: "14px 0",
                        borderBottom: i < 3 ? `0.5px solid ${t.border}` : "none",
                      }}>
                        <div style={{
                          width: 36, height: 36, borderRadius: 10, flexShrink: 0,
                          background: t.vbg, border: `0.5px solid ${t.vbd}`,
                          display: "flex", alignItems: "center", justifyContent: "center",
                          fontSize: 11, fontWeight: 600, color: t.violet, letterSpacing: "0.3px",
                        }}>{step.icon}</div>
                        <div style={{ flex: 1 }}>
                          <div style={{ fontSize: 13, fontWeight: 500, color: t.txt, marginBottom: 4 }}>{step.title}</div>
                          <div style={{ fontSize: 12, color: t.txt2, lineHeight: 1.65 }}>{step.desc}</div>
                        </div>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            </div>
          </div>
        )}

        {/* ─── LP POOL ─────────────────────────────────────────────────────── */}
        {tab === "lp" && (
          <div className="tab-content">
            <div style={{ marginBottom: 32 }}>
              <h2 style={{ fontSize: 26, fontWeight: 300, letterSpacing: "-0.8px", marginBottom: 6 }}>LP Pool</h2>
              <p style={{ fontSize: 14, color: t.txt2 }}>Stake GEN to fund coverage. Earn premiums. The AI manages risk.</p>
            </div>

            <div className="sk-two-col" style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 16 }}>
              <div style={{ display: "flex", flexDirection: "column", gap: 14 }}>
                {/* Stake */}
                <div style={card}>
                  <div style={{ fontSize: 10, fontWeight: 600, letterSpacing: "1px", textTransform: "uppercase", color: t.txt3, marginBottom: 18 }}>Stake GEN</div>

                  <span style={label}>Amount to stake (GEN)</span>
                  <input style={{ ...inp, fontSize: 22, fontWeight: 300, letterSpacing: "-0.5px", padding: "14px", marginBottom: 14 }}
                    type="number" step="0.1" min="0.1"
                    value={lpAmount}
                    onChange={e => setLpAmount(e.target.value)} />

                  <div style={{ background: t.bg3, borderRadius: 10, padding: 16, marginBottom: 16 }}>
                    {[
                      { label: "Your current stake", value: `${lpEarnings ? weiToEth(String(lpEarnings.amount_staked_wei || 0)) : "0.0000"} GEN` },
                      { label: "Adding", value: `${lpAmount} GEN` },
                      { label: "Coverage backed", value: `${((parseFloat(lpEarnings ? weiToEth(String(lpEarnings.amount_staked_wei || 0)) : "0") + parseFloat(lpAmount||0)) * 0.8).toFixed(4)} GEN` },
                      { label: "Lock period", value: "None" },
                    ].map(row => (
                      <div key={row.label} style={{ display: "flex", justifyContent: "space-between", marginBottom: 10, fontSize: 12 }}>
                        <span style={{ color: t.txt3 }}>{row.label}</span>
                        <span style={{ color: t.txt, fontWeight: 500 }}>{row.value}</span>
                      </div>
                    ))}
                  </div>

                  <button onClick={!wallet ? connectWallet : handleFundPool} style={{ ...btnPrimary, width: "100%", padding: "13px", marginBottom: lpTxState ? 12 : 0 }}>
                    {!wallet ? "Connect Wallet" : lpTxState === "submitting" ? "Submitting..." : lpTxState === "confirmed" ? "✓ Staked!" : "Stake GEN"}
                  </button>

                  {lpTxState === "confirmed" && (
                    <div style={{ padding: "12px 14px", background: t.cbg, border: `0.5px solid ${t.cbd}`, borderRadius: 10, fontSize: 12, color: t.accent, textAlign: "center" }}>
                      ✓ {lpAmount} GEN staked successfully. You are now earning premiums.
                    </div>
                  )}
                </div>

                {/* Withdraw */}
                <div style={card}>
                  <div style={{ fontSize: 10, fontWeight: 600, letterSpacing: "1px", textTransform: "uppercase", color: t.txt3, marginBottom: 18 }}>Withdraw GEN</div>

                  <span style={label}>Amount to withdraw (GEN)</span>
                  <input style={{ ...inp, fontSize: 22, fontWeight: 300, letterSpacing: "-0.5px", padding: "14px", marginBottom: 14 }}
                    type="number" step="0.1" min="0.1"
                    value={withdrawAmount || ""}
                    onChange={e => setWithdrawAmount(e.target.value)} />

                  <div style={{ fontSize: 11, color: t.txt2, marginBottom: 14, lineHeight: 1.6 }}>
                    Available to withdraw: <span style={{ color: t.accent, fontWeight: 500 }}>
                      {lpEarnings ? weiToEth(String(Math.min(Number(lpEarnings.amount_staked_wei || 0), Number(stats.free_liquidity_wei || 0)))) : "0.0000"} GEN
                    </span>
                    <span style={{ fontSize: 10, color: t.txt3, marginLeft: 6 }}>(your stake: {lpEarnings ? weiToEth(String(lpEarnings.amount_staked_wei || 0)) : "0.0000"} GEN)</span>
                  </div>

                  <div style={{
                    background: isDark ? "rgba(255,255,255,0.03)" : "rgba(0,0,0,0.03)",
                    border: `0.5px solid ${t.border}`,
                    borderRadius: 10, padding: "12px 14px", marginBottom: 14,
                    fontSize: 11, color: t.txt2, lineHeight: 1.7,
                  }}>
                    Token transfers on Skyde typically finalize within 30 to 45 minutes on testnet. On mainnet this will be significantly faster. You can safely close this page after submitting — the transfer will complete automatically.
                  </div>
                  <button onClick={!wallet ? connectWallet : handleWithdraw} style={{ ...btnPrimary, width: "100%", padding: "13px", background: "transparent", border: `0.5px solid ${t.border2}`, color: t.txt }}>
                    {!wallet ? "Connect Wallet" : withdrawTxState === "submitting" ? "Processing..." : withdrawTxState === "confirmed" ? "✓ Withdrawal Submitted!" : "Withdraw GEN"}
                  </button>
                  {withdrawTxState === "confirmed" && (
                    <div style={{ marginTop: 10, padding: "12px 14px", background: t.cbg, border: `0.5px solid ${t.cbd}`, borderRadius: 10, fontSize: 12, color: t.cyan }}>
                      ✓ Withdrawal submitted. Your GEN will arrive within 30 to 45 minutes on testnet. You can close this page safely.
                    </div>
                  )}
                </div>

                {/* Claim Earnings */}
                {wallet && lpEarnings && Number(lpEarnings.earnings_wei || 0) > 0 && (
                  <div style={card}>
                    <div style={{ fontSize: 10, fontWeight: 600, letterSpacing: "1px", textTransform: "uppercase", color: t.txt3, marginBottom: 14 }}>Claim Earnings</div>
                    <div style={{ fontSize: 12, color: t.txt2, marginBottom: 14 }}>
                      You have <span style={{ color: t.accent, fontWeight: 500 }}>{weiToEth(String(lpEarnings.earnings_wei))} GEN</span> in uncollected earnings from premiums.
                    </div>
                  <div style={{
                    background: isDark ? "rgba(255,255,255,0.03)" : "rgba(0,0,0,0.03)",
                    border: `0.5px solid ${t.border}`,
                    borderRadius: 10, padding: "12px 14px", marginBottom: 12,
                    fontSize: 11, color: t.txt2, lineHeight: 1.7,
                  }}>
                    Token transfers on Skyde typically finalize within 30 to 45 minutes on testnet. On mainnet this will be significantly faster. You can safely close this page after submitting — the transfer will complete automatically.
                  </div>
                    <button onClick={handleClaimEarnings} style={{ ...btnPrimary, width: "100%", padding: "13px" }}>
                {earningsTxState === "submitting" ? "Processing..." : earningsTxState === "confirmed" ? "✓ Submitted!" : `Collect ${weiToEth(String(lpEarnings.earnings_wei))} GEN`}
                    </button>
                    {earningsTxState === "confirmed" && (
                      <div style={{ marginTop: 10, padding: "12px 14px", background: t.cbg, border: `0.5px solid ${t.cbd}`, borderRadius: 10, fontSize: 12, color: t.cyan }}>
                        ✓ Earnings claim submitted. Your GEN will arrive within 30 to 45 minutes on testnet. You can close this page safely.
                      </div>
                    )}
                  </div>
                )}
              </div>

              <div style={{ display: "flex", flexDirection: "column", gap: 14 }}>
                <div style={card}>
                  <div style={{ fontSize: 10, fontWeight: 600, letterSpacing: "1px", textTransform: "uppercase", color: t.txt3, marginBottom: 18 }}>Pool Health</div>
                  {[
                    { label: "Total pool balance", value: `${weiToEth(stats.pool_balance_wei)} GEN`, color: t.txt },
                    { label: "Free liquidity", value: `${weiToEth(stats.free_liquidity_wei)} GEN`, color: t.cyan },
                    { label: "Active coverage locked", value: `${(weiToEth(stats.pool_balance_wei) - weiToEth(stats.free_liquidity_wei)).toFixed(4)} GEN`, color: t.violet },
                    { label: "Reserve ratio", value: "20%", color: t.txt },
                    { label: "Claims paid lifetime", value: `${weiToEth(stats.total_claims_paid_wei)} GEN`, color: "#ff6b6b" },
                    { label: "Premiums collected lifetime", value: `${weiToEth(stats.total_premiums_collected_wei)} GEN`, color: t.txt },
                    { label: "Your earnings", value: wallet ? (lpEarnings ? `${weiToEth(String(lpEarnings.earnings_wei || 0))} GEN` : "Loading...") : "Connect wallet", color: t.cyan },
                    { label: "Your stake", value: wallet ? (lpEarnings ? `${weiToEth(String(lpEarnings.amount_staked_wei || 0))} GEN` : "Loading...") : "Connect wallet", color: t.violet },
                  ].map(row => (
                    <div key={row.label} style={{ display: "flex", justifyContent: "space-between", padding: "12px 0", borderBottom: `0.5px solid ${t.border}` }}>
                      <span style={{ fontSize: 12, color: t.txt3 }}>{row.label}</span>
                      <span style={{ fontSize: 12, fontWeight: 500, color: row.color }}>{row.value}</span>
                    </div>
                  ))}
                </div>

                <div style={{ ...card, background: isDark ? "rgba(32,220,180,0.04)" : t.cbg, border: `0.5px solid ${t.cbd}` }}>
                  <div style={{ fontSize: 10, fontWeight: 600, letterSpacing: "0.8px", textTransform: "uppercase", color: t.accent, marginBottom: 12 }}>Risk model</div>
                  <div style={{ fontSize: 12, color: t.txt2, lineHeight: 1.75 }}>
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
