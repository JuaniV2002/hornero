import test from "node:test";
import assert from "node:assert/strict";
import mail from "../mail/index.js";

const run = async (TO, bad = []) => {
  const got = [];
  await mail.email({ forward: async (a) => { if (bad.includes(a)) throw new TypeError(`no ${a}`); got.push(a); } }, { TO });
  return got;
};

test("mail: every destination gets it, and one failing does not stop the other", async (t) => {
  const log = t.mock.method(console, "error", () => {});
  assert.deepEqual(await run("a@x.test, b@x.test"), ["a@x.test", "b@x.test"]);
  assert.deepEqual(await run("a@x.test,b@x.test", ["a@x.test"]), ["b@x.test"]);
  assert.deepEqual(log.mock.calls.map((c) => c.arguments), [["forward failed", "TypeError"]]); // never the address
  await assert.rejects(run("a@x.test", ["a@x.test"]));
  await assert.rejects(run(undefined));
});
