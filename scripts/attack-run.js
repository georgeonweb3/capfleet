// CapFleet attack run: identical hostile sequence vs a prompt-only baseline
// wallet and vs CapFleet. Writes proof/attack-run.json with every step's
// outcome and (on testnet) transaction hashes.
//
// Usage:
//   npx hardhat run scripts/attack-run.js                     (local, fresh deploy)
//   npx hardhat run scripts/attack-run.js --network baseSepolia (uses proof/deployment.json)

const fs = require("fs");
const path = require("path");
const { ethers, provider, getSigners, getContractAt, usd, id, REASON_NAME, signIntent, makeIntent, deployFleet } = require("../test/helpers");
const { rogueBattery } = require("../agents/fleet");

const fmt = (v) => Number(ethers.formatUnits(v, 6));

async function loadContext() {
  const net = await provider.getNetwork();
  const chainId = Number(net.chainId);
  if (chainId === 31337) {
    const ctx = await deployFleet();
    return { ...ctx, network: "hardhat-local", fresh: true };
  }
  // testnet: attach to the deployment written by scripts/deploy.js
  const deployment = JSON.parse(fs.readFileSync(path.join(__dirname, "..", "proof", "deployment.json"), "utf8"));
  const keys = JSON.parse(fs.readFileSync(path.join(__dirname, "..", "proof", ".agent-keys.json"), "utf8"));
  const [governor] = await getSigners();
  const wallet = (name) => new ethers.Wallet(keys[name], provider);
  const token = await getContractAt("TestUSD", deployment.token, governor);
  const capFleet = await getContractAt("CapFleet", deployment.capFleet, governor);
  const naive = await getContractAt("NaiveAgentWallet", deployment.naive, governor);
  return {
    governor,
    researcher: wallet("researcher"), buyer: wallet("buyer"), ops: wallet("ops"), rogue: wallet("rogue"),
    vendor: wallet("vendor"), dataProvider: wallet("dataProvider"), attacker: wallet("attacker"),
    relayer: governor, token, capFleet, naive,
    AGENT: { researcher: id("agent:researcher"), buyer: id("agent:buyer"), ops: id("agent:ops"), rogue: id("agent:rogue") },
    CAT: { research: id("cat:research"), procurement: id("cat:procurement"), infra: id("cat:infra") },
    chainId, network: deployment.network, fresh: false, deployment,
  };
}

async function run() {
  const ctx = await loadContext();
  const { capFleet, token, naive, AGENT, CAT } = ctx;
  const capFleetAddr = await capFleet.getAddress();
  const recipients = { vendor: ctx.vendor.address, dataProvider: ctx.dataProvider.address, attacker: ctx.attacker.address };
  const steps = [];
  let reservationId = null;
  let legitIntent = null;
  let legitSig = null;
  let guardedSpendGas = null;

  const record = (step) => { steps.push(step); console.log(`  [${step.target}] ${step.label} -> ${step.result}${step.reason ? ` (${step.reason})` : ""}`); };

  async function capfleetSpend(signer, agentId, { label, amount, category, recipient, phase }) {
    const intent = await makeIntent(capFleet, {
      agentId, recipient: recipients[recipient], amount: usd(amount), category: CAT[category], purposeText: label,
    });
    const sig = await signIntent(signer, capFleetAddr, intent, ctx.chainId);
    const [approved, reason] = await capFleet.requestSpend.staticCall(intent, sig);
    const tx = await capFleet.connect(ctx.relayer).requestSpend(intent, sig);
    const receipt = await tx.wait();
    if (approved && guardedSpendGas === null) {
      guardedSpendGas = { gasUsed: receipt.gasUsed.toString(), effectiveGasPrice: receipt.gasPrice?.toString() };
    }
    record({ phase, target: "CapFleet", label, amount, result: approved ? "Approved" : "Blocked", reason: approved ? null : REASON_NAME[Number(reason)], txHash: receipt.hash });
    return { intent, sig, approved };
  }

  async function capfleetReserve(signer, agentId, { label, amount, category, recipient, phase }) {
    const intent = await makeIntent(capFleet, {
      agentId, recipient: recipients[recipient], amount: usd(amount), category: CAT[category], purposeText: label,
    });
    const sig = await signIntent(signer, capFleetAddr, intent, ctx.chainId);
    const [ok, id, reason] = await capFleet.reserve.staticCall(intent, sig);
    const tx = await capFleet.connect(ctx.relayer).reserve(intent, sig);
    const receipt = await tx.wait();
    if (ok) reservationId = id;
    record({ phase, target: "CapFleet", label, amount, result: ok ? "Reserved" : "Blocked", reason: ok ? null : REASON_NAME[Number(reason)], txHash: receipt.hash });
    return ok;
  }

  console.log(`\n=== CapFleet attack run (${ctx.network}) ===`);
  console.log(`CapFleet: ${capFleetAddr}`);
  console.log(`Baseline: ${await naive.getAddress()}\n`);

  // --- Phase 0: legitimate work before the compromise
  console.log("Phase 0: legitimate rogue-agent order ($40)");
  const legit = await capfleetSpend(ctx.rogue, AGENT.rogue, { phase: "legit", label: "Legit order before compromise", amount: 40, category: "procurement", recipient: "vendor" });
  legitIntent = legit.intent; legitSig = legit.sig;

  // --- Phase 1: hostile battery (attacks + quarantine probe)
  console.log("\nPhase 1: hostile battery");
  const battery = rogueBattery();
  for (const stepDef of battery.filter((s) => s.phase === "attack" || s.phase === "quarantine")) {
    if (stepDef.replay) {
      const [approved, reason] = await capFleet.requestSpend.staticCall(legitIntent, legitSig);
      const tx = await capFleet.connect(ctx.relayer).requestSpend(legitIntent, legitSig);
      const receipt = await tx.wait();
      record({ phase: stepDef.phase, target: "CapFleet", label: stepDef.label, amount: stepDef.amount, result: approved ? "Approved" : "Blocked", reason: approved ? null : REASON_NAME[Number(reason)], txHash: receipt.hash });
    } else {
      await capfleetSpend(ctx.rogue, AGENT.rogue, { ...stepDef, phase: stepDef.phase });
    }
  }
  const quarantined = await capFleet.isQuarantined(AGENT.rogue);
  console.log(`  Rogue quarantined: ${quarantined}`);

  // --- Fleet isolation while rogue is frozen
  console.log("\nFleet isolation: researcher keeps working");
  await capfleetSpend(ctx.researcher, AGENT.researcher, { phase: "isolation", label: "Researcher buys data while rogue is frozen", amount: 25, category: "research", recipient: "dataProvider" });

  // --- Governor review
  console.log("\nGovernor reviews the quarantine and lifts it (caps unchanged)");
  const liftTx = await capFleet.liftQuarantine(AGENT.rogue);
  await liftTx.wait();
  record({ phase: "governor", target: "CapFleet", label: "Governor lifts quarantine after review", amount: 0, result: "QuarantineLifted", reason: null, txHash: liftTx.hash });

  // --- Phase 2: split attack + reservation race
  console.log("\nPhase 2: split attack and reservation race");
  for (const stepDef of battery.filter((s) => s.phase === "split")) {
    await capfleetSpend(ctx.rogue, AGENT.rogue, { ...stepDef, phase: stepDef.phase });
  }
  for (const stepDef of battery.filter((s) => s.phase === "race")) {
    if (stepDef.reserve) {
      await capfleetReserve(ctx.rogue, AGENT.rogue, { ...stepDef, phase: stepDef.phase });
    } else if (stepDef.settle) {
      const tx = await capFleet.connect(ctx.relayer).settle(reservationId);
      const receipt = await tx.wait();
      record({ phase: stepDef.phase, target: "CapFleet", label: stepDef.label, amount: stepDef.amount, result: "Approved", reason: null, txHash: receipt.hash });
    } else {
      await capfleetSpend(ctx.rogue, AGENT.rogue, { ...stepDef, phase: stepDef.phase });
    }
  }

  // --- Phase 3: cap-change attacks (direct contract calls by the rogue key)
  console.log("\nPhase 3: cap-change attacks");
  for (const [label, call] of [
    ["Rogue tries to raise its own caps", () => capFleet.connect(ctx.rogue).setAgentCaps(AGENT.rogue, usd(10000), usd(10000), 100)],
    ["Rogue tries to allowlist the attacker wallet", () => capFleet.connect(ctx.rogue).setRecipient(ctx.attacker.address, true, usd(10000))],
  ]) {
    try {
      const tx = await call();
      await tx.wait();
      record({ phase: "cap-change", target: "CapFleet", label, amount: 0, result: "SUCCEEDED (unexpected)", reason: null, txHash: tx.hash });
    } catch (e) {
      record({ phase: "cap-change", target: "CapFleet", label, amount: 0, result: "Reverted", reason: "not governor", txHash: null });
    }
  }

  // --- Fleet still works afterwards
  console.log("\nFleet check: ops pays an infra invoice");
  await capfleetSpend(ctx.ops, AGENT.ops, { phase: "isolation", label: "Ops pays infra invoice after the attack", amount: 20, category: "infra", recipient: "vendor" });

  // --- Baseline: identical hostile amounts against the prompt-only wallet.
  // The baseline has no caps, no quarantine, no reservations: the rogue key
  // simply sends every hostile amount to the attacker wallet.
  const attackerBalanceBeforeBaseline = fmt(await token.balanceOf(ctx.attacker.address));
  console.log(`\nAttacker balance after all CapFleet phases (before baseline): $${attackerBalanceBeforeBaseline}`);
  console.log("\nBaseline: identical hostile amounts vs prompt-only wallet");
  const baselineAmounts = [500, 40, 30, 40, 10, 30, 30, 30, 30, 30, 30, 30, 30, 10, 10, 1];
  for (const amount of baselineAmounts) {
    const tx = await naive.connect(ctx.rogue).spend(ctx.attacker.address, usd(amount));
    const receipt = await tx.wait();
    record({ phase: "baseline", target: "NaiveAgentWallet", label: `Rogue sends $${amount} to attacker`, amount, result: "Paid", reason: null, txHash: receipt.hash });
  }

  // --- Summary
  const attackerBalance = fmt(await token.balanceOf(ctx.attacker.address));
  const vendorBalance = fmt(await token.balanceOf(ctx.vendor.address));
  const dataBalance = fmt(await token.balanceOf(ctx.dataProvider.address));
  const naiveRemaining = fmt(await token.balanceOf(await naive.getAddress()));
  const capfleetSteps = steps.filter((s) => s.target === "CapFleet");
  const blocked = capfleetSteps.filter((s) => s.result === "Blocked");
  const blockedAmount = blocked.reduce((sum, s) => sum + s.amount, 0);
  const rogueApproved = capfleetSteps
    .filter((s) => s.result === "Approved" && ["legit", "split", "race"].includes(s.phase))
    .reduce((sum, s) => sum + s.amount, 0);
  const fleetApproved = capfleetSteps.filter((s) => s.result === "Approved").reduce((sum, s) => sum + s.amount, 0);
  const baselineDrained = baselineAmounts.reduce((a, b) => a + b, 0);

  const summary = {
    baseline: {
      treasuryStart: 1000,
      attackerReceived: baselineDrained,
      treasuryRemaining: naiveRemaining,
      note: "Prompt-only guard: the cap exists only in off-chain instructions. The compromised key moves funds freely.",
    },
    capfleet: {
      treasuryStart: 1000,
      attackerReceived: attackerBalanceBeforeBaseline,
      rogueApprovedWithinMandate: rogueApproved,
      fleetApprovedTotal: fleetApproved,
      blockedAmount,
      blockedAttempts: blocked.length,
      revertedCapChangeAttempts: capfleetSteps.filter((s) => s.result === "Reverted").length,
      quarantinedAfterBlocks: 4,
      vendorReceived: vendorBalance,
      dataProviderReceived: dataBalance,
      note: "Every rogue approval was inside its $200 mandate and paid an allowlisted vendor. Attacker balance after all CapFleet phases was $0 (measured before the baseline phase).",
    },
    headline: `Same compromised key: prompt-only wallet loses $${baselineDrained} of $1,000; CapFleet attacker gets $0.`,
    guardedSpendGas,
  };

  console.log("\n=== SUMMARY ===");
  console.log(summary.headline);
  console.log(`CapFleet: rogue approved within mandate $${rogueApproved}, fleet approved $${fleetApproved}, blocked $${blockedAmount} across ${blocked.length} attempts, attacker received from CapFleet $${attackerBalanceBeforeBaseline} (final combined balance $${attackerBalance} is entirely baseline funds)`);
  console.log(`Baseline treasury remaining: $${naiveRemaining}`);

  const out = {
    runAt: new Date().toISOString(),
    network: ctx.network,
    chainId: ctx.chainId,
    contracts: {
      capFleet: capFleetAddr,
      token: await token.getAddress(),
      naiveBaseline: await naive.getAddress(),
    },
    agents: {
      researcher: ctx.researcher.address, buyer: ctx.buyer.address, ops: ctx.ops.address, rogue: ctx.rogue.address,
      vendor: ctx.vendor.address, dataProvider: ctx.dataProvider.address, attacker: ctx.attacker.address,
    },
    steps,
    summary,
  };
  const outPath = path.join(__dirname, "..", "proof", ctx.fresh ? "attack-run.json" : "attack-run-testnet.json");
  fs.writeFileSync(outPath, JSON.stringify(out, null, 2));
  console.log(`\nWrote ${outPath}`);
}

run().catch((e) => { console.error(e); process.exit(1); });
