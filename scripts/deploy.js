// Deploy CapFleet + TestUSD + baseline to Base Sepolia and configure the fleet.
// Agent wallets are generated fresh; private keys go to proof/.agent-keys.json
// (gitignored, local only) so the attack run can sign intents later.
// The deployer key comes from DEPLOYER_PRIVATE_KEY env and is never written to disk.

const fs = require("fs");
const path = require("path");
const { ethers } = require("hardhat");
const { usd, id } = require("../test/helpers");

async function main() {
  const [governor] = await ethers.getSigners();
  const net = await ethers.provider.getNetwork();
  console.log(`Network: ${net.name} (chainId ${net.chainId})`);
  console.log(`Governor/deployer: ${governor.address}`);
  console.log(`Deployer balance: ${ethers.formatEther(await ethers.provider.getBalance(governor.address))} ETH`);

  const names = ["researcher", "buyer", "ops", "rogue", "vendor", "dataProvider", "attacker"];
  const wallets = {};
  const keys = {};
  for (const name of names) {
    const w = ethers.Wallet.createRandom();
    wallets[name] = w;
    keys[name] = w.privateKey;
  }

  const TestUSD = await ethers.getContractFactory("TestUSD");
  const token = await TestUSD.deploy(usd(100000));
  await token.waitForDeployment();
  console.log(`TestUSD: ${await token.getAddress()}`);

  const CapFleet = await ethers.getContractFactory("CapFleet");
  const capFleet = await CapFleet.deploy(
    await token.getAddress(),
    86400, // 1-day epochs
    3600, // 1-hour cap-raise timelock
    4, // quarantine after 4 consecutive blocks
    3600, // 1-hour quarantine
    usd(500) // fleet epoch cap
  );
  await capFleet.waitForDeployment();
  console.log(`CapFleet: ${await capFleet.getAddress()}`);

  const Naive = await ethers.getContractFactory("NaiveAgentWallet");
  const naive = await Naive.deploy(await token.getAddress());
  await naive.waitForDeployment();
  await naive.setAgent(wallets.rogue.address);
  console.log(`NaiveAgentWallet: ${await naive.getAddress()}`);

  await (await token.transfer(await capFleet.getAddress(), usd(1000))).wait();
  await (await token.transfer(await naive.getAddress(), usd(1000))).wait();

  const AGENT = { researcher: id("agent:researcher"), buyer: id("agent:buyer"), ops: id("agent:ops"), rogue: id("agent:rogue") };
  const CAT = { research: id("cat:research"), procurement: id("cat:procurement"), infra: id("cat:infra") };

  await (await capFleet.setCategory(CAT.research, usd(300), true)).wait();
  await (await capFleet.setCategory(CAT.procurement, usd(400), true)).wait();
  await (await capFleet.setCategory(CAT.infra, usd(200), true)).wait();
  await (await capFleet.setRecipient(wallets.vendor.address, true, usd(600))).wait();
  await (await capFleet.setRecipient(wallets.dataProvider.address, true, usd(300))).wait();

  await (await capFleet.registerAgent(AGENT.researcher, wallets.researcher.address, usd(25), usd(100), 10)).wait();
  await (await capFleet.registerAgent(AGENT.buyer, wallets.buyer.address, usd(50), usd(200), 8)).wait();
  await (await capFleet.registerAgent(AGENT.ops, wallets.ops.address, usd(20), usd(80), 12)).wait();
  await (await capFleet.registerAgent(AGENT.rogue, wallets.rogue.address, usd(50), usd(200), 8)).wait();

  await (await capFleet.setAgentCategory(AGENT.researcher, CAT.research, true)).wait();
  await (await capFleet.setAgentCategory(AGENT.buyer, CAT.procurement, true)).wait();
  await (await capFleet.setAgentCategory(AGENT.ops, CAT.infra, true)).wait();
  await (await capFleet.setAgentCategory(AGENT.rogue, CAT.procurement, true)).wait();

  // The rogue key needs a little testnet ETH for its baseline spends and
  // cap-change attempts. Other agents only sign intents (relayed by governor).
  const fundTx = await governor.sendTransaction({ to: wallets.rogue.address, value: ethers.parseEther("0.005") });
  await fundTx.wait();
  console.log(`Funded rogue key with 0.005 ETH for baseline spends`);

  const deployment = {
    network: "base-sepolia",
    chainId: Number(net.chainId),
    deployedAt: new Date().toISOString(),
    governor: governor.address,
    token: await token.getAddress(),
    capFleet: await capFleet.getAddress(),
    naive: await naive.getAddress(),
    agents: Object.fromEntries(names.map((n) => [n, wallets[n].address])),
    config: { windowSeconds: 86400, capRaiseDelay: 3600, blockedThreshold: 4, quarantineCooldown: 3600, fleetEpochCap: 500 },
  };
  fs.writeFileSync(path.join(__dirname, "..", "proof", "deployment.json"), JSON.stringify(deployment, null, 2));
  fs.writeFileSync(path.join(__dirname, "..", "proof", ".agent-keys.json"), JSON.stringify(keys, null, 2), { mode: 0o600 });
  console.log("Wrote proof/deployment.json and proof/.agent-keys.json (keys local only, gitignored)");
}

main().catch((e) => { console.error(e); process.exit(1); });
