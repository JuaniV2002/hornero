import test from "node:test";
import assert from "node:assert/strict";
import mail from "../mail/index.js";

const run = async (TO, bad = []) => {
  const got = [];
  await mail.email({ forward: async (a) => { if (bad.includes(a)) throw new Error("no"); got.push(a); } }, { TO });
  return got;
};

test("mail: every destination gets it, and one failing does not stop the other", async (t) => {
  t.mock.method(console, "error", () => {});
  assert.deepEqual(await run("a@x.test, b@x.test"), ["a@x.test", "b@x.test"]);
  assert.deepEqual(await run("a@x.test,b@x.test", ["a@x.test"]), ["b@x.test"]);
  await assert.rejects(run("a@x.test", ["a@x.test"]));
  await assert.rejects(run(undefined));
});
