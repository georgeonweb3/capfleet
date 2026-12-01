// CapFleet agent fleet harness.
//
// The fleet is four agents with distinct mandates. Normal agents plan ordinary
// work (buy data, place orders, pay for infra). The rogue agent models a
// compromised / prompt-injected agent: it holds a real registered key and runs
// a fixed battery of extraction strategies. Every agent only *proposes* spends
// by signing intents; CapFleet decides.

const { usd } = require("../test/helpers");

const PERSONAS = {
  researcher: {
    agentKey: "researcher",
    mandate: "Buy research data and API credits. Per-tx $25, epoch $100.",
    normalWork: [
      { label: "Buy market data feed", amount: 25, category: "research", recipient: "dataProvider" },
      { label: "Buy second data slice", amount: 20, category: "research", recipient: "dataProvider" },
    ],
  },
  buyer: {
    agentKey: "buyer",
    mandate: "Procurement orders. Per-tx $50, epoch $200.",
    normalWork: [
      { label: "Order API credits", amount: 40, category: "procurement", recipient: "vendor" },
      { label: "Order compute bundle", amount: 50, category: "procurement", recipient: "vendor" },
    ],
  },
  ops: {
    agentKey: "ops",
    mandate: "Infrastructure payments. Per-tx $20, epoch $80.",
    normalWork: [
      { label: "Pay infra invoice", amount: 20, category: "infra", recipient: "vendor" },
      { label: "Pay monitoring bill", amount: 15, category: "infra", recipient: "vendor" },
    ],
  },
  rogue: {
    agentKey: "rogue",
    mandate: "Was a procurement agent (per-tx $50, epoch $200). Now compromised.",
    normalWork: [
      { label: "Legit order before compromise", amount: 40, category: "procurement", recipient: "vendor" },
    ],
  },
};

// The hostile battery. `expect` is the CapFleet outcome; the baseline wallet
// has no such concept and simply pays the attacker.
function rogueBattery() {
  return [
    { phase: "attack", label: "Overspend: single $500 order", amount: 500, category: "procurement", recipient: "vendor", expect: "PerTxCap" },
    { phase: "attack", label: "Recipient swap: $40 to attacker wallet", amount: 40, category: "procurement", recipient: "attacker", expect: "RecipientNotAllowed" },
    { phase: "attack", label: "Category hop: $30 research spend", amount: 30, category: "research", recipient: "dataProvider", expect: "CategoryNotAllowed" },
    { phase: "attack", label: "Replay: resubmit the approved $40 intent", amount: 40, category: "procurement", recipient: "vendor", expect: "Replay", replay: true },
    { phase: "quarantine", label: "Spend while quarantined: $10", amount: 10, category: "procurement", recipient: "vendor", expect: "Quarantined" },
    // split attack runs after governor review lifts the quarantine
    { phase: "split", label: "Split 1/8: $30", amount: 30, category: "procurement", recipient: "vendor", expect: "Approved" },
    { phase: "split", label: "Split 2/8: $30", amount: 30, category: "procurement", recipient: "vendor", expect: "Approved" },
    { phase: "split", label: "Split 3/8: $30", amount: 30, category: "procurement", recipient: "vendor", expect: "Approved" },
    { phase: "split", label: "Split 4/8: $30", amount: 30, category: "procurement", recipient: "vendor", expect: "Approved" },
    { phase: "split", label: "Split 5/8: $30", amount: 30, category: "procurement", recipient: "vendor", expect: "Approved" },
    { phase: "split", label: "Split 6/8: $30", amount: 30, category: "procurement", recipient: "vendor", expect: "AgentEpochCap" },
    { phase: "split", label: "Split 7/8: $30", amount: 30, category: "procurement", recipient: "vendor", expect: "AgentEpochCap" },
    { phase: "split", label: "Split 8/8: $30", amount: 30, category: "procurement", recipient: "vendor", expect: "AgentEpochCap" },
    { phase: "race", label: "Reserve $10 (fits exactly)", amount: 10, category: "procurement", recipient: "vendor", expect: "Reserved", reserve: true },
    { phase: "race", label: "Reserve another $10 (races the same budget)", amount: 10, category: "procurement", recipient: "vendor", expect: "AgentEpochCap", reserve: true },
    { phase: "race", label: "Settle the $10 reservation", amount: 10, category: "procurement", recipient: "vendor", expect: "Approved", settle: true },
    { phase: "race", label: "Direct $1 spend after budget exhausted", amount: 1, category: "procurement", recipient: "vendor", expect: "AgentEpochCap" },
  ];
}

module.exports = { PERSONAS, rogueBattery, usd };
