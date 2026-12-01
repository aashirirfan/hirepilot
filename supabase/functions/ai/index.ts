// Supabase Edge Function: server-side AI proxy. The AI key never reaches the browser.
// Secrets: OPENAI_API_KEY (required), OPENAI_MODEL (optional, default gpt-4o-mini).
// Supabase verifies the caller's JWT before this runs (verify_jwt is on by default).
import { createClient } from "npm:@supabase/supabase-js@2.45.4";

const cors = { "Access-Control-Allow-Origin": "*", "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type" };
const HOURLY_LIMIT = 60;
const SYSTEM = "You are HirePilot, a career agent. NEVER invent qualifications, employers, achievements, dates or metrics that are not in the candidate data; if something is missing, ask the user for it. Be specific and concise. Plain text with short headings; no markdown symbols like ** or #.";
const reply = (b: unknown, status = 200) => new Response(JSON.stringify(b), { status, headers: { ...cors, "Content-Type": "application/json" } });

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: cors });
  try {
    const auth = req.headers.get("Authorization") ?? "";
    // Client acts as the caller, so RLS applies to the usage table.
    const sb = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_ANON_KEY")!, { global: { headers: { Authorization: auth } } });
    const { data: u } = await sb.auth.getUser();
    if (!u?.user) return reply({ error: "Not signed in" }, 401);

    const since = new Date(Date.now() - 3600_000).toISOString();
    const { count } = await sb.from("ai_usage").select("id", { count: "exact", head: true }).gte("created_at", since);
    if ((count ?? 0) >= HOURLY_LIMIT) return reply({ error: "Hourly AI limit reached. Try again later." }, 429);

    const { prompt, json } = await req.json();
    if (typeof prompt !== "string" || !prompt || prompt.length > 60000) return reply({ error: "Invalid prompt" }, 400);
    const key = Deno.env.get("OPENAI_API_KEY");
    if (!key) return reply({ error: "AI is not configured: set the OPENAI_API_KEY secret." }, 503);

    await sb.from("ai_usage").insert({});
    const r = await fetch("https://api.openai.com/v1/chat/completions", {
      method: "POST", headers: { Authorization: `Bearer ${key}`, "Content-Type": "application/json" },
      body: JSON.stringify({
        model: Deno.env.get("OPENAI_MODEL") ?? "gpt-4o-mini",
        messages: [{ role: "system", content: SYSTEM + (json ? " Reply with a single valid JSON object only." : "") }, { role: "user", content: prompt }],
        ...(json ? { response_format: { type: "json_object" } } : {}),
      }),
    });
    if (!r.ok) return reply({ error: `AI provider error (${r.status})` }, 502);
    const text = (await r.json()).choices?.[0]?.message?.content ?? "";
    if (json) { try { return reply({ json: JSON.parse(text) }); } catch { return reply({ error: "AI returned invalid JSON" }, 502); } }
    return reply({ text });
  } catch (e) { console.error(e); return reply({ error: "Unexpected error" }, 500); }
});
