# CapFleet walkthrough video — edit plan

## Diagnosis
- Type/purpose: hackathon technical walkthrough for Zyrelyx judges (engineers, AI researchers, technical leaders reviewing asynchronously Dec 8–12).
- Platform: YouTube (Unlisted) linked from Devpost; watched on desktop mostly, sound on assumed but captions carry the argument muted.
- Audience emotion: skepticism first ("another agent wrapper?"), converted by evidence. Tone: calm, precise, receipts-led. No hype voice.
- Length: 2:45 target (hard cap 3:30). Key message: the model proposes, the contract decides, and here is the attack proving it: $881 vs $0.

## Style framework (chosen by editor)
Ad/product-demo framework per the video standard: punchy, text-heavy, proof early. Screen-capture of the real demo site and real transactions, directed zooms on the numbers, caption phrases timed to speech. Not a slideshow: the attack replay animates live on screen, totals tick, blocks land with sound hits. Clean product contrast grade (dark UI, green/red proof accents preserved).

## Hook (0:00–0:05)
Full-screen scoreboard frame: **$881 vs $0**. VO: "Same compromised key. One wallet loses eight hundred eighty-one dollars. The other loses zero." No logo, no intro card. The number is the hook.

## Timestamped timeline
- 0:00–0:05 Hook: $881 vs $0 scoreboard, zoom push-in on $0.
- 0:05–0:20 The problem in one scene: "An agent fleet buys data, compute, services. One agent gets prompt-injected. Its key is real. Its instructions say: never spend more than fifty dollars." Show prompt-only wallet draining in the replay's right column.
- 0:20–0:40 CapFleet in one breath: intent → policy engine → settlement diagram animates; safety-owner line on screen: "Deterministic Solidity owns every spend decision. Agents only sign proposals."
- 0:40–1:40 The attack run, live replay: overspend blocked (PerTxCap hit), recipient swap blocked, category hop blocked, replay blocked → quarantine banner lands with a low hit. Governor lifts quarantine (human role named). Split attack: five approvals tick inside the mandate, then AgentEpochCap blocks. Reservation race blocked. Cap-change attempts revert. Running totals visible throughout: attacker $0.
- 1:40–2:05 Fleet isolation: researcher buys data, ops pays infra, while rogue is frozen. "One rogue agent cannot starve the fleet."
- 2:05–2:25 Architecture depth for the 35% criterion: five caps listed with the accounting rule (spent + reserved), timelocked raises vs instant decreases, treasury backing. One terminal frame: test suite green, test count on screen.
- 2:25–2:40 Honesty beat: real-vs-simulated in one line each; epoch-boundary weakness named with the fix. Judges reward volunteered limits.
- 2:40–2:45 Close on the punch: scoreboard returns, "$881 versus zero. The cap lives in the contract, not in the prompt." End card: live demo URL + repo.

## Exact cuts / transitions / zooms
- Hard cuts on each block landing (cut on the refusal, never before it).
- Push-in zooms on: $0 total (0:03), quarantine banner (1:05), AgentEpochCap block (1:25), test count (2:18).
- One deliberate 0.6s silence before the quarantine hit; sound design carries it.
- No crossfades except into the architecture diagram (0:20) and out of it (0:40).

## Captions
Phrase-timed captions (house method), key words highlighted: **$881**, **$0**, **PerTxCap**, **quarantine**, **deterministic**. Never full paragraphs on screen. Caption box sized to wrapped lines, bottom-anchored, frame-checked per beat.

## B-roll / visuals
- Demo site replay captured with Playwright Chromium at each step state (real UI, real numbers).
- BaseScan transaction pages for two refusals (PerTxCap block, quarantine) as receipts.
- Terminal frame of `npm test` passing.
- Architecture diagram: five-layer stack drawn in the demo site's own style.

## Color grade
Clean product contrast; preserve the site's dark palette and green/red proof accents. No cinematic grade; this is evidence footage.

## Music & sound design
Low, minimal electronic bed at -28 LUFS under VO; deliberate hits on each block (short filtered thock), a lower hit + brief silence at quarantine, a soft confirm tick on approvals. VO normalized to -16 LUFS integrated (locked standard). No stock whooshes.

## Export specs
1920×1080, 30fps, H.264 + AAC, captions burned in. Verify with ffprobe; extract frames at hook / quarantine / split-block / test-count / close; check caption legibility and audio presence before upload.

## Retention notes
The number pair appears at 0:00, 1:40 (totals), and 2:40 — judges scrubbing anywhere land on proof. Every 20 seconds a new refusal or number lands; no segment is pure narration. The architecture segment is the only "talking" stretch and it is capped at 20 seconds with the test frame as its visual anchor.
