import { createClient } from "genlayer-js";

const CONTRACT_ADDRESS = "0x7Bd32394fbab5346894aC2489191E3551E26BCD5";

export default async function handler(req, res) {
  res.setHeader("Access-Control-Allow-Origin", "*");
  res.setHeader("Access-Control-Allow-Methods", "GET, POST, OPTIONS");
  if (req.method === "OPTIONS") { res.status(200).end(); return; }

  const { method } = req.query;
  if (!method) { res.status(400).json({ error: "method required" }); return; }

  try {
    const client = createClient({ chain: "testnetBradbury" });
    const result = await client.readContract({
      address: CONTRACT_ADDRESS,
      functionName: method,
      args: [],
      stateStatus: "accepted",
    });
    const parsed = typeof result === "string" ? JSON.parse(result) : result;
    res.status(200).json({ result: parsed });
  } catch (e) {
    res.status(500).json({ error: e.message });
  }
}
