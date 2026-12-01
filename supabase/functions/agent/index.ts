// User-triggered agent actions. JWT-verified: the signed-in user can only act on their own data.
// Body: { action: "status" | "search" | "sync_inbox" | "send" | "followups" | "gmail_connect" | "gmail_disconnect", id?: string }
import { AgentError, gmailAccess, runFollowUps, runSearch, sendOutbox, syncInbox } from "../_shared/agent.ts";
import { adminClient, callerId, cors, env, gmailAuthUrl, HttpError, makeCtx, reply } from "../_shared/server.ts";

// Per-user cool-downs so a stuck button cannot burn API quota.
const COOLDOWN: Record<string, number> = { search: 5 * 60_000, sync_inbox: 60_000, followups: 60_000 };

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: cors });
  try {
    const uid = await callerId(req);
    if (!uid) return reply({ error: "Not signed in" }, 401);
    const { action, id } = await req.json().catch(() => ({}));
    const db = adminClient(), c = makeCtx(uid, db);

    if (COOLDOWN[action]) {
      const since = new Date(Date.now() - COOLDOWN[action]).toISOString();
      const step = action === "sync_inbox" ? "inbox" : action;
      const { count } = await db.from("agent_runs").select("id", { count: "exact", head: true }).eq("user_id", uid).eq("step", step).gte("created_at", since);
      if ((count ?? 0) > 0) return reply({ error: `Just ran. Try again in ${Math.round(COOLDOWN[action] / 60_000) || 1} minute(s).` }, 429);
    }

    switch (action) {
      case "status": {
        const { data: t } = await db.rpc("gmail_token_get", { p_user: uid });
        return reply({ gmail: t?.[0]?.email ?? null, gmail_ready: !!(env("GOOGLE_CLIENT_ID") && env("GOOGLE_CLIENT_SECRET")), jsearch: !!env("JSEARCH_API_KEY"), reliefweb_api: !!env("RELIEFWEB_APPNAME"), ai: !!env("OPENAI_API_KEY") });
      }
      case "search": return reply(await runSearch(c));
      case "sync_inbox": return reply(await syncInbox(c));
      case "followups": return reply(await runFollowUps(c));
      case "send": return reply(await sendOutbox(c, id));
      case "gmail_connect": return reply({ url: await gmailAuthUrl(uid) });
      case "gmail_disconnect": {
        const { data: t } = await db.rpc("gmail_token_get", { p_user: uid });
        if (t?.[0]?.refresh_token) await fetch(`https://oauth2.googleapis.com/revoke?token=${encodeURIComponent(t[0].refresh_token)}`, { method: "POST" }).catch(() => {});
        await db.rpc("gmail_token_delete", { p_user: uid });
        await db.from("profiles").update({ gmail_email: null }).eq("id", uid);
        return reply({ ok: true });
      }
      case "gmail_test": { const g = await gmailAccess(c); return reply({ ok: !!g, email: g?.email ?? null }); }
      default: return reply({ error: "Unknown action" }, 400);
    }
  } catch (e) {
    if (e instanceof AgentError || e instanceof HttpError) return reply({ error: e.message }, e.status);
    console.error(e);
    return reply({ error: (e as Error).message?.slice(0, 300) || "Unexpected error" }, 500);
  }
});
