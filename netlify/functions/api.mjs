// Soccer Showdown server: game codes, player accounts and the leaderboard.
// Runs as a Netlify Function and stores data in Netlify Blobs.
import { getStore } from "@netlify/blobs";
import { scryptSync, randomBytes, randomUUID, timingSafeEqual } from "node:crypto";

const json = (o, status = 200) =>
  new Response(JSON.stringify(o), { status, headers: { "content-type": "application/json", "cache-control": "no-store" } });

const GAME_RE = /^games\/([A-Z]{4})$/;
const NAME_RE = /^[A-Za-z0-9_]{3,16}$/;
const BAD = ["fuck", "shit", "bitch", "cunt", "nigg", "fagg", "porn", "slut", "whore", "rape", "nazi", "penis", "vagina", "dildo"];
const SESSION_MS = 30 * 24 * 3600 * 1000; // stay signed in for 30 days
const GAME_MS = 6 * 3600 * 1000;          // game codes expire after 6 hours
const BOARD_SIZE = 100;

export function makeApi(stores) {
  const { games, players, sessions, meta } = stores;
  const ver = () => Date.now() + Math.random();

  /* ----- game codes -----
     The host writes the main game doc; the joining player writes separate
     keys (guest / resp / gstatus) so the two devices never overwrite each other. */
  const keys = (code) => ({ main: code, guest: code + ":guest", resp: code + ":resp", gst: code + ":gstatus" });
  async function dbGet(path) {
    const m = GAME_RE.exec(String(path)); if (!m) throw new Error("not allowed");
    const k = keys(m[1]);
    const [main, guest, resp, gst] = await Promise.all([k.main, k.guest, k.resp, k.gst].map((x) => games.get(x, { type: "json" })));
    if (!main) return null;
    if (Date.now() - (main.created || 0) > GAME_MS) return null;
    const out = { ...main };
    if (guest) out.guest = guest.guest;
    if (resp) out.resp = resp.resp;
    if (gst && gst.status === "left") out.status = "left";
    out._v = [main._v, guest && guest._v, resp && resp._v, gst && gst._v].join("|");
    return out;
  }
  async function dbSet(path, obj) {
    const m = GAME_RE.exec(String(path)); if (!m) throw new Error("not allowed");
    const k = keys(m[1]);
    await Promise.all([k.guest, k.resp, k.gst].map((x) => games.delete(x)));
    await games.setJSON(k.main, { ...obj, created: Date.now(), _v: ver() });
    if (Math.random() < 0.1) cleanup().catch(() => {});
    return true;
  }
  async function dbUpdate(path, patch) {
    const m = GAME_RE.exec(String(path)); if (!m) throw new Error("not allowed");
    const k = keys(m[1]);
    patch = patch || {};
    if ("guest" in patch) { await games.setJSON(k.guest, { guest: String(patch.guest).slice(0, 18), _v: ver() }); return true; }
    if ("resp" in patch) { await games.setJSON(k.resp, { resp: patch.resp, _v: ver() }); return true; }
    if (patch.status === "left") { await games.setJSON(k.gst, { status: "left", _v: ver() }); return true; }
    const cur = await games.get(k.main, { type: "json" });
    if (!cur) throw new Error("not found");
    delete patch.created;
    await games.setJSON(k.main, { ...cur, ...patch, _v: ver() });
    return true;
  }
  async function cleanup() {
    const { blobs } = await games.list();
    for (const b of blobs) {
      if (b.key.includes(":")) continue;
      const g = await games.get(b.key, { type: "json" });
      if (!g || Date.now() - (g.created || 0) > GAME_MS) {
        const k = keys(b.key);
        await Promise.all([k.main, k.guest, k.resp, k.gst].map((x) => games.delete(x)));
      }
    }
  }

  /* ----- accounts ----- */
  const hash = (pass, salt) => scryptSync(pass, salt, 64).toString("hex");
  const profile = (p) => ({ name: p.name, games: p.games, wins: p.wins, losses: p.losses, goals: p.goals, mathR: p.mathR, mathT: p.mathT });
  async function newSession(name) {
    const token = randomUUID().replace(/-/g, "") + randomBytes(8).toString("hex");
    await sessions.setJSON(token, { name: name.toLowerCase(), exp: Date.now() + SESSION_MS });
    return token;
  }
  async function who(token) {
    if (!token || !/^[a-f0-9]{40,64}$/.test(String(token))) throw new Error("Please sign in again.");
    const s = await sessions.get(String(token), { type: "json" });
    if (!s || s.exp < Date.now()) throw new Error("Please sign in again.");
    const p = await players.get(s.name, { type: "json" });
    if (!p) throw new Error("Please sign in again.");
    return p;
  }
  async function signUp(name, pass) {
    name = String(name || "").trim(); pass = String(pass || "");
    if (!NAME_RE.test(name)) throw new Error("Usernames are 3–16 letters, numbers or _.");
    if (BAD.some((w) => name.toLowerCase().includes(w))) throw new Error("Please pick a different username.");
    if (pass.length < 6 || pass.length > 100) throw new Error("Passwords need at least 6 characters.");
    const key = name.toLowerCase();
    if (await players.get(key)) throw new Error("That username is taken.");
    const salt = randomBytes(16).toString("hex");
    const p = { name, salt, hash: hash(pass, salt), joined: Date.now(), games: 0, wins: 0, losses: 0, goals: 0, mathR: 0, mathT: 0, fails: 0, lockUntil: 0 };
    await players.setJSON(key, p);
    return { token: await newSession(name), profile: profile(p) };
  }
  async function logIn(name, pass) {
    const key = String(name || "").trim().toLowerCase();
    const p = NAME_RE.test(key) ? await players.get(key, { type: "json" }) : null;
    if (p && p.lockUntil > Date.now()) throw new Error("Too many tries. Wait 10 minutes and try again.");
    const ok = p && timingSafeEqual(Buffer.from(hash(String(pass || ""), p.salt), "hex"), Buffer.from(p.hash, "hex"));
    if (!ok) {
      if (p) { p.fails = (p.fails || 0) + 1; if (p.fails >= 5) { p.fails = 0; p.lockUntil = Date.now() + 10 * 60 * 1000; } await players.setJSON(key, p); }
      throw new Error("Wrong username or password.");
    }
    if (p.fails) { p.fails = 0; await players.setJSON(key, p); }
    return { token: await newSession(p.name), profile: profile(p) };
  }
  async function logOut(token) { if (token) await sessions.delete(String(token)); return true; }
  async function myProfile(token) { return profile(await who(token)); }
  async function recordGame(token, g) {
    const p = await who(token);
    const n = (x) => Math.max(0, Math.min(99, Math.floor(+x || 0)));
    g = g || {};
    p.games += 1; if (g.won) p.wins += 1; else p.losses += 1;
    p.goals += n(g.goals); p.mathR += n(g.mathR); p.mathT += n(g.mathT);
    await players.setJSON(p.name.toLowerCase(), p);
    const board = ((await meta.get("board", { type: "json" })) || []).filter((r) => r.name.toLowerCase() !== p.name.toLowerCase());
    board.push({ name: p.name, games: p.games, wins: p.wins, losses: p.losses, goals: p.goals });
    board.sort((a, b) => b.wins - a.wins || b.goals - a.goals || a.games - b.games);
    await meta.setJSON("board", board.slice(0, BOARD_SIZE));
    return profile(p);
  }
  async function leaderboard() { return ((await meta.get("board", { type: "json" })) || []).slice(0, 25); }

  const fns = { dbGet, dbSet, dbUpdate, signUp, logIn, logOut, myProfile, recordGame, leaderboard };
  return async function handle(req) {
    if (req.method !== "POST") return json({ ok: false, error: "POST only" }, 405);
    let body;
    try { body = await req.json(); } catch { return json({ ok: false, error: "bad request" }, 400); }
    const fn = fns[body && body.fn];
    if (!fn) return json({ ok: false, error: "not allowed" }, 400);
    try { return json({ ok: true, result: (await fn(...(Array.isArray(body.args) ? body.args : []))) ?? null }); }
    catch (e) { return json({ ok: false, error: String((e && e.message) || e) }); }
  };
}

let handler;
export default async (req) => {
  if (!handler) {
    const s = (name) => getStore({ name, consistency: "strong" });
    handler = makeApi({ games: s("games"), players: s("players"), sessions: s("sessions"), meta: s("meta") });
  }
  return handler(req);
};

export const config = { path: "/api" };
