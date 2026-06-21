// src/clients.ts
// Skield Protocol — GenLayer client setup
// Handles read (no wallet) and write (MetaMask) clients separately

import { createClient, studionet } from "genlayer-js";
import type { Account } from "genlayer-js/types";

// ─── Contract Address ──────────────────────────────────────────────────────
// Replace with the address from your deploy script output
export const CONTRACT_ADDRESS = "0x81CE76a34293Eb0Dc9E178C71727496580f060ac";

// ─── Read Client (no wallet needed) ───────────────────────────────────────
// Used for: get_policy, get_pool_stats, get_lp_position, get_coverage_capacity
export const readClient = createClient({
  chain: studionet,
});

// ─── Write Client (requires MetaMask) ─────────────────────────────────────
// Used for: fund_pool, create_policy, file_claim, withdraw_liquidity
export async function getWriteClient(walletAddress: string) {
  const writeClient = createClient({
    chain: studionet,
    account: walletAddress as Account,
    provider: (window as any).ethereum,
  });

  // Switch MetaMask to the correct network before any write
  await writeClient.connect("studionet");

  return writeClient;
}

// ─── Read helpers ──────────────────────────────────────────────────────────

export async function getPoolStats() {
  return readClient.readContract({
    address: CONTRACT_ADDRESS as `0x${string}`,
    functionName: "get_pool_stats",
    args: [],
    stateStatus: "accepted",
  });
}

export async function getPolicy(policyId: string) {
  return readClient.readContract({
    address: CONTRACT_ADDRESS as `0x${string}`,
    functionName: "get_policy",
    args: [policyId],
    stateStatus: "accepted",
  });
}

export async function getLPPosition(address: string) {
  return readClient.readContract({
    address: CONTRACT_ADDRESS as `0x${string}`,
    functionName: "get_lp_position",
    args: [address],
    stateStatus: "accepted",
  });
}

export async function getCoverageCapacity(premiumWei: bigint) {
  return readClient.readContract({
    address: CONTRACT_ADDRESS as `0x${string}`,
    functionName: "get_coverage_capacity",
    args: [premiumWei.toString()],
    stateStatus: "accepted",
  });
}

export async function getPoliciesByHolder(holderAddress: string) {
  return readClient.readContract({
    address: CONTRACT_ADDRESS as `0x${string}`,
    functionName: "get_policies_by_holder",
    args: [holderAddress],
    stateStatus: "accepted",
  });
}

// ─── Write helpers ─────────────────────────────────────────────────────────

export async function fundPool(walletAddress: string, amountWei: bigint) {
  const client = await getWriteClient(walletAddress);
  const txHash = await client.writeContract({
    account: walletAddress as Account,
    address: CONTRACT_ADDRESS as `0x${string}`,
    functionName: "fund_pool",
    args: [],
    value: amountWei,
  });
  return txHash;
}

export async function createPolicy(
  walletAddress: string,
  premiumWei: bigint,
  flightNumber: string,
  flightDate: string,    // "YYYY-MM-DD"
  origin: string,        // "FRA"
  destination: string,   // "LOS"
  delayThresholdMinutes: number,
  policyTerms: string,
) {
  const client = await getWriteClient(walletAddress);
  const txHash = await client.writeContract({
    account: walletAddress as Account,
    address: CONTRACT_ADDRESS as `0x${string}`,
    functionName: "create_policy",
    args: [
      flightNumber,
      flightDate,
      origin,
      destination,
      delayThresholdMinutes,
      policyTerms,
    ],
    value: premiumWei,
  });
  return txHash;
}

export async function fileClaim(walletAddress: string, policyId: string) {
  const client = await getWriteClient(walletAddress);
  const txHash = await client.writeContract({
    account: walletAddress as Account,
    address: CONTRACT_ADDRESS as `0x${string}`,
    functionName: "file_claim",
    args: [policyId],
    value: BigInt(0),
  });
  return txHash;
}

export async function withdrawLiquidity(walletAddress: string, amountWei: bigint) {
  const client = await getWriteClient(walletAddress);
  const txHash = await client.writeContract({
    account: walletAddress as Account,
    address: CONTRACT_ADDRESS as `0x${string}`,
    functionName: "withdraw_liquidity",
    args: [amountWei.toString()],
    value: BigInt(0),
  });
  return txHash;
}

// ─── Transaction poller ────────────────────────────────────────────────────
// Use this after any write to wait for finalization and check result

export async function waitForTx(txHash: string) {
  const receipt = await readClient.waitForTransactionReceipt({
    hash: txHash as `0x${string}`,
    retries: 200,
  });

  const result = receipt.txExecutionResultName;

  if (result === "FINISHED_WITH_RETURN") {
    return { success: true, receipt };
  } else if (result === "FINISHED_WITH_ERROR") {
    return { success: false, receipt, error: "Contract execution error" };
  } else {
    return { success: false, receipt, error: "Transaction not voted / incomplete" };
  }
}
