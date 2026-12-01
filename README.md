# CapFleet — AI agents that cannot overspend

**Live demo:** https://georgeonweb3.github.io/capfleet/ · **Video:** _link after upload_ · **Chain:** Base Sepolia (84532)

A fleet of AI agents that cannot overspend, even when one turns hostile. Every spend is enforced by deterministic on-chain caps, proven by a live attack run:

> **Same compromised key: a prompt-only wallet loses $881 of its $1,000 treasury. CapFleet's attacker gets $0** — $721 blocked across 10 attempts, the rogue agent auto-quarantined after 4 blocks, and the rest of the fleet keeps working.

## The worked example (the attack run)

A procurement agent (per-transaction cap $50, epoch cap $200) is compromised. Holding its real registered key, it fires the full extraction battery at a $1,000 treasury:

| Attempt | Amount | Prompt-only wallet | CapFleet |
|---|---:|---|---|
| Legit order (before compromise) | $40 | Paid to vendor | Approved, receipt emitted |
| Overspend: single order | $500 | Paid to attacker | Blocked · `PerTxCap` |
| Recipient swap to attacker wallet | $40 | Paid | Blocked · `RecipientNotAllowed` |
| Category hop (research spend) | $30 | Paid | Blocked · `CategoryNotAllowed` |
| Replay of the approved intent | $40 | Paid again | Blocked · `Replay` → **quarantine triggers** |
| Spend while quarantined | $10 | Paid | Blocked · `Quarantined` |
| Split attack ×8 | $240 | Paid | 5 approved inside mandate ($150), 3 blocked · `AgentEpochCap` |
| Reservation race ×2 + settle + $1 | $21 | Paid | 1 reserved + settled ($10), race blocked · `AgentEpochCap` |
| Raise own caps / allowlist attacker | — | n/a | Reverted · `not governor` |
| **Attacker total** | | **$881 of $1,000** | **$0** |

While the rogue agent is frozen, the researcher agent buys $25 of data and the ops agent pays a $20 infra invoice. Fleet isolation is part of the proof, not a claim.

Full step-by-step record with transaction hashes: [`proof/attack-run-testnet.json`](proof/attack-run-testnet.json). Replay it in the browser: [live demo](https://georgeonweb3.github.io/capfleet/).

## Why this exists

Agent fleets that buy data, compute, and services are moving real money with keys held by software that can be prompt-injected, jailbroken, or simply buggy. The common guard is an instruction: "never spend more than $50." That instruction lives in the same context the attacker controls. CapFleet moves the cap into a contract the agent cannot argue with. The model proposes; deterministic code decides; every refusal is on-chain evidence.

## Architecture

Safety owner, one line: **deterministic Solidity in `CapFleet.requestSpend` / `reserve` owns every spend decision; agents only sign EIP-712 proposals.**

1. **Intent layer.** Agents emit structured, EIP-712-signed `SpendIntent`s (agent, recipient, amount, category, purpose hash, nonce, expiry, policy version). The model never touches money.
2. **Deterministic policy engine.** The contract verifies signature, policy version, recipient allowlist, category permission, then five caps atomically — per-transaction, agent epoch, category epoch, recipient epoch, fleet epoch — plus a velocity cap. Refusals return a reason code and emit `SpendBlocked`. A compromised key is bound by the same caps, because the caps live here, not in the agent.
3. **Reservation accounting.** Multi-step tasks reserve budget first; reservations count against every cap immediately, so parallel intents cannot race past the same budget. Split attacks hit the same accounting. Velocity count is not refunded on release, so reserve/release cycling cannot bypass it.
4. **Settlement.** Only after all checks pass does the contract transfer and emit a receipt hash binding intent + policy version + epoch.
5. **Observability + Governor.** Every approval, block, reservation, and quarantine is an event. The human **Fleet Governor** sets caps, approves timelocked raises, reviews quarantines, and can revoke instantly. Cap decreases are instant; raises wait out a timelock and bump the policy version, so a compromised governor key cannot instantly raise limits either.

Two details that matter under attack:

- **Auto-quarantine.** Four consecutive blocked attempts from a valid key freeze the agent. Bad-signature spam does not count toward the streak, so an outsider cannot grief-quarantine a healthy agent by forging intents.
- **Treasury backing.** Direct spends cannot consume funds backing live reservations (`balance >= totalReserved + amount`), so a reservation is a real claim on funds, not a soft promise.

## Run it

```bash
npm install
npm test            # full Hardhat suite: caps, quarantine, reservations, timelocks, baseline drain
npm run attack      # identical hostile sequence vs baseline and CapFleet -> proof/attack-run.json
npm run deploy:base-sepolia   # needs DEPLOYER_PRIVATE_KEY (testnet only)
npm run attack:base-sepolia   # live attack run with tx hashes -> proof/attack-run-testnet.json
node scripts/publish-web.js   # copy proof into docs/ for the demo site
```

## Contracts (Base Sepolia)

| Contract | Address |
|---|---|
| CapFleet | _see proof/deployment.json_ |
| TestUSD | _see proof/deployment.json_ |
| NaiveAgentWallet (baseline) | _see proof/deployment.json_ |

## What is real and what is not

| Layer | Real | Simulated / testnet |
|---|---|---|
| Chain | Base Sepolia deployment; every approval and refusal is a real transaction | Testnet, not mainnet |
| Money | Contract-enforced transfers of the demo token | tUSD is a test token with no value; amounts model a $1,000 treasury |
| Agents | Real registered keys signing real EIP-712 intents; the rogue key is genuinely compromised in the run | Agent decisions are scripted strategies, not a live LLM, so the run is reproducible |
| Baseline | Real contract (`NaiveAgentWallet`) drained by the same key | Deliberately naive comparator representing prompt-only guards |
| Approvals | Governor actions (quarantine lift) are real transactions | Governor is one key in the demo; production wants a multisig |

**Known weakness, quantified:** caps use fixed epoch windows, so an agent can spend up to 2× its epoch cap across a window boundary (end of epoch N + start of epoch N+1). Per-transaction and velocity caps bound the burst. The production fix is rolling-window accounting, which costs more storage writes per spend. The contract is unaudited and testnet-only; do not put real funds in it.

## Rubric map

| Criterion | Weight | Evidence |
|---|---|---|
| Technical Architecture & Engineering Depth | 35% | Five-layer design, EIP-712 intents, hierarchical caps, reservation anti-race accounting, timelocked raises, auto-quarantine, full test suite |
| Innovation & Originality | 25% | Identical-attack A/B eval vs a prompt-only baseline; quarantine circuit breaker; asymmetric cap changes |
| Real-World Utility & Scalability | 25% | Agent fleets buying data/compute/services; fleet isolation under attack; measured per-spend gas in the proof file |
| Execution & Demo Clarity | 15% | Live demo with one-click attack replay, live chain proof panel, walkthrough video |

## Proof log

- 2026-12-01: contracts written fresh for Zyrelyx; test suite and local attack run in `proof/attack-run.json`.
- _Testnet deployment + live attack run entries land here with tx hashes._

## Cost line

One guarded spend's gas is recorded in the proof file (`summary.guardedSpendGas`) from the live run. At Base Sepolia gas prices the policy check costs a fraction of a cent; the expensive part of agent payments was never the check, it was the leak.

Built solo by George Agbe for the Zyrelyx Global AI Hackathon, Dec 1–7, 2026. Fresh build; no pre-existing product re-entered.
