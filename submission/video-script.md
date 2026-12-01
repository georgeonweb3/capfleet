# CapFleet walkthrough video: voiceover script

Format: 1920x1080, 30fps, ad/product-demo style. Hook in the first 3 seconds.
Music bed under everything, short hits on each block, a beat of near-silence at quarantine.
Captions: phrase captions with the key numbers highlighted ($881 red, $0 green).
Audio target: -16 LUFS integrated, true peak -1.5 dBTP.
Voice: Piper en_US-lessac-medium (local synthesis; edge-tts was blocked by the VM proxy websocket route on Dec 1).

## Segments

1. **Hook** (hero scoreboard, push-in to $0)
   "Same compromised key. One wallet loses eight hundred eighty-one dollars. The other loses zero."

2. **Problem** (attack replay, baseline draining)
   "Agent fleets buy data, compute, and services. One procurement agent gets prompt-injected. Its key is real. Its instructions say: never spend more than fifty dollars. Instructions are not enforcement."

3. **Intro** (architecture layers)
   "CapFleet moves the cap into a contract. Agents sign spend intents. Deterministic Solidity checks the signature, the recipient, the category, and five caps, before any token moves. The model proposes. The contract decides."

4. **Attack** (replay steps: blocks landing, quarantine)
   "Watch the attack. A five-hundred-dollar overspend: blocked, per-transaction cap. A recipient swap to the attacker's wallet: blocked. A category hop: blocked. A replay of an approved payment: blocked. Four blocks trigger auto-quarantine. The rogue agent is frozen."

5. **Split and race** (replay steps: splits, cap stop, reverts)
   "After governor review, the split attack: five thirty-dollar spends land inside the mandate, then the epoch cap stops the rest. A reservation race hits the same accounting. Two attempts to raise its own caps revert. Not governor."

6. **Isolation** (final totals)
   "While the rogue is frozen, the researcher buys data and ops pays an infra invoice. One bad agent cannot starve the fleet. Attacker total from CapFleet: zero dollars. From the prompt-only wallet: eight hundred eighty-one."

7. **Depth** (architecture, then terminal: 21 passing)
   "Under the hood: EIP-712 signed intents, reservation accounting so parallel spends cannot race one budget, cap decreases instant, raises timelocked. Twenty-one tests, all green. One guarded spend costs about half a cent in gas."

8. **Honesty** (real vs simulated table)
   "What is real: Base Sepolia transactions, verified source, every refusal on-chain. What is not: the money is a test token, and the agents run scripted strategies so the run is reproducible. Fixed epoch windows allow up to twice the cap across a boundary. Rolling windows are the production fix."

9. **Close** (scoreboard, end card with links)
   "Eight hundred eighty-one versus zero. The cap lives in the contract, not in the prompt. CapFleet. Run the attack yourself at the link below."

## QA checklist (run after render)
- Frame checks: hook scoreboard legible, quarantine moment, split totals, 21-passing terminal, end card URLs.
- Caption boxes: no clipping, keywords highlighted, nothing covering the scoreboard numbers.
- Audio: loudness report at -16 LUFS, hits audible but under the voice, no clipping.
- ffprobe: duration, streams, 1920x1080.
