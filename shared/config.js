// The user's own settings: dx.toml (settings and keys) and .env (secrets),
// both in Herdr's config folder and never in the repo. See dx.example.toml,
// .env.example and docs/config.md.
//
//   const cfg = await config();   // outside render
//   cfg.github?.orgs, cfg.keys?.prefix, cfg.env.LINEAR_API_KEY
//
// Read fresh on every call, so a save applies on the next refresh. A file
// that doesn't parse gives {} and one error toast (per distinct message).
import { appHome, readTextFile, shared, setShared, notify } from "herdr";
import { parse } from "./kit-toml.js";

export const CONFIG_FILE = "dx.toml";

// A list setting, forgiving: a string becomes [string]; anything else, the default.
export const asList = (v, dflt = []) => (Array.isArray(v) ? v.filter((x) => typeof x === "string") : typeof v === "string" ? [v] : dflt);

export async function config() {
  const [toml, env] = await Promise.all([
    readTextFile(`${appHome()}/${CONFIG_FILE}`).catch(() => null),
    readTextFile(`${appHome()}/.env`).catch(() => null),
  ]);
  let cfg = {};
  try {
    cfg = parse(toml ?? "");
    if (shared("dx.configError")) setShared("dx.configError", null);
  } catch (e) {
    const msg = String(e?.message ?? e).split("\n")[0];
    if (shared("dx.configError") !== msg) {
      setShared("dx.configError", msg);
      notify({ title: `${CONFIG_FILE} has an error`, body: `${msg} (using defaults until it's fixed)`, level: "error", timeout: 10000 });
    }
  }
  const vars = {};
  for (const line of (env ?? "").split("\n")) {
    const m = /^\s*(?:export\s+)?([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*?)\s*$/.exec(line);
    if (!m) continue;
    // Quoted values are taken as they are; unquoted ones lose a trailing " # comment".
    const q = /^(["'])(.*)\1$/.exec(m[2]);
    vars[m[1]] = q ? q[2] : m[2].replace(/\s+#.*$/, "");
  }
  return { ...cfg, env: vars };
}
