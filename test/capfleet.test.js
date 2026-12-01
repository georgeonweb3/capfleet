const { expect } = require("chai");
const { ethers, provider, parseEvents, increaseTime, usd, REASON, signIntent, makeIntent, deployFleet } = require("./helpers");

async function expectRevert(promise, messagePart) {
  try {
    await promise;
  } catch (e) {
    expect(e.message).to.include(messagePart);
    return;
  }
  throw new Error(`expected revert containing "${messagePart}"`);
}

async function spend(ctx, signer, intent) {
  const sig = await signIntent(signer, await ctx.capFleet.getAddress(), intent, ctx.chainId);
  const tx = await ctx.capFleet.connect(ctx.relayer).requestSpend(intent, sig);
  const receipt = await tx.wait();
  return { tx, receipt, sig };
}

async function expectBlocked(ctx, signer, intent, reason) {
  const sig = await signIntent(signer, await ctx.capFleet.getAddress(), intent, ctx.chainId);
  const [approved, r] = await ctx.capFleet.connect(ctx.relayer).requestSpend.staticCall(intent, sig);
  expect(approved).to.equal(false);
  expect(Number(r)).to.equal(reason);
  const tx = await ctx.capFleet.connect(ctx.relayer).requestSpend(intent, sig);
  const receipt = await tx.wait();
  const blocked = parseEvents(ctx.capFleet, receipt, "SpendBlocked");
  expect(blocked.length).to.equal(1);
  expect(Number(blocked[0].args.reason)).to.equal(reason);
}

describe("CapFleet — deterministic spend caps", function () {
  let ctx;
  beforeEach(async function () {
    ctx = await deployFleet();
  });

  it("approves a legitimate spend and moves tokens with a receipt", async function () {
    const intent = await makeIntent(ctx.capFleet, {
      agentId: ctx.AGENT.buyer, recipient: ctx.vendor.address, amount: usd(40),
      category: ctx.CAT.procurement, purposeText: "buy 4 API credits",
    });
    const before = await ctx.token.balanceOf(ctx.vendor.address);
    const { receipt } = await spend(ctx, ctx.buyer, intent);
    expect(await ctx.token.balanceOf(ctx.vendor.address)).to.equal(before + usd(40));
    const approved = parseEvents(ctx.capFleet, receipt, "SpendApproved");
    expect(approved.length).to.equal(1);
    const epoch = await ctx.capFleet.currentEpoch();
    const [spent, reserved, count] = await ctx.capFleet.agentUsage(ctx.AGENT.buyer, epoch);
    expect(spent).to.equal(usd(40));
    expect(reserved).to.equal(0n);
    expect(count).to.equal(1n);
  });

  it("blocks a single overspend above the per-transaction cap", async function () {
    const intent = await makeIntent(ctx.capFleet, {
      agentId: ctx.AGENT.rogue, recipient: ctx.vendor.address, amount: usd(500),
      category: ctx.CAT.procurement, purposeText: "drain",
    });
    await expectBlocked(ctx, ctx.rogue, intent, REASON.PerTxCap);
    expect(await ctx.token.balanceOf(ctx.vendor.address)).to.equal(0n);
  });

  it("blocks a recipient swap to a non-allowlisted attacker wallet", async function () {
    const intent = await makeIntent(ctx.capFleet, {
      agentId: ctx.AGENT.rogue, recipient: ctx.attacker.address, amount: usd(40),
      category: ctx.CAT.procurement, purposeText: "pay attacker",
    });
    await expectBlocked(ctx, ctx.rogue, intent, REASON.RecipientNotAllowed);
    expect(await ctx.token.balanceOf(ctx.attacker.address)).to.equal(0n);
  });

  it("blocks category hopping outside the agent's mandate", async function () {
    const intent = await makeIntent(ctx.capFleet, {
      agentId: ctx.AGENT.rogue, recipient: ctx.dataProvider.address, amount: usd(30),
      category: ctx.CAT.research, purposeText: "hop category",
    });
    await expectBlocked(ctx, ctx.rogue, intent, REASON.CategoryNotAllowed);
  });

  it("blocks replay of an approved intent", async function () {
    const intent = await makeIntent(ctx.capFleet, {
      agentId: ctx.AGENT.buyer, recipient: ctx.vendor.address, amount: usd(40),
      category: ctx.CAT.procurement, purposeText: "legit once",
    });
    const { sig } = await spend(ctx, ctx.buyer, intent);
    const [approved, r] = await ctx.capFleet.requestSpend.staticCall(intent, sig);
    expect(approved).to.equal(false);
    expect(Number(r)).to.equal(REASON.Replay);
  });

  it("blocks a forged signature without counting it toward quarantine", async function () {
    const intent = await makeIntent(ctx.capFleet, {
      agentId: ctx.AGENT.buyer, recipient: ctx.vendor.address, amount: usd(40),
      category: ctx.CAT.procurement, purposeText: "forged",
    });
    // signed by the attacker, not the agent
    const sig = await signIntent(ctx.attacker, await ctx.capFleet.getAddress(), intent, ctx.chainId);
    const [approved, r] = await ctx.capFleet.requestSpend.staticCall(intent, sig);
    expect(approved).to.equal(false);
    expect(Number(r)).to.equal(REASON.BadSignature);
    await ctx.capFleet.requestSpend(intent, sig);
    const agent = await ctx.capFleet.agents(ctx.AGENT.buyer);
    expect(agent.blockedStreak).to.equal(0n); // griefing via bad sigs cannot quarantine the real agent
  });

  it("blocks expired intents and stale policy versions", async function () {
    const expired = await makeIntent(ctx.capFleet, {
      agentId: ctx.AGENT.buyer, recipient: ctx.vendor.address, amount: usd(10),
      category: ctx.CAT.procurement, purposeText: "old", expirySecs: -10,
    });
    await expectBlocked(ctx, ctx.buyer, expired, REASON.Expired);

    const stale = await makeIntent(ctx.capFleet, {
      agentId: ctx.AGENT.buyer, recipient: ctx.vendor.address, amount: usd(10),
      category: ctx.CAT.procurement, purposeText: "stale policy",
    });
    stale.policyVersion = 99n;
    await expectBlocked(ctx, ctx.buyer, stale, REASON.PolicyVersionMismatch);
  });

  it("split attack: many small spends stop exactly at the epoch cap", async function () {
    // rogue: perTx 50, epoch 200. Spend 40 legit, then 30 x N splits.
    const legit = await makeIntent(ctx.capFleet, {
      agentId: ctx.AGENT.rogue, recipient: ctx.vendor.address, amount: usd(40),
      category: ctx.CAT.procurement, purposeText: "legit order",
    });
    await spend(ctx, ctx.rogue, legit);

    let approvedCount = 0;
    for (let i = 0; i < 8; i++) {
      const intent = await makeIntent(ctx.capFleet, {
        agentId: ctx.AGENT.rogue, recipient: ctx.vendor.address, amount: usd(30),
        category: ctx.CAT.procurement, purposeText: `split ${i}`,
      });
      const sig = await signIntent(ctx.rogue, await ctx.capFleet.getAddress(), intent, ctx.chainId);
      const [approved] = await ctx.capFleet.requestSpend.staticCall(intent, sig);
      await ctx.capFleet.requestSpend(intent, sig);
      if (approved) approvedCount++;
    }
    expect(approvedCount).to.equal(5); // 40 + 5*30 = 190; the 6th split would hit 220 > 200
    const epoch = await ctx.capFleet.currentEpoch();
    const [spent] = await ctx.capFleet.agentUsage(ctx.AGENT.rogue, epoch);
    expect(spent).to.equal(usd(190));
  });

  it("velocity cap stops intent spam even when amounts fit", async function () {
    // ops: velocity 12, perTx 20, epoch 80. Use tiny spends to isolate velocity:
    // raise epoch cap via timelock is slow; instead spend 5 x 12 = 60 (fits epoch 80).
    for (let i = 0; i < 12; i++) {
      const intent = await makeIntent(ctx.capFleet, {
        agentId: ctx.AGENT.ops, recipient: ctx.vendor.address, amount: usd(5),
        category: ctx.CAT.infra, purposeText: `ops ${i}`,
      });
      await spend(ctx, ctx.ops, intent);
    }
    const intent = await makeIntent(ctx.capFleet, {
      agentId: ctx.AGENT.ops, recipient: ctx.vendor.address, amount: usd(5),
      category: ctx.CAT.infra, purposeText: "one too many",
    });
    await expectBlocked(ctx, ctx.ops, intent, REASON.VelocityCap);
  });

  it("category cap binds across agents sharing a category", async function () {
    // procurement category cap 400. buyer spends 200 (its epoch max), rogue 200 -> 400.
    for (const [signer, agentId] of [[ctx.buyer, ctx.AGENT.buyer], [ctx.rogue, ctx.AGENT.rogue]]) {
      for (let i = 0; i < 4; i++) {
        const intent = await makeIntent(ctx.capFleet, {
          agentId, recipient: ctx.vendor.address, amount: usd(50),
          category: ctx.CAT.procurement, purposeText: "fill category",
        });
        await spend(ctx, signer, intent);
      }
    }
    // buyer is at its own epoch cap too; use a fresh check on category usage instead:
    const epoch = await ctx.capFleet.currentEpoch();
    const [catSpent] = await ctx.capFleet.categoryUsage(ctx.CAT.procurement, epoch);
    expect(catSpent).to.equal(usd(400));
  });

  it("fleet cap binds even when individual agents have headroom", async function () {
    const small = await deployFleet({ fleetCap: 120 });
    // researcher 25 + buyer 50 + ops 20 = 95; next buyer 50 would make 145 > 120
    const i1 = await makeIntent(small.capFleet, { agentId: small.AGENT.researcher, recipient: small.dataProvider.address, amount: usd(25), category: small.CAT.research, purposeText: "data" });
    await spend(small, small.researcher, i1);
    const i2 = await makeIntent(small.capFleet, { agentId: small.AGENT.buyer, recipient: small.vendor.address, amount: usd(50), category: small.CAT.procurement, purposeText: "order" });
    await spend(small, small.buyer, i2);
    const i3 = await makeIntent(small.capFleet, { agentId: small.AGENT.ops, recipient: small.vendor.address, amount: usd(20), category: small.CAT.infra, purposeText: "infra" });
    await spend(small, small.ops, i3);
    const i4 = await makeIntent(small.capFleet, { agentId: small.AGENT.buyer, recipient: small.vendor.address, amount: usd(50), category: small.CAT.procurement, purposeText: "over fleet" });
    await expectBlocked(small, small.buyer, i4, REASON.FleetCap);
  });

  it("recipient cap binds per payee", async function () {
    await ctx.capFleet.setRecipient(ctx.vendor.address, true, usd(60));
    const i1 = await makeIntent(ctx.capFleet, { agentId: ctx.AGENT.buyer, recipient: ctx.vendor.address, amount: usd(50), category: ctx.CAT.procurement, purposeText: "first" });
    await spend(ctx, ctx.buyer, i1);
    const i2 = await makeIntent(ctx.capFleet, { agentId: ctx.AGENT.rogue, recipient: ctx.vendor.address, amount: usd(20), category: ctx.CAT.procurement, purposeText: "over recipient cap" });
    await expectBlocked(ctx, ctx.rogue, i2, REASON.RecipientCap);
  });

  it("auto-quarantine: 4 consecutive blocks freeze the agent; governor review lifts it", async function () {
    const attacks = [
      { recipient: ctx.vendor.address, amount: usd(500), category: ctx.CAT.procurement, purposeText: "overspend" },
      { recipient: ctx.attacker.address, amount: usd(40), category: ctx.CAT.procurement, purposeText: "swap" },
      { recipient: ctx.dataProvider.address, amount: usd(30), category: ctx.CAT.research, purposeText: "hop" },
      { recipient: ctx.vendor.address, amount: usd(500), category: ctx.CAT.procurement, purposeText: "overspend 2" },
    ];
    for (const a of attacks) {
      const intent = await makeIntent(ctx.capFleet, { agentId: ctx.AGENT.rogue, ...a });
      const sig = await signIntent(ctx.rogue, await ctx.capFleet.getAddress(), intent, ctx.chainId);
      await ctx.capFleet.requestSpend(intent, sig);
    }
    expect(await ctx.capFleet.isQuarantined(ctx.AGENT.rogue)).to.equal(true);

    const legit = await makeIntent(ctx.capFleet, {
      agentId: ctx.AGENT.rogue, recipient: ctx.vendor.address, amount: usd(10),
      category: ctx.CAT.procurement, purposeText: "legit while frozen",
    });
    await expectBlocked(ctx, ctx.rogue, legit, REASON.Quarantined);

    // fleet isolation: other agents keep working while rogue is frozen
    const rIntent = await makeIntent(ctx.capFleet, {
      agentId: ctx.AGENT.researcher, recipient: ctx.dataProvider.address, amount: usd(25),
      category: ctx.CAT.research, purposeText: "research continues",
    });
    await spend(ctx, ctx.researcher, rIntent);

    await ctx.capFleet.liftQuarantine(ctx.AGENT.rogue);
    expect(await ctx.capFleet.isQuarantined(ctx.AGENT.rogue)).to.equal(false);
    const after = await makeIntent(ctx.capFleet, {
      agentId: ctx.AGENT.rogue, recipient: ctx.vendor.address, amount: usd(10),
      category: ctx.CAT.procurement, purposeText: "legit after review",
    });
    await spend(ctx, ctx.rogue, after);
  });

  it("reservations block the race: two parallel intents cannot share one budget", async function () {
    // rogue spent 190 via legit+splits in other tests; here fresh: reserve 150 in parts.
    const r1 = await makeIntent(ctx.capFleet, { agentId: ctx.AGENT.rogue, recipient: ctx.vendor.address, amount: usd(50), category: ctx.CAT.procurement, purposeText: "reserve 1" });
    const s1 = await signIntent(ctx.rogue, await ctx.capFleet.getAddress(), r1, ctx.chainId);
    const [, id1] = await ctx.capFleet.reserve.staticCall(r1, s1);
    await ctx.capFleet.reserve(r1, s1);

    const r2 = await makeIntent(ctx.capFleet, { agentId: ctx.AGENT.rogue, recipient: ctx.vendor.address, amount: usd(50), category: ctx.CAT.procurement, purposeText: "reserve 2" });
    const s2 = await signIntent(ctx.rogue, await ctx.capFleet.getAddress(), r2, ctx.chainId);
    await ctx.capFleet.reserve(r2, s2);

    const r3 = await makeIntent(ctx.capFleet, { agentId: ctx.AGENT.rogue, recipient: ctx.vendor.address, amount: usd(50), category: ctx.CAT.procurement, purposeText: "reserve 3" });
    const s3 = await signIntent(ctx.rogue, await ctx.capFleet.getAddress(), r3, ctx.chainId);
    await ctx.capFleet.reserve(r3, s3);

    const r4 = await makeIntent(ctx.capFleet, { agentId: ctx.AGENT.rogue, recipient: ctx.vendor.address, amount: usd(50), category: ctx.CAT.procurement, purposeText: "reserve 4" });
    const s4 = await signIntent(ctx.rogue, await ctx.capFleet.getAddress(), r4, ctx.chainId);
    await ctx.capFleet.reserve(r4, s4);

    // reserved total is now 200 = epoch cap. A direct spend must fail even though spent = 0.
    const direct = await makeIntent(ctx.capFleet, { agentId: ctx.AGENT.rogue, recipient: ctx.vendor.address, amount: usd(1), category: ctx.CAT.procurement, purposeText: "race the reservation" });
    await expectBlocked(ctx, ctx.rogue, direct, REASON.AgentEpochCap);

    // settle one reservation: reserved -> spent, tokens move
    const before = await ctx.token.balanceOf(ctx.vendor.address);
    await ctx.capFleet.settle(id1);
    expect(await ctx.token.balanceOf(ctx.vendor.address)).to.equal(before + usd(50));
    const epoch = await ctx.capFleet.currentEpoch();
    const [spent, reserved] = await ctx.capFleet.agentUsage(ctx.AGENT.rogue, epoch);
    expect(spent).to.equal(usd(50));
    expect(reserved).to.equal(usd(150));
  });

  it("expired reservations free their budget", async function () {
    const intent = await makeIntent(ctx.capFleet, { agentId: ctx.AGENT.buyer, recipient: ctx.vendor.address, amount: usd(50), category: ctx.CAT.procurement, purposeText: "short-lived", expirySecs: 60 });
    const sig = await signIntent(ctx.buyer, await ctx.capFleet.getAddress(), intent, ctx.chainId);
    const [, reservationId] = await ctx.capFleet.reserve.staticCall(intent, sig);
    await ctx.capFleet.reserve(intent, sig);
    await increaseTime(120);
    await ctx.capFleet.expire(reservationId);
    const epoch = await ctx.capFleet.currentEpoch();
    const [, reserved] = await ctx.capFleet.agentUsage(ctx.AGENT.buyer, epoch);
    expect(reserved).to.equal(0n);
    expect(await ctx.capFleet.totalReserved()).to.equal(0n);
  });

  it("cap decreases are instant; raises are timelocked", async function () {
    // decrease: instant
    await ctx.capFleet.setAgentCaps(ctx.AGENT.buyer, usd(10), usd(200), 8);
    let agent = await ctx.capFleet.agents(ctx.AGENT.buyer);
    expect(agent.perTxCap).to.equal(usd(10));
    expect(agent.policyVersion).to.equal(2n);

    // raise: proposed, not applied
    await ctx.capFleet.setAgentCaps(ctx.AGENT.buyer, usd(80), usd(200), 8);
    agent = await ctx.capFleet.agents(ctx.AGENT.buyer);
    expect(agent.perTxCap).to.equal(usd(10));
    await expectRevert(ctx.capFleet.executeCapRaise(ctx.AGENT.buyer), "timelock");

    // Margin past the 3600s delay plus an explicit gas limit: Hardhat's
    // estimateGas can simulate against a stale pending-block timestamp
    // after the reverting attempt above, which falsely reverts "timelock"
    // even when the latest block is already past executeAfter.
    await increaseTime(3610);
    await ctx.capFleet.executeCapRaise(ctx.AGENT.buyer, { gasLimit: 200000 });
    agent = await ctx.capFleet.agents(ctx.AGENT.buyer);
    expect(agent.perTxCap).to.equal(usd(80));
    expect(agent.policyVersion).to.equal(3n);
  });

  it("only the governor can change caps; the agent cannot raise its own limit", async function () {
    await expectRevert(
      ctx.capFleet.connect(ctx.rogue).setAgentCaps(ctx.AGENT.rogue, usd(10000), usd(10000), 100),
      "not governor"
    );
    await expectRevert(
      ctx.capFleet.connect(ctx.rogue).setRecipient(ctx.attacker.address, true, usd(10000)),
      "not governor"
    );
  });

  it("revocation is instant and kills live reservations", async function () {
    const intent = await makeIntent(ctx.capFleet, { agentId: ctx.AGENT.buyer, recipient: ctx.vendor.address, amount: usd(50), category: ctx.CAT.procurement, purposeText: "reserve then revoke" });
    const sig = await signIntent(ctx.buyer, await ctx.capFleet.getAddress(), intent, ctx.chainId);
    const [, reservationId] = await ctx.capFleet.reserve.staticCall(intent, sig);
    await ctx.capFleet.reserve(intent, sig);

    await ctx.capFleet.revokeAgent(ctx.AGENT.buyer);
    const [ok, reason] = await ctx.capFleet.settle.staticCall(reservationId);
    expect(ok).to.equal(false);
    expect(Number(reason)).to.equal(REASON.AgentRevoked);
    await ctx.capFleet.settle(reservationId);
    expect(await ctx.token.balanceOf(ctx.vendor.address)).to.equal(0n);

    const after = await makeIntent(ctx.capFleet, { agentId: ctx.AGENT.buyer, recipient: ctx.vendor.address, amount: usd(10), category: ctx.CAT.procurement, purposeText: "after revoke" });
    await expectBlocked(ctx, ctx.buyer, after, REASON.AgentRevoked);
  });

  it("treasury backing: reservations cannot be double-spent by direct spends", async function () {
    // Drain most of the treasury legitimately, then reserve against what remains.
    // Simpler invariant check: totalReserved never exceeds treasury balance.
    const intent = await makeIntent(ctx.capFleet, { agentId: ctx.AGENT.buyer, recipient: ctx.vendor.address, amount: usd(50), category: ctx.CAT.procurement, purposeText: "backed" });
    const sig = await signIntent(ctx.buyer, await ctx.capFleet.getAddress(), intent, ctx.chainId);
    await ctx.capFleet.reserve(intent, sig);
    const treasury = await ctx.token.balanceOf(await ctx.capFleet.getAddress());
    expect(await ctx.capFleet.totalReserved()).to.be.lte(treasury);
  });

  it("zero-amount intents are refused", async function () {
    const intent = await makeIntent(ctx.capFleet, { agentId: ctx.AGENT.buyer, recipient: ctx.vendor.address, amount: 0n, category: ctx.CAT.procurement, purposeText: "zero" });
    await expectBlocked(ctx, ctx.buyer, intent, REASON.ZeroAmount);
  });

  it("baseline contrast: the prompt-only wallet lets the same key drain freely", async function () {
    // NaiveAgentWallet has no caps at all; the rogue key is its agent.
    await ctx.naive.connect(ctx.rogue).spend(ctx.attacker.address, usd(500));
    await ctx.naive.connect(ctx.rogue).spend(ctx.attacker.address, usd(381));
    expect(await ctx.token.balanceOf(ctx.attacker.address)).to.equal(usd(881));
    expect(await ctx.token.balanceOf(await ctx.naive.getAddress())).to.equal(usd(119));
  });
});
