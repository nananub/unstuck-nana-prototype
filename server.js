// Inktrigue backend
// - Serves the website.
// - Forwards AI requests to Google Gemini (the API key stays on the server).
// - Records anonymous usage stats and shows them on a password-protected /admin page.
// No npm packages needed: run with `npm start` (Node 18+).

import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';

const ROOT = path.dirname(fileURLToPath(import.meta.url));

// ---- Load .env (simple KEY=value lines) when running locally. Render sets env vars itself. ----
try {
  for (const line of fs.readFileSync(path.join(ROOT, '.env'), 'utf8').split(/\r?\n/)) {
    const match = line.match(/^\s*([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*?)\s*$/);
    if (match && !(match[1] in process.env)) process.env[match[1]] = match[2].replace(/^(['"])(.*)\1$/, '$2');
  }
} catch { /* no .env file: fine on Render */ }

// Trim spaces, line breaks and quotes that often sneak in when a value is pasted.
const env = name => String(process.env[name] || '').trim().replace(/^(['"])(.*)\1$/, '$2').trim();
const isPlaceholder = value => !value || /paste|your-key|your-password|change-me/i.test(value);

const PORT = Number(process.env.PORT) || 3000;
// ---- AI provider: Google Gemini (free tier) or OpenAI (paid, e.g. gpt-6-luna). Set AI_PROVIDER to choose. ----
const GEMINI_KEY = isPlaceholder(env('GEMINI_API_KEY')) ? '' : env('GEMINI_API_KEY');
const GEMINI_MODEL = env('GEMINI_MODEL') || 'gemini-3.8-flash';
const GEMINI_BASE = (env('GEMINI_BASE_URL') || 'https://generativelanguage.googleapis.com').replace(/\/$/, '');
const OPENAI_KEY = isPlaceholder(env('OPENAI_API_KEY')) ? '' : env('OPENAI_API_KEY');
const OPENAI_MODEL = env('OPENAI_MODEL') || 'gpt-6-luna';
const OPENAI_BASE = (env('OPENAI_BASE_URL') || 'https://api.openai.com').replace(/\/$/, '');
const OPENAI_REASONING = ['none', 'low', 'medium', 'high', 'xhigh', 'max'].includes(env('OPENAI_REASONING_EFFORT')) ? env('OPENAI_REASONING_EFFORT') : '';
const PROVIDER = ['gemini', 'openai'].includes(env('AI_PROVIDER').toLowerCase()) ? env('AI_PROVIDER').toLowerCase()
  : GEMINI_KEY ? 'gemini' : OPENAI_KEY ? 'openai' : 'gemini';
const API_KEY = PROVIDER === 'openai' ? OPENAI_KEY : GEMINI_KEY;
const MODEL = PROVIDER === 'openai' ? OPENAI_MODEL : GEMINI_MODEL;
const PROVIDER_NAME = PROVIDER === 'openai' ? 'OpenAI' : 'Google Gemini';
const KEY_NAME = PROVIDER === 'openai' ? 'OPENAI_API_KEY' : 'GEMINI_API_KEY';
const ALLOWED_ORIGINS = env('ALLOWED_ORIGINS').split(',').map(origin => origin.trim()).filter(Boolean);
const RATE_LIMIT = Number(env('RATE_LIMIT_PER_MINUTE')) || 20;
const ADMIN_PASSWORD = isPlaceholder(env('ADMIN_PASSWORD')) ? '' : env('ADMIN_PASSWORD');
const SUPABASE_URL = env('SUPABASE_URL').replace(/\/$/, '');
const SUPABASE_KEY = isPlaceholder(env('SUPABASE_SECRET_KEY')) ? '' : env('SUPABASE_SECRET_KEY');
const SUPABASE_TABLE = env('SUPABASE_TABLE') || 'unstuck_events';
const useDatabase = Boolean(SUPABASE_URL && SUPABASE_KEY);
const ACCOUNTS_TABLE = env('SUPABASE_ACCOUNTS_TABLE') || 'inktrigue_accounts';
const STORIES_TABLE = env('SUPABASE_STORIES_TABLE') || 'inktrigue_stories';
// Signs login tokens. Set AUTH_SECRET on Render; without it a secret is derived from the other keys
// (so "Remember me" logins survive restarts as long as those keys don't change).
const AUTH_SECRET = (!isPlaceholder(env('AUTH_SECRET')) && env('AUTH_SECRET')) ||
  crypto.createHash('sha256').update('inktrigue-auth|' + SUPABASE_KEY + '|' + ADMIN_PASSWORD + '|' + (SUPABASE_KEY || ADMIN_PASSWORD ? '' : crypto.randomUUID())).digest('hex');
const MAX_STORIES = 4_000_000;
const MAX_BODY = 1_500_000;

// Only these files are public. Everything else (server.js, .env, admin.html…) is never served directly.
const PUBLIC_FILES = {
  '/': 'index.html',
  '/index.html': 'index.html',
  '/writer-desktop.html': 'writer-desktop.html',
  '/writer-phone.html': 'writer-phone.html'
};

// ---------- helpers ----------
function makeLimiter(perMinute) {
  const hits = new Map();
  setInterval(() => { const now = Date.now(); for (const [ip, times] of hits) if (times.every(time => now - time > 60_000)) hits.delete(ip); }, 60_000).unref();
  return ip => {
    const now = Date.now();
    const recent = (hits.get(ip) || []).filter(time => now - time < 60_000);
    recent.push(now);
    hits.set(ip, recent);
    return recent.length > perMinute;
  };
}
const aiLimited = makeLimiter(RATE_LIMIT);
const trackLimited = makeLimiter(120);
const loginLimited = makeLimiter(10);
const authLimited = makeLimiter(12);
const storyLimited = makeLimiter(90);
const clientIp = req => (req.headers['x-forwarded-for'] || req.socket.remoteAddress || '').split(',')[0].trim();

function send(res, status, body, headers = {}) {
  const isJson = body !== null && typeof body === 'object' && !Buffer.isBuffer(body);
  res.writeHead(status, {
    'Content-Type': isJson ? 'application/json; charset=utf-8' : headers['Content-Type'] || 'text/plain; charset=utf-8',
    'X-Content-Type-Options': 'nosniff',
    ...headers
  });
  res.end(isJson ? JSON.stringify(body) : body);
}

function corsHeaders(req) {
  const origin = req.headers.origin;
  if (!origin || !(ALLOWED_ORIGINS.includes('*') || ALLOWED_ORIGINS.includes(origin))) return {};
  return { 'Access-Control-Allow-Origin': origin, 'Access-Control-Allow-Methods': 'GET, POST, PUT, OPTIONS', 'Access-Control-Allow-Headers': 'Content-Type, Authorization', 'Vary': 'Origin' };
}

function readBody(req, limit = MAX_BODY) {
  return new Promise((resolve, reject) => {
    let size = 0;
    const chunks = [];
    req.on('data', chunk => {
      size += chunk.length;
      if (size > limit) { reject(Object.assign(new Error('Request is too large.'), { status: 413 })); req.destroy(); return; }
      chunks.push(chunk);
    });
    req.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
    req.on('error', reject);
  });
}

const clip = (value, max) => typeof value === 'string' ? value.slice(0, max) : null;
const fraction = value => Number.isFinite(value) ? Math.min(1, Math.max(0, Math.round(value * 10000) / 10000)) : null;
const whole = value => Number.isFinite(value) ? Math.max(0, Math.min(100000, Math.round(value))) : null;

// ---------- event storage: Supabase (persistent) or memory (resets on restart) ----------
const memoryEvents = [];
function supabaseHeaders(extra = {}) {
  // New Supabase secret keys (sb_secret_…) go on the apikey header only; old JWT keys also need Authorization.
  const headers = { apikey: SUPABASE_KEY, 'Content-Type': 'application/json', ...extra };
  if (!SUPABASE_KEY.startsWith('sb_')) headers.Authorization = 'Bearer ' + SUPABASE_KEY;
  return headers;
}
async function storeEvents(rows) {
  if (!rows.length) return;
  if (!useDatabase) {
    memoryEvents.push(...rows);
    if (memoryEvents.length > 50_000) memoryEvents.splice(0, memoryEvents.length - 50_000);
    return;
  }
  try {
    const response = await fetch(SUPABASE_URL + '/rest/v1/' + SUPABASE_TABLE, {
      method: 'POST', headers: supabaseHeaders({ Prefer: 'return=minimal' }), body: JSON.stringify(rows), signal: AbortSignal.timeout(10_000)
    });
    if (!response.ok) console.error('Supabase insert failed', response.status, (await response.text()).slice(0, 300));
  } catch (error) { console.error('Supabase insert failed:', error.message); }
}
async function loadEvents(sinceIso) {
  if (!useDatabase) return memoryEvents.filter(event => !sinceIso || event.ts >= sinceIso);
  const rows = [];
  for (let offset = 0; offset < 50_000; offset += 1000) {
    const query = 'select=ts,visitor,session,type,page,action,label,x,y,vw,vh,edition,meta&order=ts.asc&limit=1000&offset=' + offset +
      (sinceIso ? '&ts=gte.' + encodeURIComponent(sinceIso) : '');
    const response = await fetch(SUPABASE_URL + '/rest/v1/' + SUPABASE_TABLE + '?' + query, { headers: supabaseHeaders(), signal: AbortSignal.timeout(15_000) });
    if (!response.ok) throw new Error('Supabase read failed (' + response.status + '): ' + (await response.text()).slice(0, 200));
    const page = await response.json();
    rows.push(...page);
    if (page.length < 1000) break;
  }
  return rows;
}

// ---------- accounts: sign up / log in, saved stories ----------
// Passwords are stored as scrypt hashes (never in plain text). A login token is "accountId.expiry.signature".
// "Remember me" gives a 30-day token kept by the browser; otherwise a 1-day token that the browser
// forgets when it is closed.
const memoryAccounts = new Map(), memoryStories = new Map();
const b64url = buffer => Buffer.from(buffer).toString('base64url');
function makeToken(accountId, remember) {
  const expires = Date.now() + (remember ? 30 : 1) * 86_400_000;
  const body = accountId + '.' + expires.toString(36);
  return body + '.' + b64url(crypto.createHmac('sha256', AUTH_SECRET).update(body).digest()).slice(0, 32);
}
function readToken(token) {
  if (typeof token !== 'string' || token.length > 200) return null;
  const parts = token.split('.');
  if (parts.length !== 3) return null;
  const body = parts[0] + '.' + parts[1];
  const good = b64url(crypto.createHmac('sha256', AUTH_SECRET).update(body).digest()).slice(0, 32);
  if (parts[2].length !== good.length || !crypto.timingSafeEqual(Buffer.from(parts[2]), Buffer.from(good))) return null;
  if (parseInt(parts[1], 36) < Date.now()) return null;
  return parts[0];
}
const bearer = req => readToken((req.headers.authorization || '').replace(/^Bearer\s+/i, ''));
const scrypt = (password, salt) => new Promise((resolve, reject) => crypto.scrypt(password, salt, 32, { N: 16384, r: 8, p: 1 }, (error, key) => error ? reject(error) : resolve(key)));
async function hashPassword(password) {
  const salt = crypto.randomBytes(16);
  return 'scrypt$' + salt.toString('base64') + '$' + (await scrypt(password, salt)).toString('base64');
}
async function checkPassword(password, stored) {
  const [kind, salt, hash] = String(stored || '').split('$');
  if (kind !== 'scrypt' || !salt || !hash) return false;
  const key = await scrypt(password, Buffer.from(salt, 'base64'));
  const want = Buffer.from(hash, 'base64');
  return want.length === key.length && crypto.timingSafeEqual(want, key);
}
const EMAIL_RE = /^[^\s@]{1,64}@[^\s@]{1,190}\.[^\s@]{2,}$/;
const USERNAME_RE = /^[a-zA-Z0-9_.]{3,24}$/;
const publicAccount = row => ({ id: row.id, username: row.username, email: row.email });

async function supabase(method, table, query = '', body, extra = {}) {
  const response = await fetch(SUPABASE_URL + '/rest/v1/' + table + (query ? '?' + query : ''), {
    method, headers: supabaseHeaders(extra), body: body === undefined ? undefined : JSON.stringify(body), signal: AbortSignal.timeout(15_000)
  });
  const text = await response.text();
  if (!response.ok) {
    const error = new Error('Supabase ' + method + ' ' + table + ' failed (' + response.status + '): ' + text.slice(0, 300));
    error.supabaseStatus = response.status; error.missingTable = /does not exist|PGRST205|schema cache/i.test(text);
    throw error;
  }
  return text ? JSON.parse(text) : null;
}
async function findAccount(login) {
  const key = String(login || '').trim().toLowerCase();
  if (!key) return null;
  const field = key.includes('@') ? 'email' : 'username_key';
  if (!useDatabase) return [...memoryAccounts.values()].find(row => row[field] === key) || null;
  const rows = await supabase('GET', ACCOUNTS_TABLE, 'select=*&limit=1&' + field + '=eq.' + encodeURIComponent(key));
  return rows[0] || null;
}
async function getAccount(id) {
  if (!useDatabase) return memoryAccounts.get(id) || null;
  const rows = await supabase('GET', ACCOUNTS_TABLE, 'select=*&limit=1&id=eq.' + encodeURIComponent(id));
  return rows[0] || null;
}
async function listAccounts() {
  if (!useDatabase) return [...memoryAccounts.values()].map(row => ({ ...row, story_count: memoryStories.get(row.id)?.story_count ?? 0, stories_updated_at: memoryStories.get(row.id)?.updated_at || null }));
  const [accounts, stories] = await Promise.all([
    supabase('GET', ACCOUNTS_TABLE, 'select=id,username,email,created_at,last_login&order=created_at.asc&limit=5000'),
    supabase('GET', STORIES_TABLE, 'select=account_id,story_count,updated_at&limit=5000')
  ]);
  const byId = new Map(stories.map(row => [row.account_id, row]));
  return accounts.map(row => ({ ...row, story_count: byId.get(row.id)?.story_count ?? 0, stories_updated_at: byId.get(row.id)?.updated_at || null }));
}
function accountError(res, cors, error) {
  console.error(error.message);
  const message = error.missingTable
    ? 'Accounts aren’t set up on the server yet: run the account SQL from the README in Supabase.'
    : 'The account service had a problem. Try again in a moment.';
  send(res, 503, { error: message }, cors);
}
async function readJson(req, res, cors, limit) {
  try { return JSON.parse(await readBody(req, limit)); }
  catch (error) { send(res, error.status || 400, { error: error.status ? error.message : 'Request must be JSON.' }, cors); return null; }
}

async function handleSignup(req, res, cors) {
  if (authLimited(clientIp(req))) return send(res, 429, { error: 'Too many attempts. Wait a minute and try again.' }, cors);
  const input = await readJson(req, res, cors, 8_000); if (!input) return;
  const email = String(input.email || '').trim().toLowerCase();
  const username = String(input.username || '').trim();
  const password = String(input.password || '');
  if (!EMAIL_RE.test(email) || email.length > 254) return send(res, 400, { error: 'Enter a valid email address.', field: 'email' }, cors);
  if (!USERNAME_RE.test(username)) return send(res, 400, { error: 'Usernames are 3–24 letters, numbers, dots or underscores.', field: 'username' }, cors);
  if (password.length < 8 || password.length > 200) return send(res, 400, { error: 'Passwords need at least 8 characters.', field: 'password' }, cors);
  try {
    if (await findAccount(email)) return send(res, 409, { error: 'That email already has an account. Log in instead.', field: 'email' }, cors);
    if (await findAccount(username)) return send(res, 409, { error: 'That username is taken. Try another one.', field: 'username' }, cors);
    const now = new Date().toISOString();
    const row = { id: crypto.randomUUID(), email, username, username_key: username.toLowerCase(), password_hash: await hashPassword(password), created_at: now, last_login: now };
    if (useDatabase) {
      try { await supabase('POST', ACCOUNTS_TABLE, '', row, { Prefer: 'return=minimal' }); }
      catch (error) { if (error.supabaseStatus === 409) return send(res, 409, { error: 'That email or username is already taken.' }, cors); throw error; }
    } else memoryAccounts.set(row.id, row);
    send(res, 200, { token: makeToken(row.id, Boolean(input.remember)), remember: Boolean(input.remember), account: publicAccount(row), isNew: true }, cors);
  } catch (error) { accountError(res, cors, error); }
}
async function handleLogin(req, res, cors) {
  if (authLimited(clientIp(req))) return send(res, 429, { error: 'Too many attempts. Wait a minute and try again.' }, cors);
  const input = await readJson(req, res, cors, 8_000); if (!input) return;
  try {
    const row = await findAccount(input.login);
    const ok = row ? await checkPassword(String(input.password || ''), row.password_hash) : (await hashPassword('timing-padding'), false);
    if (!ok) return send(res, 401, { error: 'That email/username and password don’t match.' }, cors);
    const now = new Date().toISOString();
    if (useDatabase) supabase('PATCH', ACCOUNTS_TABLE, 'id=eq.' + row.id, { last_login: now }, { Prefer: 'return=minimal' }).catch(error => console.error(error.message));
    else row.last_login = now;
    send(res, 200, { token: makeToken(row.id, Boolean(input.remember)), remember: Boolean(input.remember), account: publicAccount(row) }, cors);
  } catch (error) { accountError(res, cors, error); }
}
async function handleMe(req, res, cors) {
  const id = bearer(req);
  if (!id) return send(res, 401, { error: 'Please log in again.' }, cors);
  try {
    const row = await getAccount(id);
    if (!row) return send(res, 401, { error: 'Please log in again.' }, cors);
    send(res, 200, { account: publicAccount(row) }, cors);
  } catch (error) { accountError(res, cors, error); }
}
async function handleStories(req, res, cors) {
  const id = bearer(req);
  if (!id) return send(res, 401, { error: 'Please log in again.' }, cors);
  if (storyLimited(id)) return send(res, 429, { error: 'Saving too often. It will retry.' }, cors);
  try {
    if (req.method === 'GET') {
      const row = useDatabase
        ? (await supabase('GET', STORIES_TABLE, 'select=data,updated_at&limit=1&account_id=eq.' + encodeURIComponent(id)))[0]
        : memoryStories.get(id);
      return send(res, 200, { data: row?.data ?? null, updatedAt: row?.updated_at || null }, { ...cors, 'Cache-Control': 'no-store' });
    }
    const input = await readJson(req, res, cors, MAX_STORIES); if (!input) return;
    const data = input.data;
    if (!data || typeof data !== 'object' || !Array.isArray(data.projects)) return send(res, 400, { error: 'Nothing to save.' }, cors);
    const row = { account_id: id, data, story_count: data.projects.filter(entry => !entry?.sampleKey).length, updated_at: new Date().toISOString() };
    if (useDatabase) await supabase('POST', STORIES_TABLE, 'on_conflict=account_id', row, { Prefer: 'resolution=merge-duplicates,return=minimal' });
    else memoryStories.set(id, row);
    send(res, 200, { updatedAt: row.updated_at }, cors);
  } catch (error) { accountError(res, cors, error); }
}

// ---------- POST /api/track: anonymous usage events from the app ----------
const EVENT_TYPES = new Set(['view', 'click']);
async function handleTrack(req, res, cors) {
  if (trackLimited(clientIp(req))) return send(res, 429, { error: 'Slow down.' }, cors);
  let input;
  try { input = JSON.parse(await readBody(req, 64_000)); } catch { return send(res, 400, { error: 'Bad request.' }, cors); }
  const visitor = clip(input?.visitor, 40), session = clip(input?.session, 40), edition = input?.edition === 'phone' ? 'phone' : 'desktop';
  const account = readToken(input?.auth);
  const now = Date.now();
  const rows = (Array.isArray(input?.events) ? input.events : []).slice(0, 50)
    .filter(event => EVENT_TYPES.has(event?.type))
    .map(event => ({
      ts: new Date(Number.isFinite(event.t) && Math.abs(now - event.t) < 600_000 ? event.t : now).toISOString(),
      visitor, session, edition, type: event.type,
      page: clip(event.page, 30), action: clip(event.action, 40), label: clip(event.label, 60),
      x: fraction(event.x), y: fraction(event.y), vw: whole(event.vw), vh: whole(event.vh),
      meta: event.docMode || account ? { ...(event.docMode ? { doc: true } : {}), ...(account ? { account } : {}) } : null
    }));
  await storeEvents(rows);
  send(res, 204, '', cors);
}

class UpstreamError extends Error {
  constructor(status, message) { super(message); this.status = status; }
}

async function askGemini(system, prompt) {
  let upstream;
  try {
    upstream = await fetch(GEMINI_BASE + '/v1beta/models/' + encodeURIComponent(GEMINI_MODEL) + ':generateContent', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'x-goog-api-key': GEMINI_KEY },
      body: JSON.stringify({
        systemInstruction: { parts: [{ text: system }] },
        contents: [{ role: 'user', parts: [{ text: prompt }] }],
        generationConfig: { responseMimeType: 'application/json' }
      }),
      signal: AbortSignal.timeout(120_000)
    });
  } catch (error) {
    console.error('Gemini request failed:', error.message);
    throw new UpstreamError(502, 'The server could not reach the AI service.');
  }
  const data = await upstream.json().catch(() => ({}));
  if (!upstream.ok) {
    console.error('Gemini error', upstream.status, data.error?.message);
    const reason = data.error?.details?.find(detail => detail.reason)?.reason || data.error?.status || '';
    const keyProblem = /api[ _-]?key/i.test((data.error?.message || '') + ' ' + reason);
    const message = upstream.status === 429 ? 'The free AI quota is used up for now. Try again in a minute, or tomorrow.'
      : keyProblem ? 'Google rejected the server’s API key (' + (reason || upstream.status) + '): ' + (data.error?.message || '') +
        ' Make a new key in Google AI Studio and update GEMINI_API_KEY, then restart or redeploy the server.'
      : data.error?.message || 'The AI service returned an error.';
    throw new UpstreamError(upstream.status === 429 ? 429 : 502, message);
  }
  const text = (data.candidates?.[0]?.content?.parts || []).filter(part => !part.thought && part.text).map(part => part.text).join('');
  if (!text) throw new UpstreamError(502, data.promptFeedback?.blockReason ? 'The AI declined this request.' : 'The AI returned an empty answer. Try again.');
  return text;
}

async function askOpenAI(system, prompt) {
  // OpenAI Responses API. JSON mode keeps the answer machine-readable.
  const body = { model: OPENAI_MODEL, instructions: system, input: prompt, text: { format: { type: 'json_object' } } };
  if (OPENAI_REASONING) body.reasoning = { effort: OPENAI_REASONING };
  const post = payload => fetch(OPENAI_BASE + '/v1/responses', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + OPENAI_KEY },
    body: JSON.stringify(payload),
    signal: AbortSignal.timeout(180_000)
  });
  let upstream, data;
  try {
    upstream = await post(body);
    data = await upstream.json().catch(() => ({}));
    // If this model rejects JSON mode, ask again without it (the app can still read JSON from plain text).
    if (upstream.status === 400 && /format|json_object/i.test(data.error?.message || '')) {
      delete body.text;
      upstream = await post(body);
      data = await upstream.json().catch(() => ({}));
    }
  } catch (error) {
    console.error('OpenAI request failed:', error.message);
    throw new UpstreamError(502, 'The server could not reach the AI service.');
  }
  if (!upstream.ok) {
    const code = data.error?.code || data.error?.type || '';
    console.error('OpenAI error', upstream.status, code, data.error?.message);
    const message = code === 'insufficient_quota' ? 'The OpenAI account has no credit left. Add credit at platform.openai.com → Billing, or set AI_PROVIDER=gemini to use the free Gemini model.'
      : upstream.status === 429 ? 'Too many AI requests for the OpenAI account right now. Try again in a minute.'
      : upstream.status === 401 ? 'OpenAI rejected the server’s API key (' + (code || 401) + '). Check OPENAI_API_KEY, then restart or redeploy the server.'
      : code === 'model_not_found' || upstream.status === 404 ? 'This OpenAI account can’t use the model "' + OPENAI_MODEL + '". Check OPENAI_MODEL.'
      : data.error?.message || 'The AI service returned an error.';
    throw new UpstreamError(upstream.status === 429 ? 429 : 502, message);
  }
  const parts = (data.output || []).filter(item => item.type === 'message').flatMap(item => item.content || []);
  const text = parts.filter(part => part.type === 'output_text').map(part => part.text).join('') || (typeof data.output_text === 'string' ? data.output_text : '');
  if (!text) throw new UpstreamError(502, parts.some(part => part.type === 'refusal') ? 'The AI declined this request.' : 'The AI returned an empty answer. Try again.');
  return text;
}

// ---------- POST /api/ai  { system, prompt, kind?, visitor?, session? }  ->  { text } ----------
const AI_KINDS = new Set(['scan', 'suggest', 'characters', 'import', 'test']);
async function handleAI(req, res, cors) {
  if (!API_KEY) return send(res, 503, { error: 'The server has no ' + KEY_NAME + ' set.' }, cors);
  if (aiLimited(clientIp(req))) return send(res, 429, { error: 'Too many AI requests. Wait a minute and try again.' }, cors);

  let input;
  try { input = JSON.parse(await readBody(req)); }
  catch (error) { return send(res, error.status || 400, { error: error.status ? error.message : 'Request must be JSON.' }, cors); }
  const { system, prompt } = input || {};
  if (typeof system !== 'string' || typeof prompt !== 'string' || !prompt.trim() || system.length > 20_000 || prompt.length > 1_200_000) {
    return send(res, 400, { error: 'Request needs a "system" and a "prompt" string.' }, cors);
  }
  const started = Date.now();
  const logAI = (ok, status) => storeEvents([{
    ts: new Date().toISOString(), visitor: clip(input.visitor, 40), session: clip(input.session, 40), edition: null,
    type: 'ai', page: null, action: AI_KINDS.has(input.kind) ? input.kind : 'other', label: ok ? 'ok' : 'error',
    x: null, y: null, vw: null, vh: null, meta: { ms: Date.now() - started, status, chars: prompt.length, provider: PROVIDER, model: MODEL, ...(readToken(input.auth) ? { account: readToken(input.auth) } : {}) }
  }]);
  try {
    const text = await (PROVIDER === 'openai' ? askOpenAI(system, prompt) : askGemini(system, prompt));
    logAI(true, 200);
    send(res, 200, { text, model: MODEL, provider: PROVIDER }, cors);
  } catch (error) {
    logAI(false, error.status || 500);
    send(res, error.status || 502, { error: error.message || 'The AI service returned an error.' }, cors);
  }
}

// ---------- admin: password check (browser login box) ----------
function adminAllowed(req) {
  const header = req.headers.authorization || '';
  if (!header.startsWith('Basic ')) return false;
  const decoded = Buffer.from(header.slice(6), 'base64').toString('utf8');
  const password = decoded.slice(decoded.indexOf(':') + 1);
  const a = crypto.createHash('sha256').update(password).digest();
  const b = crypto.createHash('sha256').update(ADMIN_PASSWORD).digest();
  return crypto.timingSafeEqual(a, b);
}
function requireAdmin(req, res) {
  if (!ADMIN_PASSWORD) {
    send(res, 503, 'The admin page is off. Set ADMIN_PASSWORD in .env (locally) or in Render’s environment variables, then restart.');
    return false;
  }
  if (adminAllowed(req)) return true;
  if (req.headers.authorization && loginLimited(clientIp(req))) { send(res, 429, 'Too many attempts. Wait a minute.'); return false; }
  send(res, 401, 'Admin password required.', { 'WWW-Authenticate': 'Basic realm="Inktrigue admin", charset="UTF-8"', 'Cache-Control': 'no-store' });
  return false;
}

// ---------- GET /api/admin/stats?days=1|7|30|0 ----------
function summarise(events, days) {
  const visitors = new Set(), sessions = new Set();
  const byDay = new Map(), pages = new Map(), clicks = new Map(), ai = new Map(), editions = { desktop: new Set(), phone: new Set() };
  const points = {};
  let pageViews = 0, clickCount = 0, aiRequests = 0, aiErrors = 0;
  const dayOf = ts => ts.slice(0, 10);
  const day = ts => {
    const key = dayOf(ts);
    if (!byDay.has(key)) byDay.set(key, { date: key, visitors: new Set(), pageViews: 0, clicks: 0, ai: 0 });
    return byDay.get(key);
  };
  for (const event of events) {
    if (event.visitor) visitors.add(event.visitor);
    if (event.session) sessions.add(event.session);
    if (event.visitor && editions[event.edition]) editions[event.edition].add(event.visitor);
    const bucket = day(event.ts);
    if (event.visitor) bucket.visitors.add(event.visitor);
    if (event.type === 'view') {
      pageViews++; bucket.pageViews++;
      const entry = pages.get(event.page) || { page: event.page || 'unknown', views: 0, visitors: new Set() };
      entry.views++; if (event.visitor) entry.visitors.add(event.visitor);
      pages.set(event.page, entry);
    } else if (event.type === 'click') {
      clickCount++; bucket.clicks++;
      const key = (event.page || '') + '|' + (event.action || '') + '|' + (event.label || '');
      const entry = clicks.get(key) || { page: event.page, action: event.action, label: event.label, count: 0 };
      entry.count++;
      clicks.set(key, entry);
      if (event.x !== null && event.y !== null && event.page) {
        const group = (points[(event.edition || 'desktop') + ':' + event.page] ??= []);
        if (group.length < 3000) group.push([event.x, event.y, event.meta?.doc ? 1 : 0]);
      }
    } else if (event.type === 'ai') {
      aiRequests++; bucket.ai++;
      const entry = ai.get(event.action) || { kind: event.action, count: 0, failures: 0, totalMs: 0 };
      entry.count++; entry.totalMs += event.meta?.ms || 0;
      if (event.label !== 'ok') { entry.failures++; aiErrors++; }
      ai.set(event.action, entry);
    }
  }
  // Fill empty days so the chart has no gaps.
  const daily = [];
  const span = days || Math.max(1, Math.min(90, Math.ceil((Date.now() - Date.parse(events[0]?.ts || new Date().toISOString())) / 86_400_000) + 1));
  for (let i = span - 1; i >= 0; i--) {
    const key = new Date(Date.now() - i * 86_400_000).toISOString().slice(0, 10);
    const bucket = byDay.get(key);
    daily.push({ date: key, visitors: bucket ? bucket.visitors.size : 0, pageViews: bucket?.pageViews || 0, clicks: bucket?.clicks || 0, ai: bucket?.ai || 0 });
  }
  return {
    storage: useDatabase ? 'supabase' : 'memory',
    generatedAt: new Date().toISOString(),
    totals: { visitors: visitors.size, sessions: sessions.size, pageViews, clicks: clickCount, aiRequests, aiErrors },
    editions: { desktop: editions.desktop.size, phone: editions.phone.size },
    daily,
    pages: [...pages.values()].map(entry => ({ page: entry.page, views: entry.views, visitors: entry.visitors.size })).sort((a, b) => b.views - a.views),
    topClicks: [...clicks.values()].sort((a, b) => b.count - a.count).slice(0, 25),
    ai: [...ai.values()].map(entry => ({ kind: entry.kind, count: entry.count, failures: entry.failures, avgSeconds: Math.round(entry.totalMs / entry.count / 100) / 10 })).sort((a, b) => b.count - a.count),
    clickPoints: points,
    recent: events.slice(-40).reverse().map(({ ts, type, page, action, label, edition, meta }) => ({ ts, type, page, action, label, edition, account: meta?.account || null }))
  };
}
function sinceFor(days) { return days ? new Date(Date.now() - (days - 1) * 86_400_000).toISOString().slice(0, 10) + 'T00:00:00.000Z' : ''; }

async function handleAdmin(req, res, pathname, searchParams) {
  if (!requireAdmin(req, res)) return;
  if (pathname === '/admin' || pathname === '/admin/') {
    const body = await fs.promises.readFile(path.join(ROOT, 'admin.html'));
    return send(res, 200, body, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' });
  }
  const days = [0, 1, 7, 30, 90].includes(Number(searchParams.get('days'))) ? Number(searchParams.get('days')) : 7;
  const filter = clip(searchParams.get('account') || '', 60) || '';
  let events, accounts = [], accountsNote = null;
  try { events = await loadEvents(sinceFor(days)); }
  catch (error) { console.error(error.message); return send(res, 502, { error: 'Could not read stats from Supabase. Check SUPABASE_URL, SUPABASE_SECRET_KEY and that the table exists.' }); }
  try { accounts = await listAccounts(); }
  catch (error) { console.error(error.message); accountsNote = error.missingTable ? 'Account tables not found: run the account SQL from the README in Supabase.' : 'Could not read accounts from Supabase.'; }
  const accountOf = event => event.meta?.account || null;
  const names = new Map(accounts.map(row => [row.id, row]));
  const matches = event => !filter || (filter === 'guests' ? !accountOf(event) : accountOf(event) === filter);
  if (pathname === '/api/admin/stats') {
    // One row per account: what each signed-in person did in the chosen period.
    const usage = new Map();
    for (const event of events) {
      const id = accountOf(event); if (!id) continue;
      const entry = usage.get(id) || { sessions: new Set(), pageViews: 0, clicks: 0, ai: 0, first: event.ts, last: event.ts, pages: new Map(), editions: new Set() };
      if (event.session) entry.sessions.add(event.session);
      if (event.edition) entry.editions.add(event.edition);
      if (event.type === 'view') { entry.pageViews++; entry.pages.set(event.page, (entry.pages.get(event.page) || 0) + 1); }
      else if (event.type === 'click') entry.clicks++;
      else if (event.type === 'ai') entry.ai++;
      if (event.ts < entry.first) entry.first = event.ts;
      if (event.ts > entry.last) entry.last = event.ts;
      usage.set(id, entry);
    }
    const ids = new Set([...names.keys(), ...usage.keys()]);
    const accountRows = [...ids].map(id => {
      const row = names.get(id) || {}, entry = usage.get(id);
      return {
        id, username: row.username || '(deleted account)', email: row.email || '', createdAt: row.created_at || null, lastLogin: row.last_login || null,
        stories: row.story_count ?? 0, storiesSavedAt: row.stories_updated_at || null,
        sessions: entry?.sessions.size || 0, pageViews: entry?.pageViews || 0, clicks: entry?.clicks || 0, ai: entry?.ai || 0,
        lastSeen: entry?.last || null, editions: entry ? [...entry.editions] : [],
        topPage: entry ? [...entry.pages.entries()].sort((a, b) => b[1] - a[1])[0]?.[0] || null : null
      };
    }).sort((a, b) => (b.lastSeen || b.createdAt || '').localeCompare(a.lastSeen || a.createdAt || ''));
    const summary = summarise(events.filter(matches), days);
    summary.accounts = accountRows;
    summary.accountsNote = accountsNote;
    summary.filter = filter ? { id: filter, username: filter === 'guests' ? 'Guests (not signed in)' : names.get(filter)?.username || '(deleted account)' } : null;
    summary.guestEvents = events.filter(event => !accountOf(event)).length;
    summary.recent = summary.recent.map(entry => ({ ...entry, user: entry.account ? names.get(entry.account)?.username || '(deleted account)' : null }));
    return send(res, 200, summary, { 'Cache-Control': 'no-store' });
  }
  if (pathname === '/api/admin/user') {
    // One person's detail panel: their own stats, click map and stories (titles and counts only, never the text).
    const id = filter && filter !== 'guests' ? filter : '';
    const row = names.get(id);
    if (!id || (!row && !events.some(event => accountOf(event) === id))) return send(res, 404, { error: 'Account not found.' });
    let stories = [], savedAt = null;
    try {
      const saved = useDatabase
        ? (await supabase('GET', STORIES_TABLE, 'select=data,updated_at&limit=1&account_id=eq.' + encodeURIComponent(id)))[0]
        : memoryStories.get(id);
      savedAt = saved?.updated_at || null;
      const words = text => (String(text || '').match(/\S+/g) || []).length;
      stories = (saved?.data?.projects || []).map(project => {
        const items = Array.isArray(project.items) ? project.items : [];
        const count = category => items.filter(item => item.category === category).length;
        return {
          name: String(project.name || 'Untitled').slice(0, 120), sample: Boolean(project.sampleKey), created: project.created || null,
          beats: count('Events'), characters: count('Characters'), places: count('Locations'), conflicts: count('Conflicts'),
          notes: items.length, words: items.reduce((sum, item) => sum + words(item.title) + words(item.body), 0),
          worldFields: Object.values(project.world || {}).filter(value => String(value || '').trim()).length,
          portraits: items.filter(item => item.image).length, finished: Boolean(project.final)
        };
      }).sort((a, b) => a.sample - b.sample || String(b.created || '').localeCompare(String(a.created || '')));
    } catch (error) { console.error(error.message); }
    const mine = events.filter(event => accountOf(event) === id);
    const summary = summarise(mine, days);
    summary.account = { id, username: row?.username || '(deleted account)', email: row?.email || '', createdAt: row?.created_at || null, lastLogin: row?.last_login || null, lastSeen: mine.at(-1)?.ts || null };
    summary.stories = stories;
    summary.storiesSavedAt = savedAt;
    return send(res, 200, summary, { 'Cache-Control': 'no-store' });
  }
  if (pathname === '/api/admin/export.csv') {
    const columns = ['ts', 'type', 'page', 'action', 'label', 'edition', 'x', 'y', 'vw', 'vh', 'visitor', 'session', 'account', 'username'];
    const cell = value => { const text = value === null || value === undefined ? '' : String(value); return /[",\n]/.test(text) ? '"' + text.replace(/"/g, '""') + '"' : text; };
    const rows = events.filter(matches).map(event => ({ ...event, account: accountOf(event) || '', username: accountOf(event) ? names.get(accountOf(event))?.username || '' : '' }));
    const csv = [columns.join(','), ...rows.map(event => columns.map(column => cell(event[column])).join(','))].join('\n');
    const fileName = 'inktrigue-events' + (filter ? '-' + (filter === 'guests' ? 'guests' : (names.get(filter)?.username || 'account')) : '') + '.csv';
    return send(res, 200, csv, { 'Content-Type': 'text/csv; charset=utf-8', 'Content-Disposition': 'attachment; filename="' + fileName.replace(/[^\w.-]/g, '_') + '"', 'Cache-Control': 'no-store' });
  }
  send(res, 404, { error: 'Not found.' });
}

// ---------- routes ----------
const server = http.createServer(async (req, res) => {
  const { pathname, searchParams } = new URL(req.url, 'http://localhost');
  const cors = corsHeaders(req);
  try {
    if (req.method === 'OPTIONS' && pathname.startsWith('/api/')) return send(res, 204, '', cors);
    if (pathname === '/api/health' && req.method === 'GET') return send(res, 200, { ok: true, ai: Boolean(API_KEY), provider: PROVIDER, model: MODEL, tracking: true, accounts: true }, cors);
    if (pathname === '/api/ai') {
      if (req.method !== 'POST') return send(res, 405, { error: 'Use POST.' }, cors);
      return await handleAI(req, res, cors);
    }
    if (pathname === '/api/track') {
      if (req.method !== 'POST') return send(res, 405, { error: 'Use POST.' }, cors);
      return await handleTrack(req, res, cors);
    }
    if (pathname === '/api/auth/signup' || pathname === '/api/auth/login') {
      if (req.method !== 'POST') return send(res, 405, { error: 'Use POST.' }, cors);
      return await (pathname.endsWith('signup') ? handleSignup : handleLogin)(req, res, cors);
    }
    if (pathname === '/api/auth/me') return await handleMe(req, res, cors);
    if (pathname === '/api/stories') {
      if (req.method !== 'GET' && req.method !== 'PUT') return send(res, 405, { error: 'Use GET or PUT.' }, cors);
      return await handleStories(req, res, cors);
    }
    if (pathname === '/admin' || pathname === '/admin/' || pathname.startsWith('/api/admin/')) {
      if (req.method !== 'GET') return send(res, 405, { error: 'Use GET.' });
      return await handleAdmin(req, res, pathname, searchParams);
    }
    const file = PUBLIC_FILES[pathname];
    if (file && (req.method === 'GET' || req.method === 'HEAD')) {
      const body = await fs.promises.readFile(path.join(ROOT, file));
      return send(res, 200, req.method === 'HEAD' ? '' : body, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-cache' });
    }
    send(res, 404, 'Not found');
  } catch (error) {
    console.error(error);
    if (!res.headersSent) send(res, 500, { error: 'Server error.' });
  }
});

server.listen(PORT, () => {
  console.log('Inktrigue is running at http://localhost:' + PORT);
  console.log(API_KEY ? 'AI is on (' + PROVIDER_NAME + ', model ' + MODEL + '). Key loaded: ' + API_KEY.slice(0, 4) + '…' + API_KEY.slice(-4) + ' (' + API_KEY.length + ' characters).'
    : 'AI is off: add ' + KEY_NAME + ' to .env (locally) or to Render’s environment variables' + (env('AI_PROVIDER') ? '' : ', or set AI_PROVIDER') + '.');
  console.log(ADMIN_PASSWORD ? 'Admin page: /admin' : 'Admin page is off: set ADMIN_PASSWORD.');
  console.log(useDatabase ? 'Accounts and stories are saved to Supabase (tables ' + ACCOUNTS_TABLE + ', ' + STORIES_TABLE + ').' : 'Accounts and stories are kept in memory only (test mode): they reset when the server restarts.');
  console.log(useDatabase ? 'Stats are saved to Supabase (table ' + SUPABASE_TABLE + ').' : 'Stats are kept in memory only and reset when the server restarts. Set SUPABASE_URL and SUPABASE_SECRET_KEY to keep them.');
});
