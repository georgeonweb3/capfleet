# CapFleet — Devpost submission draft (Zyrelyx Global AI Hackathon)

## Project name
CapFleet

## Tagline
AI agents that cannot overspend, even when one turns hostile.

## What it does (opens with the worked example + number + links)

**Live demo:** https://georgeonweb3.github.io/capfleet/ · **Repo:** https://github.com/georgeonweb3/capfleet · **Video:** _YouTube link_

A procurement agent with a $50 per-transaction cap and a $200 daily mandate gets compromised. Holding its real registered key, it tries to extract $881 from a $1,000 treasury: a $500 overspend, a recipient swap to the attacker's wallet, a category hop, a replay of an approved payment, a split attack of eight $30 spends, a reservation race, and two attempts to raise its own caps.

Against a prompt-only wallet — the common pattern where the spending cap lives in the agent's instructions — the attacker drains **$881 of $1,000**.

Against CapFleet, the attacker receives **$0**. $721 is blocked across 10 attempts, each refusal recorded on-chain with a reason code. After 4 blocked attempts the rogue agent is auto-quarantined. While it is frozen, the researcher agent buys $25 of data and the ops agent pays a $20 infra invoice. The fleet keeps working; only the rogue stops.

CapFleet is a deterministic spend-policy engine for fleets of AI agents. Agents propose spends by signing structured EIP-712 intents. A Solidity contract owns every decision: signature, policy version, recipient allowlist, category permission, and five caps (per-transaction, agent epoch, category epoch, recipient epoch, fleet epoch) plus a velocity cap, checked atomically before any token moves. Multi-step tasks reserve budget first, and reservations count against every cap immediately, so parallel intents cannot race past the same budget. The human Fleet Governor sets caps, approves timelocked raises, reviews quarantines, and can revoke instantly. Cap decreases apply immediately; raises wait out a timelock, so even a compromised governor key cannot instantly raise limits.

## Inspiration
Agent fleets that buy data, compute, and services are starting to move real money with keys held by software that can be prompt-injected or jailbroken. The usual guard is a sentence in a system prompt: "never spend more than $50." That sentence lives in the same context the attacker controls. We wanted the cap to live somewhere the agent cannot argue with, and we wanted the proof to be an attack, not a feature list.

## How we built it
Fresh build, Dec 1–7, 2026. Solidity policy engine (`CapFleet`), a 6-decimal test stablecoin (`TestUSD`), and a deliberately naive baseline wallet (`NaiveAgentWallet`) whose only guard is an off-chain instruction. Hardhat test suite covering every cap, quarantine, reservations, timelocked raises, revocation, replay, and signature forgery. An attack harness runs the identical hostile sequence against both wallets and writes a proof file with every outcome and transaction hash. Deployed on Base Sepolia; the demo site replays the recorded run and reads live contract events. The walkthrough video opens on the attack failing.

## Challenges we ran into
Making refusals auditable: a reverting transaction leaves no log, so blocked spends return a reason code and emit `SpendBlocked` instead of reverting — every denied attempt stays on the permanent record. Making quarantine grief-proof: bad-signature spam must not count toward an agent's blocked streak, or an outsider could freeze a healthy agent by forging intents. Making reservations real: direct spends cannot consume funds backing live reservations, and velocity count is never refunded on release, so reserve/release cycling cannot bypass the velocity cap.

## Accomplishments we're proud of
The identical-attack A/B eval: same key, same sequence, $881 drained vs $0. Auto-quarantine with fleet isolation proven in the same run. Asymmetric cap changes (decreases instant, raises timelocked with policy-version bumps that invalidate stale intents).

## What we learned
A guard described is not a guard proven. The moment the attack run existed, every design argument became a number: which cap caught which attack, how much got through inside the mandate ($200 to an allowlisted vendor, by design), and what the attacker actually received ($0).

## What's next
Rolling-window cap accounting (fixed epochs allow up to 2× epoch cap across a boundary; per-tx and velocity caps bound the burst today). Multisig governor. Mainnet stablecoin integration with per-agent sub-accounts. A policy simulator so operators can dry-run cap changes against historical intent logs before proposing them.

## Built with
Solidity, Hardhat, ethers.js, EIP-712, Base Sepolia, JavaScript, GitHub Pages.

## Honesty box (real vs simulated)
Chain and transactions are real (Base Sepolia). Money is a valueless test token modelling a $1,000 treasury. Agent decisions are scripted strategies signed by real keys, so the run is reproducible; no live LLM is in the loop. The baseline is a deliberately naive comparator. The governor is one key in the demo. The contract is unaudited and testnet-only.

---
_Writing pass record: humanizer + unslop pass to be applied before submission (date + file recorded here)._
