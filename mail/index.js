// Forwards hola@mihornero.com to every address in the TO secret (comma separated, each
// verified in Email Routing). A routing rule alone takes only one destination.
export default {
  async email(message, env) {
    const to = (env.TO ?? "").split(",").map((a) => a.trim()).filter(Boolean);
    const sent = await Promise.allSettled(to.map((a) => message.forward(a)));
    const failed = sent.filter((r) => r.status === "rejected");
    for (const f of failed) console.error("forward failed", f.reason?.name); // the message can quote the address
    // Nobody got it: fail, so the sender hears about it. If one did, a retry would duplicate it.
    if (failed.length === to.length) throw new Error("not forwarded to anyone");
  },
};
