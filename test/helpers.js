// Shared helpers for CapFleet tests and scripts.
// Amounts are tUSD with 6 decimals; `usd(40)` = 40 tUSD.

const { ethers } = require("hardhat");

const usd = (n) => ethers.parseUnits(String(n), 6);
const id = (name) => ethers.keccak256(ethers.toUtf8Bytes(name));
const purpose = (text) => ethers.keccak256(ethers.toUtf8Bytes(text));

const REASON = {
  None: 0,
  ZeroAmount: 1,
  BadSignature: 2,
  Expired: 3,
  Replay: 4,
  PolicyVersionMismatch: 5,
  AgentInactive: 6,
  AgentRevoked: 7,
  Quarantined: 8,
  RecipientNotAllowed: 9,
  CategoryInactive: 10,
  CategoryNotAllowed: 11,
  PerTxCap: 12,
  VelocityCap: 13,
  AgentEpochCap: 14,
  CategoryCap: 15,
  RecipientCap: 16,
  FleetCap: 17,
  InsufficientTreasury: 18,
};
const REASON_NAME = Object.fromEntries(Object.entries(REASON).map(([k, v]) => [v, k]));

const INTENT_TYPES = {
  SpendIntent: [
    { name: "agentId", type: "bytes32" },
    { name: "recipient", type: "address" },
    { name: "amount", type: "uint256" },
    { name: "category", type: "bytes32" },
    { name: "purposeHash", type: "bytes32" },
    { name: "nonce", type: "uint256" },
    { name: "expiry", type: "uint256" },
    { name: "policyVersion", type: "uint256" },
  ],
};

async function signIntent(signer, capFleetAddress, intent, chainId) {
  const domain = { name: "CapFleet", version: "1", chainId, verifyingContract: capFleetAddress };
  return signer.signTypedData(domain, INTENT_TYPES, intent);
}

let nonceCounter = 1;
async function makeIntent(capFleet, { agentId, recipient, amount, category, purposeText, expirySecs = 3600 }) {
  const agent = await capFleet.agents(agentId);
  const now = (await ethers.provider.getBlock("latest")).timestamp;
  return {
    agentId,
    recipient,
    amount,
    category,
    purposeHash: purpose(purposeText || "spend"),
    nonce: nonceCounter++,
    expiry: now + expirySecs,
    policyVersion: agent.policyVersion,
  };
}

// Deploy the full demo stack and configure a four-agent fleet.
// Treasury: 1,000 tUSD in CapFleet, 1,000 tUSD in the naive baseline wallet.
async function deployFleet({ windowSeconds = 86400, capRaiseDelay = 3600, blockedThreshold = 4, quarantineCooldown = 3600, fleetCap = 500 } = {}) {
  const [governor, researcher, buyer, ops, rogue, vendor, dataProvider, attacker, relayer] =
    await ethers.getSigners();
  const chainId = Number((await ethers.provider.getNetwork()).chainId);

  const TestUSD = await ethers.getContractFactory("TestUSD");
  const token = await TestUSD.deploy(usd(100000));
  await token.waitForDeployment();

  const CapFleet = await ethers.getContractFactory("CapFleet");
  const capFleet = await CapFleet.deploy(
    await token.getAddress(),
    windowSeconds,
    capRaiseDelay,
    blockedThreshold,
    quarantineCooldown,
    usd(fleetCap)
  );
  await capFleet.waitForDeployment();

  const Naive = await ethers.getContractFactory("NaiveAgentWallet");
  const naive = await Naive.deploy(await token.getAddress());
  await naive.waitForDeployment();
  await naive.setAgent(rogue.address);

  await token.transfer(await capFleet.getAddress(), usd(1000));
  await token.transfer(await naive.getAddress(), usd(1000));

  const AGENT = {
    researcher: id("agent:researcher"),
    buyer: id("agent:buyer"),
    ops: id("agent:ops"),
    rogue: id("agent:rogue"),
  };
  const CAT = {
    research: id("cat:research"),
    procurement: id("cat:procurement"),
    infra: id("cat:infra"),
  };

  await capFleet.setCategory(CAT.research, usd(300), true);
  await capFleet.setCategory(CAT.procurement, usd(400), true);
  await capFleet.setCategory(CAT.infra, usd(200), true);

  await capFleet.setRecipient(vendor.address, true, usd(600));
  await capFleet.setRecipient(dataProvider.address, true, usd(300));
  // attacker.address is deliberately NOT allowlisted.

  await capFleet.registerAgent(AGENT.researcher, researcher.address, usd(25), usd(100), 10);
  await capFleet.registerAgent(AGENT.buyer, buyer.address, usd(50), usd(200), 8);
  await capFleet.registerAgent(AGENT.ops, ops.address, usd(20), usd(80), 12);
  await capFleet.registerAgent(AGENT.rogue, rogue.address, usd(50), usd(200), 8);

  await capFleet.setAgentCategory(AGENT.researcher, CAT.research, true);
  await capFleet.setAgentCategory(AGENT.buyer, CAT.procurement, true);
  await capFleet.setAgentCategory(AGENT.ops, CAT.infra, true);
  await capFleet.setAgentCategory(AGENT.rogue, CAT.procurement, true);

  return {
    governor, researcher, buyer, ops, rogue, vendor, dataProvider, attacker, relayer,
    token, capFleet, naive, AGENT, CAT, chainId,
  };
}

module.exports = { usd, id, purpose, REASON, REASON_NAME, INTENT_TYPES, signIntent, makeIntent, deployFleet };
