# { "Depends": "py-genlayer:1jb45aa8ynh2a9c9xn3b7qqh8sm5q93hwfp7jqmwsfhh8jpz09h6" }
from genlayer import *
import json


@gl.evm.contract_interface
class _Recipient:
    class View:
        pass
    class Write:
        pass


class InsurancePool(gl.Contract):
    pool_balance: u256
    total_premiums_collected: u256
    total_claims_paid: u256
    total_policies_issued: u256
    owner: str
    policies: TreeMap[str, str]
    lp_positions: TreeMap[str, str]
    claims_log: TreeMap[str, str]
    claims_count: u256
    lp_earnings: TreeMap[str, str]
    pending_payouts: TreeMap[str, str]
    pending_transfers: TreeMap[str, str]

    def __init__(self) -> None:
        self.pool_balance = u256(0)
        self.total_premiums_collected = u256(0)
        self.total_claims_paid = u256(0)
        self.total_policies_issued = u256(0)
        self.owner = gl.message.sender_address.as_hex
        self.policies = TreeMap()
        self.lp_positions = TreeMap()
        self.claims_log = TreeMap()
        self.claims_count = u256(0)
        self.lp_earnings = TreeMap()
        self.pending_payouts = TreeMap()
        self.pending_transfers = TreeMap()

    @gl.public.write.payable
    def fund_pool(self) -> None:
        amount = gl.message.value
        sender = gl.message.sender_address.as_hex
        if sender in self.lp_positions:
            existing = json.loads(self.lp_positions[sender])
            existing["amount_staked"] = str(int(str(existing["amount_staked"])) + int(str(amount)))
            self.lp_positions[sender] = json.dumps(existing)
        else:
            self.lp_positions[sender] = json.dumps({
                "lp_address": sender,
                "amount_staked": str(int(str(amount))),
            })
        self.pool_balance += u256(amount)

    @gl.public.write
    def withdraw_liquidity(self, amount_wei: u256) -> None:
        sender = gl.message.sender_address.as_hex
        found_key = self._find_lp_key(sender)
        assert found_key is not None, "No LP position found"
        pos = json.loads(self.lp_positions[found_key])
        staked = int(str(pos["amount_staked"]))
        amount_int = int(str(amount_wei))
        assert staked >= amount_int, "Cannot withdraw more than staked"
        free = self._get_free_liquidity()
        assert amount_int <= free, "Insufficient free liquidity"
        pos["amount_staked"] = str(staked - amount_int)
        self.lp_positions[found_key] = json.dumps(pos)
        self.pool_balance -= u256(amount_int)
        _Recipient(gl.message.sender_address).emit_transfer(value=u256(amount_int))

    @gl.public.write
    def execute_transfer(self) -> None:
        sender = gl.message.sender_address.as_hex
        found_key = None
        for k in self.pending_transfers:
            if str(k).lower() == sender.lower():
                found_key = k
                break
        assert found_key is not None, "No pending transfer"
        amount_int = int(str(self.pending_transfers[found_key]))
        assert amount_int > 0, "Nothing to transfer"
        del self.pending_transfers[found_key]
        _Recipient(gl.message.sender_address).emit_transfer(value=u256(amount_int))

    @gl.public.write
    def claim_earnings(self) -> None:
        sender = gl.message.sender_address.as_hex
        found_key = self._find_lp_key(sender)
        assert found_key is not None, "No LP position found"
        earnings_key = found_key if found_key in self.lp_earnings else None
        assert earnings_key is not None, "No earnings to claim"
        amount_int = int(str(self.lp_earnings[earnings_key]))
        assert amount_int > 0, "No earnings to claim"
        self.lp_earnings[earnings_key] = "0"
        _Recipient(gl.message.sender_address).emit_transfer(value=u256(amount_int))

    @gl.public.write.payable
    def create_policy(
        self,
        flight_number: str,
        flight_date: str,
        origin: str,
        destination: str,
        delay_threshold_minutes: u256,
        policy_terms: str,
    ) -> str:
        premium = gl.message.value
        assert premium > 0, "Send ETH as premium"
        premium_int = int(str(premium))
        assert len(flight_number) >= 3, "Invalid flight number"
        assert len(flight_date) == 10, "Use YYYY-MM-DD format"
        assert int(delay_threshold_minutes) > 0, "Threshold must be positive"
        import datetime
        today = datetime.datetime.utcnow().strftime("%Y-%m-%d")
        assert flight_date > today, "Policies can only be purchased for future flights (tomorrow or later)"
        # Dynamic multiplier based on delay threshold
        threshold_val = int(delay_threshold_minutes)
        if threshold_val <= 60:
            multiplier = 10
        elif threshold_val <= 90:
            multiplier = 15
        elif threshold_val <= 120:
            multiplier = 20
        else:
            multiplier = 25
        payout_amount = premium_int * multiplier
        free = self._get_free_liquidity()
        assert payout_amount <= free, "Pool has insufficient liquidity"
        self.total_policies_issued += u256(1)
        policy_id = f"SKD-{int(self.total_policies_issued):06d}"
        self.policies[policy_id] = json.dumps({
            "policy_id": policy_id,
            "holder": gl.message.sender_address.as_hex,
            "flight_number": flight_number.upper().strip(),
            "flight_date": flight_date,
            "origin": origin.upper().strip(),
            "destination": destination.upper().strip(),
            "delay_threshold_minutes": int(delay_threshold_minutes),
            "premium_paid": premium_int,
            "payout_amount": payout_amount,
            "policy_terms": policy_terms,
            "status": "active",
            "claim_reason": "",
        })
        pool_before = int(str(self.pool_balance))
        if pool_before > 0:
            for lp_addr, lp_json in self.lp_positions.items():
                lp_data = json.loads(lp_json)
                lp_stake = int(str(lp_data.get("amount_staked", 0)))
                if lp_stake > 0:
                    lp_share = (premium_int * lp_stake) // pool_before
                    if lp_share > 0:
                        existing = int(str(self.lp_earnings[lp_addr])) if lp_addr in self.lp_earnings else 0
                        self.lp_earnings[lp_addr] = str(existing + lp_share)
        self.pool_balance += u256(premium_int)
        self.total_premiums_collected += u256(premium_int)
        return policy_id

    @gl.public.write
    def file_claim(self, policy_id: str) -> None:
        assert policy_id in self.policies, "Policy not found"
        policy = json.loads(self.policies[policy_id])
        sender = gl.message.sender_address.as_hex
        assert policy["holder"] == sender, "Only policyholder can file"
        assert policy["status"] == "active", f"Policy not active: {policy['status']}"
        flight_number = policy["flight_number"]
        flight_date = policy["flight_date"]
        delay_threshold = policy["delay_threshold_minutes"]
        policy_terms = policy["policy_terms"]

        def evaluate_claim() -> str:
            flight_data = gl.nondet.web.render(
                f"https://api.aviationstack.com/v1/flights"
                f"?access_key=9a2d31be16ad78a0acd96637fc1ec0d0"
                f"&flight_iata={flight_number}",
                mode="text"
            )
            prompt = f"""You are an autonomous flight insurance claim adjudicator.
Respond ONLY with valid JSON. No markdown. No text outside the JSON.

POLICY:
- Flight: {flight_number}
- Date: {flight_date}
- Delay threshold: {delay_threshold} minutes (payout ONLY if delay >= {delay_threshold} minutes)
- Policy terms: "{policy_terms}"

CRITICAL RULE: verdict must be "valid" ONLY if delay_minutes >= {delay_threshold}. If delay_minutes < {delay_threshold}, verdict MUST be "denied" and threshold_met MUST be false.

LIVE DATA: {flight_data[:4000]}

Return ONLY this JSON:
{{
    "verdict": "valid" or "denied" or "inconclusive",
    "delay_minutes": <integer or null>,
    "threshold_met": true or false or null,
    "reasoning": "<one sentence explaining verdict>",
    "data_quality": "sufficient" or "partial" or "insufficient"
}}"""
            result = gl.nondet.exec_prompt(prompt, response_format="json")
            try:
                if isinstance(result, dict):
                    parsed = result
                else:
                    parsed = json.loads(str(result))
                return json.dumps(parsed, sort_keys=True)
            except Exception as e:
                return json.dumps({
                    "verdict": "inconclusive",
                    "reasoning": f"Parse error: {str(e)[:100]}",
                    "data_quality": "insufficient",
                    "delay_minutes": None,
                }, sort_keys=True)

        result_json = gl.eq_principle.strict_eq(evaluate_claim)
        verdict_data = json.loads(result_json)
        verdict = verdict_data.get("verdict", "inconclusive").lower()
        reasoning = verdict_data.get("reasoning", "No reasoning")
        delay_minutes = verdict_data.get("delay_minutes")
        data_quality = verdict_data.get("data_quality", "unknown")
        claim_summary = (
            f"Verdict: {verdict.upper()} | "
            f"Delay: {delay_minutes} min | "
            f"Threshold: {delay_threshold} min | "
            f"Data: {data_quality} | "
            f"Reasoning: {reasoning}"
        )
        self.claims_count += u256(1)
        self.claims_log[str(int(self.claims_count))] = json.dumps({
            "policy_id": policy_id,
            "holder": sender,
            "flight_number": flight_number,
            "flight_date": flight_date,
            "delay_threshold_minutes": delay_threshold,
            "verdict": verdict,
            "delay_minutes": delay_minutes,
            "reasoning": reasoning,
            "data_quality": data_quality,
        })
        payout_amount = policy["payout_amount"]
        if verdict == "valid":
            assert int(self.pool_balance) >= payout_amount, "Pool cannot cover payout"
            policy["status"] = "approved"
            policy["claim_reason"] = claim_summary
            self.policies[policy_id] = json.dumps(policy)
            self.pool_balance -= u256(payout_amount)
            self.total_claims_paid += u256(payout_amount)
            self.pending_payouts[policy_id] = str(payout_amount)
        elif verdict == "denied":
            policy["status"] = "denied"
            policy["claim_reason"] = claim_summary
            self.policies[policy_id] = json.dumps(policy)
        else:
            policy["claim_reason"] = claim_summary
            self.policies[policy_id] = json.dumps(policy)

    @gl.public.write
    def collect_payout(self, policy_id: str) -> None:
        assert policy_id in self.policies, "Policy not found"
        policy = json.loads(self.policies[policy_id])
        sender = gl.message.sender_address.as_hex
        assert policy["holder"] == sender, "Only policyholder can collect"
        assert policy["status"] == "approved", "No approved payout for this policy"
        assert policy_id in self.pending_payouts, "No pending payout found"
        payout_amount = int(str(self.pending_payouts[policy_id]))
        del self.pending_payouts[policy_id]
        policy["status"] = "claimed"
        self.policies[policy_id] = json.dumps(policy)
        _Recipient(gl.message.sender_address).emit_transfer(value=u256(payout_amount))

    @gl.public.view
    def get_pending_payout(self, policy_id: str) -> str:
        amount = 0
        for k in self.pending_payouts:
            if str(k) == policy_id:
                amount = int(str(self.pending_payouts[k]))
                break
        return json.dumps({"policy_id": policy_id, "payout_wei": amount})

    @gl.public.view
    def get_pending_transfer(self, lp_address: str) -> str:
        amount = 0
        for k in self.pending_transfers:
            if str(k).lower() == lp_address.lower():
                amount = int(str(self.pending_transfers[k]))
                break
        return json.dumps({"lp_address": lp_address, "amount_wei": amount})

    @gl.public.view
    def get_all_claims(self) -> str:
        result = []
        for _, claim_json in self.claims_log.items():
            result.append(json.loads(claim_json))
        return json.dumps(result)

    @gl.public.view
    def get_policy(self, policy_id: str) -> str:
        assert policy_id in self.policies, "Policy not found"
        return self.policies[policy_id]

    @gl.public.view
    def get_pool_stats(self) -> str:
        return json.dumps({
            "pool_balance_wei": int(self.pool_balance),
            "free_liquidity_wei": self._get_free_liquidity(),
            "total_premiums_collected_wei": int(self.total_premiums_collected),
            "total_claims_paid_wei": int(self.total_claims_paid),
            "total_policies_issued": int(self.total_policies_issued),
        })

    @gl.public.view
    def get_lp_earnings(self, lp_address: str) -> str:
        found_key = self._find_lp_key(lp_address)
        stake = 0
        earnings = 0
        if found_key:
            lp_data = json.loads(self.lp_positions[found_key])
            stake = int(str(lp_data.get("amount_staked", 0)))
            if found_key in self.lp_earnings:
                earnings = int(str(self.lp_earnings[found_key]))
        return json.dumps({
            "lp_address": lp_address,
            "earnings_wei": earnings,
            "amount_staked_wei": stake,
        })

    @gl.public.view
    def get_lp_position(self, lp_address: str) -> str:
        found_key = self._find_lp_key(lp_address)
        if found_key:
            return self.lp_positions[found_key]
        return json.dumps({"lp_address": lp_address, "amount_staked_wei": 0})

    @gl.public.view
    def get_policies_by_holder(self, holder_address: str) -> str:
        result = []
        for policy_id, policy_json in self.policies.items():
            policy = json.loads(policy_json)
            if policy["holder"] == holder_address:
                result.append(policy_id)
        return json.dumps(result)

    def _find_lp_key(self, address: str):
        for k in self.lp_positions:
            if k.lower() == address.lower() or k.lower() == ("0x" + address.lstrip("0x").lower()):
                return k
        return None

    def _get_active_coverage(self) -> int:
        total = 0
        for _, policy_json in self.policies.items():
            policy = json.loads(policy_json)
            if policy["status"] in ("active", "approved"):
                total += policy["payout_amount"]
        return total

    def _get_free_liquidity(self) -> int:
        active_coverage = self._get_active_coverage()
        reserve = (int(self.pool_balance) * 2000) // 10000
        return max(0, int(self.pool_balance) - active_coverage - reserve)
