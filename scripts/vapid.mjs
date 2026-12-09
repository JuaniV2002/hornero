#!/usr/bin/env node
// Makes the Web Push key pair (src/push.js) and stores it as the Worker secret VAPID_PRIVATE_KEY.
// The private key goes straight from memory into `wrangler secret put` through a pipe: it is never printed or written to disk.
// Prints only the public key (the Worker also derives it from the secret, so nothing else needs it).
// Run from the project folder: node scripts/vapid.mjs
// Running it again replaces the pair: every phone then has to turn its avisos on again.
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";

const { privateKey } = await crypto.subtle.generateKey({ name: "ECDSA", namedCurve: "P-256" }, true, ["sign"]);
const { kty, crv, x, y, d } = await crypto.subtle.exportKey("jwk", privateKey);
const b64u = (bytes) => Buffer.from(bytes).toString("base64url");
const pub = b64u(Buffer.concat([Buffer.from([4]), Buffer.from(x, "base64url"), Buffer.from(y, "base64url")]));

// The wrangler pinned in package.json (npm install first), never whatever npx would fetch: it is handed the private key.
const bin = fileURLToPath(new URL("../node_modules/.bin/wrangler", import.meta.url));
const fail = (why) => {
  console.error(`${why}; nothing was stored. Run \`npm install\` and \`${bin} login\`, then run this again.`);
  process.exit(1);
};
const child = spawn(bin, ["secret", "put", "VAPID_PRIVATE_KEY"], { stdio: ["pipe", "inherit", "inherit"] });
// Only the error's code: its message could carry what was being written.
child.on("error", (e) => fail(`could not run wrangler (${e.code ?? "error"})`));
child.stdin.on("error", (e) => fail(`wrangler stopped reading the key (${e.code ?? "error"})`));
child.stdin.end(JSON.stringify({ kty, crv, x, y, d }));
child.on("close", (code) => {
  if (code !== 0) {
    console.error(`wrangler secret put failed (exit ${code}); nothing was stored. Run it again after \`${bin} login\`.`);
    process.exit(code ?? 1);
  }
  console.log(`\nVAPID public key: ${pub}`);
});
