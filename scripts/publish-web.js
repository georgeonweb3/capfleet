// Copy the latest proof artifacts into docs/ for GitHub Pages.
const fs = require("fs");
const path = require("path");

const root = path.join(__dirname, "..");
const testnetProof = path.join(root, "proof", "attack-run-testnet.json");
const localProof = path.join(root, "proof", "attack-run.json");
const src = fs.existsSync(testnetProof) ? testnetProof : localProof;
fs.copyFileSync(src, path.join(root, "docs", "proof.json"));
console.log(`proof.json <- ${path.basename(src)}`);

const deployment = path.join(root, "proof", "deployment.json");
if (fs.existsSync(deployment)) {
  fs.copyFileSync(deployment, path.join(root, "docs", "deployment.json"));
  console.log("deployment.json copied");
} else {
  console.log("no deployment.json yet (local proof only)");
}
