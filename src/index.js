import Anthropic from "@anthropic-ai/sdk";
import { SYSTEM_PROMPT, RESPONSE_SCHEMA, validatePlan } from "./oven.js";

const json = (data, status = 200) => Response.json(data, { status });
const fail = (status, error) => json({ error }, status);

// Constant-time compare via SHA-256 digests: equal length, no early exit. Portable to Node for tests.
async function sameSecret(given, expected) {
  if (!given || !expected) return false;
  const enc = new TextEncoder();
  const [a, b] = await Promise.all(
    [given, expected].map((s) => crypto.subtle.digest("SHA-256", enc.encode(s)).then((d) => new Uint8Array(d)))
  );
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a[i] ^ b[i];
  return diff === 0;
}

async function readBody(request) {
  try {
    const body = await request.json();
    return body && typeof body === "object" && !Array.isArray(body) ? body : null;
  } catch {
    return null;
  }
}

const toRow = (r) => ({ ...r, plan: JSON.parse(r.plan), favorite: r.favorite === 1 });

async function suggest(request, env, makeClient) {
  const body = await readBody(request);
  if (!body) return fail(400, "Pedido inválido.");
  const clean = (v) => (typeof v === "string" ? v.trim().replace(/\s+/g, " ") : "");
  const dish = clean(body.dish);
  const quantity = clean(body.quantity);
  if (!dish) return fail(400, "Decime qué vas a cocinar.");
  if (dish.length > 120) return fail(400, "El nombre de la comida es muy largo (máximo 120 caracteres).");
  if (body.quantity != null && typeof body.quantity !== "string") return fail(400, "Cantidad inválida.");
  if (quantity.length > 60) return fail(400, "La cantidad es muy larga (máximo 60 caracteres).");

  // Same dish + quantity asked before: answer from history, instant and free. `fresh: true` skips it.
  if (body.fresh !== true) {
    const prev = await env.DB.prepare(
      "SELECT * FROM history WHERE lower(dish) = lower(?) AND lower(quantity) = lower(?) ORDER BY favorite DESC, id DESC LIMIT 1"
    )
      .bind(dish, quantity)
      .first();
    if (prev) {
      const row = toRow(prev);
      return json({ id: row.id, ...row.plan, cached: true, favorite: row.favorite, note: row.note });
    }
  }

  let response;
  try {
    response = await makeClient(env).beta.messages.create({
      model: "claude-sonnet-5-5",
      max_tokens: 4000, // cap only; thinking (always on) shares it
      betas: ["server-side-fallback-2026-07-01"],
      fallbacks: "default",
      system: [{ type: "text", text: SYSTEM_PROMPT, cache_control: { type: "ephemeral" } }],
      messages: [{ role: "user", content: `Comida: ${dish}\nCantidad: ${quantity || "no especificada"}` }],
      output_config: { effort: "low", format: { type: "json_schema", schema: RESPONSE_SCHEMA } },
    });
  } catch (err) {
    console.error("anthropic error", err?.status ?? err?.name);
    return fail(502, "No pude consultar al asistente. Probá de nuevo en un rato.");
  }

  if (response.stop_reason === "refusal") return fail(502, "El asistente no quiso responder a ese pedido. Probá con otra comida.");
  if (response.stop_reason === "max_tokens") return fail(502, "La respuesta quedó cortada. Probá de nuevo.");

  // Content can start with thinking or fallback blocks; the plan is in the text block.
  const text = response.content.find((b) => b.type === "text")?.text;
  let plan;
  try {
    plan = JSON.parse(text);
  } catch {
    return fail(502, "El asistente devolvió una respuesta ilegible. Probá de nuevo.");
  }
  if (!validatePlan(plan)) return fail(502, "El asistente sugirió algo que este horno no puede hacer. Probá de nuevo.");

  const { id } = await env.DB.prepare("INSERT INTO history (dish, quantity, plan) VALUES (?, ?, ?) RETURNING id")
    .bind(dish, quantity, JSON.stringify(plan))
    .first();
  return json({ id, ...plan });
}

async function listHistory(env) {
  const { results } = await env.DB.prepare("SELECT * FROM history ORDER BY id DESC LIMIT 100").all();
  return json(results.map(toRow));
}

async function updateHistory(request, env, id) {
  const body = await readBody(request);
  if (!body) return fail(400, "Pedido inválido.");
  const { favorite, note } = body;
  if (favorite !== undefined && typeof favorite !== "boolean") return fail(400, "favorite tiene que ser true o false.");
  if (note !== undefined && (typeof note !== "string" || note.length > 500)) return fail(400, "La nota tiene que ser texto de hasta 500 caracteres.");

  // NULL keeps the current value, so only the fields sent change.
  const row = await env.DB.prepare(
    "UPDATE history SET favorite = COALESCE(?, favorite), note = COALESCE(?, note) WHERE id = ? RETURNING *"
  )
    .bind(favorite === undefined ? null : Number(favorite), note ?? null, id)
    .first();
  return row ? json(toRow(row)) : fail(404, "No existe esa entrada.");
}

async function deleteHistory(env, id) {
  const row = await env.DB.prepare("DELETE FROM history WHERE id = ? RETURNING id").bind(id).first();
  return row ? json({ id: row.id }) : fail(404, "No existe esa entrada.");
}

export async function handle(request, env, makeClient = (e) => new Anthropic({ apiKey: e.ANTHROPIC_API_KEY })) {
  const { pathname } = new URL(request.url);
  if (!pathname.startsWith("/api/")) return fail(404, "No encontrado.");
  if (!(await sameSecret(request.headers.get("X-Hornero-Code"), env.HORNERO_CODE))) return fail(401, "Código incorrecto.");

  const { method } = request;
  if (pathname === "/api/suggest" && method === "POST") return suggest(request, env, makeClient);
  if (pathname === "/api/history" && method === "GET") return listHistory(env);
  const match = pathname.match(/^\/api\/history\/(\d+)$/);
  if (match && method === "POST") return updateHistory(request, env, Number(match[1]));
  if (match && method === "DELETE") return deleteHistory(env, Number(match[1]));
  return fail(404, "No encontrado.");
}

export default { fetch: (request, env) => handle(request, env) };
