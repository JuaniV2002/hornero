// A pack of recipes paid with Mercado Pago, Checkout Pro on its Orders API (migration 0014). Plain fetch.
// MP_ACCESS_TOKEN is the seller's and MP_USER_ID says which seller that is: without both nothing is sold or credited.
// No token, email or payment is ever logged.
export const PACK = { recipes: 50, price: 5000 }; // ARS, one payment, no expiry
const SITE = "https://mihornero.com"; // where Mercado Pago sends the buyer back, whatever address the app was opened at
const WAIT = 10_000; // Mercado Pago gives a notification 22 s to be answered
const DAY = 86_400_000;
const GIVEN_BACK = ["refunded", "charged_back"];

// { status, data }. Status 0: not set up, no answer in time, or one that can't be read.
async function ask(env, path, body) {
  if (!env.MP_ACCESS_TOKEN || !env.MP_USER_ID) return { status: 0 };
  try {
    const res = await fetch(`https://api.mercadopago.com${path}`, {
      method: body ? "POST" : "GET",
      headers: { Authorization: `Bearer ${env.MP_ACCESS_TOKEN}`, "Content-Type": "application/json", ...(body && { "X-Idempotency-Key": crypto.randomUUID() }) },
      body: body && JSON.stringify(body),
      signal: AbortSignal.timeout(WAIT),
    });
    if (res.ok) return { status: res.status, data: await res.json() };
    console.error("mercado pago error", res.status);
    return { status: res.status };
  } catch (err) {
    console.error("mercado pago error", err?.name);
    return { status: 0 };
  }
}

// Where to pay a pack for this house, or null. `email` is the account's: Mercado Pago uses it to judge the payment.
export async function buyPack(env, house, email) {
  const price = PACK.price.toFixed(2), back = `${SITE}/?pago=1`; // public/index.html tells the buyer how it went
  const { data } = await ask(env, "/v1/orders", {
    type: "online",
    processing_mode: "manual",
    capture_mode: "automatic_async",
    total_amount: price,
    external_reference: `house-${house}`,
    expiration_time: "P1D",
    payer: { email },
    items: [{ title: `${PACK.recipes} recetas de Hornero`, description: "Recetas con IA para tu cuenta, sin vencimiento", quantity: 1, unit_price: price, external_code: "pack-50" }],
    config: { statement_descriptor: "HORNERO", online: { success_url: back, failure_url: back, pending_url: back, auto_return: "approved" } },
  });
  return typeof data?.checkout_url === "string" && data.checkout_url.startsWith("https://") ? data.checkout_url : null;
}

// Acts on an order as Mercado Pago tells it, never as a caller does. Safe to repeat, at once and in any order.
// A partial refund leaves the order processed, with another status_detail, so it changes nothing.
async function settle(env, o) {
  const { id } = o;
  const ours = String(o.user_id) === String(env.MP_USER_ID);
  const house = Number(String(o.external_reference ?? "").match(/^house-(\d{1,15})$/)?.[1] ?? 0);
  const real = !id.startsWith("ORDTST") || env.MP_TEST === "1"; // MP_TEST only ever in .dev.vars
  const account = "id = ? AND id > 0 AND personal = 0";
  if (o.status === "processed") {
    const wrong = !ours ? "seller" : !real ? "test order" : o.status_detail !== "accredited" ? "status_detail" : o.currency !== "ARS" ? "currency"
      : !(Number(o.total_paid_amount) >= PACK.price) ? "amount" : !house ? "reference" : null;
    if (wrong) return console.error("order not credited:", wrong); // the name only, never what it said
    await env.DB.batch([
      env.DB.prepare(`UPDATE houses SET recipes_left = recipes_left + ?, packs = packs + 1 WHERE ${account} AND NOT EXISTS (SELECT 1 FROM payments WHERE id = ?)`).bind(PACK.recipes, house, id),
      env.DB.prepare(`INSERT OR IGNORE INTO payments (id, house_id, recipes) SELECT ?, id, ? FROM houses WHERE ${account}`).bind(id, PACK.recipes, house),
    ]);
  } else if (ours && GIVEN_BACK.includes(o.status)) {
    await env.DB.batch([
      env.DB.prepare(
        "UPDATE houses SET recipes_left = MAX(0, recipes_left - (SELECT recipes FROM payments WHERE id = ?1)), packs = packs - 1 WHERE id = (SELECT house_id FROM payments WHERE id = ?1 AND reversed_at IS NULL)"
      ).bind(id),
      env.DB.prepare("UPDATE payments SET reversed_at = CURRENT_TIMESTAMP WHERE id = ? AND reversed_at IS NULL").bind(id),
      // Never credited: kept all the same, so a request that read it while it was still paid can't credit it after this.
      env.DB.prepare(`INSERT OR IGNORE INTO payments (id, house_id, recipes, reversed_at) SELECT ?, id, 0, CURRENT_TIMESTAMP FROM houses WHERE ${account}`).bind(id, house),
    ]);
  }
}

// The order id a notification points to, ?data.id=&type=order or {type, data: {id}}, or null when it is about something else.
// A chargeback comes as an order too. Nothing else it says is read.
export function paidId(url, body) {
  const q = new URL(url).searchParams;
  if (q.get("type") !== "order" && body?.type !== "order") return null;
  const id = q.get("data.id") ?? body?.data?.id;
  return typeof id === "string" && /^[A-Za-z0-9]{1,64}$/.test(id) ? id : null;
}

// False when Mercado Pago could not tell, an order it doesn't know included: whoever notified has to try again.
// Not for a test order where they don't count: the real seller's key can never read one, and Mercado Pago grades the answer.
export async function settlePayment(env, id) {
  const { data } = await ask(env, `/v1/orders/${id}`);
  if (data?.id !== id) return id.startsWith("ORDTST") && env.MP_TEST !== "1";
  await settle(env, data);
  return true;
}

// The orders of this house paid or given back in the last 29 days (it searches 30 at most), for when a notification was lost. False
// when Mercado Pago could not tell. One search per status, the only way it filters them: each tap on "buy" leaves an unpaid order,
// and those would push a paid one off the page. Its docs say page_size, and it ignores `limit`.
// 15: each one is up to 3 queries, and an invocation has 50 on the free plan. The newest go first.
export async function settleHouse(env, house, now = Date.now()) {
  const day = (ms) => new Date(ms).toISOString();
  const path = `/v1/orders?external_reference=house-${house}&begin_date=${day(now - 29 * DAY)}&end_date=${day(now)}&page_size=50&status=`;
  const statuses = ["processed", ...GIVEN_BACK];
  const found = await Promise.all(statuses.map((status) => ask(env, path + status)));
  if (!found.every(({ data }) => Array.isArray(data?.data))) return false;
  const asked = found.flatMap(({ data }, i) => data.data.filter((o) => typeof o?.id === "string" && o.status === statuses[i]));
  const orders = [...new Map(asked.map((o) => [o.id, o])).values()]; // each once; the last wins, so one refunded between two searches is not credited
  orders.sort((a, b) => Date.parse(b.created_date) - Date.parse(a.created_date));
  for (const o of orders.slice(0, 15)) await settle(env, o);
  return true;
}
