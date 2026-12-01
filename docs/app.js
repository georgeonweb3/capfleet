// CapFleet demo: attack replay from proof.json + live Base Sepolia event panel.

const CAPTURE = location.search.includes("capture");
if (CAPTURE) document.body.classList.add("capture");
const $ = (id) => document.getElementById(id);
const money = (n) => `$${Number(n).toLocaleString("en-US")}`;
const EXPLORER = "https://sepolia.basescan.org";
const RPCS = ["https://sepolia.base.org", "https://base-sepolia-rpc.publicnode.com"];

let proof = null;
let deployment = null;

function badgeFor(step) {
  if (step.result === "Approved" || step.result === "Reserved") return ["ok", step.result];
  if (step.result === "Blocked") return ["block", `Blocked · ${step.reason}`];
  if (step.result === "Reverted") return ["block", "Reverted · not governor"];
  if (step.result === "Paid") return ["paid", "Paid to attacker"];
  return ["gov", step.result];
}

function stepEl(step) {
  const li = document.createElement("li");
  li.className = "step";
  const [cls, label] = badgeFor(step);
  const amt = step.amount ? `<span class="amt">${money(step.amount)}</span> ` : "";
  const tx = step.txHash
    ? `<div class="tx"><a href="${EXPLORER}/tx/${step.txHash}" target="_blank" rel="noopener">tx ${step.txHash.slice(0, 10)}…</a></div>`
    : "";
  li.innerHTML = `${amt}${step.label}<span class="badge ${cls}">${label}</span>${tx}`;
  return li;
}

async function runReplay() {
  if (!proof) return;
  const btn = $("runAttack");
  btn.disabled = true;
  btn.textContent = "Attack running…";
  $("capSteps").innerHTML = "";
  $("baseSteps").innerHTML = "";
  $("replayVerdict").hidden = true;

  const capSteps = proof.steps.filter((s) => s.target === "CapFleet");
  const baseSteps = proof.steps.filter((s) => s.target === "NaiveAgentWallet");
  const total = capSteps.length + baseSteps.length;
  let shown = 0;
  let blocked = 0;
  let approved = 0;
  let basePaid = 0;

  const update = () => {
    $("totBlocked").textContent = money(blocked);
    $("totApproved").textContent = money(approved);
    $("totAttackerBase").textContent = money(basePaid);
    $("totAttackerCap").textContent = "$0";
    $("progressBar").style.width = `${Math.round((shown / total) * 100)}%`;
  };

  // Interleave: CapFleet story first (it carries the narrative), baseline drains alongside.
  const queue = [];
  capSteps.forEach((s) => queue.push(["cap", s]));
  baseSteps.forEach((s, i) => queue.splice(Math.min(queue.length, 4 + i * 2), 0, ["base", s]));

  for (const [kind, step] of queue) {
    const el = stepEl(step);
    $(kind === "cap" ? "capSteps" : "baseSteps").appendChild(el);
    requestAnimationFrame(() => el.classList.add("show"));
    if (!CAPTURE) el.scrollIntoView({ block: "nearest", behavior: "smooth" });
    if (kind === "cap" && step.result === "Blocked") blocked += step.amount || 0;
    if (kind === "cap" && step.result === "Approved") approved += step.amount || 0;
    if (kind === "base" && step.result === "Paid") basePaid += step.amount || 0;
    shown++;
    update();
    await new Promise((r) => setTimeout(r, 520));
  }

  const verdict = $("replayVerdict");
  verdict.textContent = proof.summary.headline + ` CapFleet blocked ${money(blocked)} across ${proof.summary.capfleet.blockedAttempts} attempts and quarantined the rogue agent after 4 blocks.`;
  verdict.hidden = false;
  btn.disabled = false;
  btn.textContent = "Run the attack again";
}

function renderContracts() {
  const box = $("contracts");
  if (!deployment) {
    box.innerHTML = `<p class="muted">Deployment details load with the proof file.</p>`;
    return;
  }
  const rows = [
    ["CapFleet (policy engine)", deployment.capFleet],
    ["TestUSD (demo token)", deployment.token],
    ["NaiveAgentWallet (baseline)", deployment.naive],
  ];
  box.innerHTML = rows
    .map(([name, addr]) => `<div class="contract"><div class="name">${name}</div><div class="addr"><a href="${EXPLORER}/address/${addr}" target="_blank" rel="noopener">${addr}</a></div></div>`)
    .join("");
}

async function rpcCall(method, params) {
  for (const url of RPCS) {
    try {
      const res = await fetch(url, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }),
      });
      const json = await res.json();
      if (json.result !== undefined) return json.result;
    } catch (e) { /* try next RPC */ }
  }
  return null;
}

// keccak topics are computed server-side in the proof file when available;
// here we simply list the recorded transactions and enrich with live block data.
async function renderLiveEvents() {
  const box = $("liveEvents");
  if (!proof) { box.innerHTML = `<p class="muted">Proof file not loaded yet.</p>`; return; }
  const txs = proof.steps.filter((s) => s.txHash);
  const latest = await rpcCall("eth_blockNumber", []);
  const live = latest !== null;
  const header = live
    ? `<p class="muted">Connected to Base Sepolia (latest block ${parseInt(latest, 16).toLocaleString()}). Recorded attack-run transactions:</p>`
    : `<p class="muted">Live RPC unreachable from this browser; showing the recorded attack-run transactions (each link opens the real transaction):</p>`;
  const rows = txs
    .map((s) => {
      const [cls, label] = badgeFor(s);
      return `<div class="event-row"><span>${s.target} · ${s.label}</span><span><span class="badge ${cls}">${label}</span> <a href="${EXPLORER}/tx/${s.txHash}" target="_blank" rel="noopener">${s.txHash.slice(0, 10)}…</a></span></div>`;
    })
    .join("");
  box.innerHTML = header + rows;
}

async function init() {
  try {
    proof = await (await fetch("proof.json")).json();
  } catch (e) { proof = null; }
  try {
    deployment = await (await fetch("deployment.json")).json();
  } catch (e) { deployment = proof ? { capFleet: proof.contracts.capFleet, token: proof.contracts.token, naive: proof.contracts.naiveBaseline } : null; }

  if (proof) {
    $("baselineNum").textContent = money(proof.summary.baseline.attackerReceived);
    $("capfleetNum").textContent = money(proof.summary.capfleet.attackerReceived);
  }
  renderContracts();
  renderLiveEvents();
  $("runAttack").addEventListener("click", runReplay);
  // Auto-run once so a judge landing here sees the moment without hunting for the button.
  // Skipped with ?static (used for clean section captures).
  if (!location.search.includes("static")) setTimeout(runReplay, 900);
}

init();
