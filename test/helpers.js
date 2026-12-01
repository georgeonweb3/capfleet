// Shared helpers for CapFleet tests and scripts (plain ethers v6 over Hardhat's provider).
// Amounts are tUSD with 6 decimals; `usd(40)` = 40 tUSD.

const hre = require("hardhat");
const { ethers } = require("ethers");

// On testnet runs (CAPFLEET_RPC set), talk to the RPC through Node's global
// fetch so the VM egress proxy env is honored; ethers' own fetch path and a
// stale content-length header both hang in this environment.
function makeRpcProvider(url) {
  const req = new ethers.FetchRequest(url);
  req.timeout = 60000;
  req.getUrlFunc = async (request, signal) => {
    const headers = { ...request.headers };
    delete headers["content-length"];
    const resp = await fetch(request.url, {
      method: request.method || "POST",
      headers,
      body: request.body ? Buffer.from(request.body) : undefined,
    });
    const body = new Uint8Array(await resp.arrayBuffer());
    const respHeaders = {};
    resp.headers.forEach((v, k) => { respHeaders[k] = v; });
    return new ethers.FetchResponse(resp.status, resp.statusText, respHeaders, body, request);
  };
  return new ethers.JsonRpcProvider(req);
}

const provider = process.env.CAPFLEET_RPC
  ? makeRpcProvider(process.env.CAPFLEET_RPC)
  : new ethers.BrowserProvider(hre.network.provider);

async function getSigners() {
  if (process.env.CAPFLEET_RPC) {
    return [new ethers.Wallet(process.env.DEPLOYER_PRIVATE_KEY, provider)];
  }
  const accounts = await provider.send("eth_accounts", []);
  const signers = [];
  for (const account of accounts) signers.push(await provider.getSigner(account));
  return signers;
}

async function getFactory(name, signer) {
  const artifact = await hre.artifacts.readArtifact(name);
  return new ethers.ContractFactory(artifact.abi, artifact.bytecode, signer);
}

async function getContractAt(name, address, signerOrProvider) {
  const artifact = await hre.artifacts.readArtifact(name);
  return new ethers.Contract(address, artifact.abi, signerOrProvider || provider);
}

async function deploy(name, signer, ...args) {
  const factory = await getFactory(name, signer);
  const contract = await factory.deploy(...args);
  await contract.waitForDeployment();
  return contract;
}

function parseEvents(contract, receipt, eventName) {
  const out = [];
  for (const log of receipt.logs) {
    try {
      const parsed = contract.interface.parseLog(log);
      if (parsed && (!eventName || parsed.name === eventName)) out.push(parsed);
    } catch (e) { /* log from another contract */ }
  }
  return out;
}

async function increaseTime(seconds) {
  await hre.network.provider.request({ method: "evm_increaseTime", params: [seconds] });
  await hre.network.provider.request({ method: "evm_mine", params: [] });
}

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
  const now = (await provider.getBlock("latest")).timestamp;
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
    await getSigners();
  const chainId = Number((await provider.getNetwork()).chainId);

  const token = await deploy("TestUSD", governor, usd(100000));
  const capFleet = await deploy(
    "CapFleet", governor,
    await token.getAddress(), windowSeconds, capRaiseDelay, blockedThreshold, quarantineCooldown, usd(fleetCap)
  );
  const naive = await deploy("NaiveAgentWallet", governor, await token.getAddress());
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

module.exports = {
  ethers, provider, getSigners, getFactory, getContractAt, deploy, parseEvents, increaseTime,
  usd, id, purpose, REASON, REASON_NAME, INTENT_TYPES, signIntent, makeIntent, deployFleet,
};
