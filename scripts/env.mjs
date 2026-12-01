// Reads and validates .env and web/config.js. Never prints a secret: values are shown masked.
// Usage: npm run env:check            (format checks only, nothing leaves your computer)
//        npm run env:check -- --live  (also asks OpenAI / RapidAPI whether each key works)
import { existsSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("..", import.meta.url));
export const paths = { env: root + ".env", config: root + "web/config.js", gitignore: root + ".gitignore" };

export function parseEnv(text) {
  const out = {}, problems = [];
  text.split(/\r?\n/).forEach((line, i) => {
    if (!line.trim() || line.trim().startsWith("#")) return;
    const m = line.match(/^([A-Z0-9_]+)=(.*)$/);
    if (!m) { problems.push(`line ${i + 1}: expected NAME=value with no spaces around "="`); return; }
    const v = m[2];
    if (/^\s|\s$/.test(v)) problems.push(`${m[1]}: remove spaces at the start/end of the value`);
    if (/^["'].*["']$/.test(v)) problems.push(`${m[1]}: remove the quotes around the value`);
    out[m[1]] = v.trim().replace(/^["'](.*)["']$/, "$1");
  });
  return { values: out, problems };
}
export const mask = (v) => (!v ? "(empty)" : v.length <= 8 ? "••••" : `${v.slice(0, 4)}…${v.slice(-2)} (${v.length} chars)`);

const RULES = [
  ["OPENAI_API_KEY", true, (v) => /^sk-[A-Za-z0-9_-]{20,}$/.test(v), "should start with sk- (platform.openai.com/api-keys)"],
  ["OPENAI_MODEL", true, (v) => /^[a-z0-9.:_-]+$/i.test(v), "e.g. gpt-4o-mini"],
  ["APP_URL", true, (v) => { try { const u = new URL(v); return (u.protocol === "https:" || u.hostname === "localhost") && !v.endsWith("/"); } catch { return false; } }, "a full address like http://localhost:3000 or https://your-site, no / at the end (https unless localhost)"],
  ["GOOGLE_CLIENT_ID", true, (v) => /\.apps\.googleusercontent\.com$/.test(v), "ends with .apps.googleusercontent.com"],
  ["GOOGLE_CLIENT_SECRET", true, (v) => v.length >= 20, "the client secret from Google (usually starts with GOCSPX-)"],
  ["CRON_SECRET", true, (v) => v.length >= 32 && !/^(.)\1+$/.test(v), "at least 32 random characters (see README)"],
  ["JSEARCH_API_KEY", false, (v) => /^[A-Za-z0-9]{30,}$/.test(v), "the X-RapidAPI-Key value"],
  ["RELIEFWEB_APPNAME", false, (v) => /^[A-Za-z0-9._-]{3,80}$/.test(v), "the appname ReliefWeb approved"],
];

function jwtRole(key) {
  try { return JSON.parse(Buffer.from(key.split(".")[1], "base64url").toString()).role ?? null; } catch { return null; }
}
export function readConfigJs(p = paths) {
  if (!existsSync(p.config)) return null;
  const t = readFileSync(p.config, "utf8");
  return { url: t.match(/SUPABASE_URL:\s*"([^"]*)"/)?.[1] ?? "", key: t.match(/SUPABASE_ANON_KEY:\s*"([^"]*)"/)?.[1] ?? "" };
}

/** Returns { errors, warnings, lines, values } without printing secrets. */
export function check(p = paths) {
  const errors = [], warnings = [], lines = [];
  if (!existsSync(p.env)) return { errors: [".env is missing: copy .env.example to .env and fill it in"], warnings, lines, values: {} };
  const { values, problems } = parseEnv(readFileSync(p.env, "utf8"));
  errors.push(...problems);
  for (const [k, required, ok, hint] of RULES) {
    const v = values[k] ?? "";
    if (!v) { (required ? errors : warnings).push(`${k} is empty${required ? "" : " (optional)"}: ${hint}`); lines.push(`  ${required ? "✗" : "-"} ${k} ${mask(v)}`); continue; }
    if (v.includes("...") || /YOUR|PASTE/i.test(v)) { errors.push(`${k} still holds the example placeholder`); lines.push(`  ✗ ${k} placeholder`); continue; }
    if (!ok(v)) { errors.push(`${k} looks wrong: ${hint}`); lines.push(`  ✗ ${k} ${mask(v)}`); continue; }
    lines.push(`  ✓ ${k} ${mask(v)}`);
  }
  for (const k of Object.keys(values)) {
    if (k.startsWith("SUPABASE_")) errors.push(`${k}: remove it from .env (Supabase provides SUPABASE_* to functions itself, and the CLI rejects them)`);
    else if (!RULES.some((r) => r[0] === k) && k !== "OAUTH_STATE_SECRET") warnings.push(`${k} is not used by HirePilot`);
  }
  const gi = existsSync(p.gitignore) ? readFileSync(p.gitignore, "utf8") : "";
  if (!/^\.env$/m.test(gi)) errors.push(".gitignore must list .env so secrets are never committed");

  const cfg = readConfigJs(p);
  if (!cfg) warnings.push("web/config.js is missing (npm run deploy creates it, or copy web/config.example.js)");
  else {
    if (!/^https:\/\/[a-z0-9-]+\.supabase\.co$/.test(cfg.url) && !/^http:\/\/(127\.0\.0\.1|localhost):\d+$/.test(cfg.url)) errors.push("web/config.js: SUPABASE_URL should look like https://abcd1234.supabase.co");
    const role = jwtRole(cfg.key);
    if (role === "service_role" || cfg.key.startsWith("sb_secret_")) errors.push("web/config.js holds the SECRET service key. Replace it with the anon/publishable key NOW and rotate the secret key in Supabase.");
    else if (role !== "anon" && !cfg.key.startsWith("sb_publishable_")) errors.push("web/config.js: SUPABASE_ANON_KEY is not an anon/publishable key");
    lines.push(`  ${errors.some((e) => e.startsWith("web/config.js")) ? "✗" : "✓"} web/config.js ${cfg.url || "(no url)"}`);
  }
  return { errors, warnings, lines, values };
}

/** Optional live checks: each key is sent only to the service that issued it. */
export async function live(values) {
  const out = [];
  const probe = async (name, url, headers) => {
    try { const r = await fetch(url, { headers, signal: AbortSignal.timeout(15000) }); out.push(`${r.ok ? "  ✓" : "  ✗"} ${name}: ${r.ok ? "accepted" : "rejected (" + r.status + ")"}`); return r.ok; }
    catch (e) { out.push(`  ? ${name}: could not reach the service (${e.message})`); return null; }
  };
  if (values.OPENAI_API_KEY) {
    await probe("OpenAI key", "https://api.openai.com/v1/models", { Authorization: `Bearer ${values.OPENAI_API_KEY}` });
    if (values.OPENAI_MODEL) await probe(`OpenAI model ${values.OPENAI_MODEL}`, `https://api.openai.com/v1/models/${encodeURIComponent(values.OPENAI_MODEL)}`, { Authorization: `Bearer ${values.OPENAI_API_KEY}` });
  }
  if (values.JSEARCH_API_KEY) await probe("JSearch key", "https://jsearch.p.rapidapi.com/search?query=accountant&country=pk&num_pages=1", { "X-RapidAPI-Key": values.JSEARCH_API_KEY, "X-RapidAPI-Host": "jsearch.p.rapidapi.com" });
  out.push("  - Google client: checked when you press Connect Gmail in the app (it cannot be tested without signing in)");
  return out;
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  const r = check();
  console.log("HirePilot configuration\n" + r.lines.join("\n"));
  if (process.argv.includes("--live") && !r.errors.some((e) => e.startsWith(".env is missing"))) console.log("\nLive checks\n" + (await live(r.values)).join("\n"));
  if (r.warnings.length) console.log("\nWarnings\n" + r.warnings.map((w) => "  - " + w).join("\n"));
  if (r.errors.length) { console.log("\nFix these\n" + r.errors.map((e) => "  - " + e).join("\n")); process.exitCode = 1; }
  else console.log("\nAll required settings look right.");
}
