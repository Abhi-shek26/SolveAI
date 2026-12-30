require('dotenv').config();

const express = require('express');
const cors = require('cors');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { GoogleGenerativeAI } = require('@google/generative-ai');

const app = express();
const port = process.env.PORT || 5000;

// ---------- CORS ----------
const envOrigins = process.env.ALLOWED_ORIGINS
  ? process.env.ALLOWED_ORIGINS.split(',').map((o) => o.trim()).filter(Boolean)
  : [];
const allowedOrigins = [
  'https://boisterous-crepe-972e2b.netlify.app',
  'http://localhost:5173',
  'http://127.0.0.1:5173',
  ...envOrigins,
];
app.use(cors({
  origin: function (origin, callback) {
    if (!origin) return callback(null, true);
    const sanitized = origin.replace(/\/$/, '');
    if (allowedOrigins.includes(sanitized)) return callback(null, true);
    return callback(new Error('Not allowed by CORS'));
  },
  credentials: true,
}));
app.use(express.json({ limit: '10mb' }));

const genAI = new GoogleGenerativeAI(process.env.GOOGLE_API_KEY || 'missing-key');

// Never leak secrets: Google errors embed the raw API key in the message.
// Scrub before logging (Render logs) or returning (public API responses).
function scrub(s) {
  return String(s || '').replace(/AIza[0-9A-Za-z\-_]{35}/g, '[REDACTED_API_KEY]');
}

// ---------- Free-tier guards ----------
const cache = new Map(); // hash -> result (in-memory, saves Gemini calls)
const ipHits = new Map(); // ip -> timestamps[]
const RATE_LIMIT = 15; // req per minute per IP (protects free tier)
const GEMINI_DAILY_CAP = 40; // soft cap to avoid 429s on free tier
let geminiCallsToday = 0;
let geminiDay = new Date().toDateString();

function checkRate(ip) {
  const now = Date.now();
  const arr = (ipHits.get(ip) || []).filter((t) => now - t < 60_000);
  arr.push(now);
  ipHits.set(ip, arr);
  return arr.length <= RATE_LIMIT;
}
function geminiBudgetOk() {
  if (new Date().toDateString() !== geminiDay) {
    geminiDay = new Date().toDateString();
    geminiCallsToday = 0;
  }
  return geminiCallsToday < GEMINI_DAILY_CAP;
}

// ---------- Tiny JSON history store (zero-dep, great for resume: "data pipeline") ----------
const DATA_DIR = path.join(__dirname, 'data');
const HISTORY_FILE = path.join(DATA_DIR, 'history.json');
if (!fs.existsSync(DATA_DIR)) fs.mkdirSync(DATA_DIR, { recursive: true });
if (!fs.existsSync(HISTORY_FILE)) fs.writeFileSync(HISTORY_FILE, '[]');
function readHistory() {
  try { return JSON.parse(fs.readFileSync(HISTORY_FILE, 'utf8')); }
  catch { return []; }
}
function appendHistory(entry) {
  const h = readHistory();
  h.unshift(entry);
  fs.writeFileSync(HISTORY_FILE, JSON.stringify(h.slice(0, 200), null, 2));
}
function updateFeedback(id, vote) {
  const h = readHistory();
  const row = h.find((r) => r.id === id);
  if (row) { row.feedback = vote; fs.writeFileSync(HISTORY_FILE, JSON.stringify(h.slice(0, 200), null, 2)); }
  return row;
}

// ---------- Local deterministic solver (zero API cost) ----------
// Handles: "2+3*4", "x=4", "3x+5=20", "x^2+2x+1=0" (simple cases)
function safeEval(expr) {
  const clean = expr.replace(/\^/g, '**').replace(/[^0-9+\-*/().\s]/g, '');
  if (!clean.trim()) return null;
  try {
    // eslint-disable-next-line no-new-func
    const v = Function(`"use strict"; return (${clean})`)();
    return typeof v === 'number' && isFinite(v) ? v : null;
  } catch { return null; }
}
function localSolve(textExpr, variables = {}) {
  if (!textExpr) return null;
  let expr = String(textExpr).trim().replace(/\s+/g, '');
  // variable assignment: x=4
  const assign = expr.match(/^([a-zA-Z])=(-?\d+\.?\d*)$/);
  if (assign) {
    return { expr, result: String(Number(assign[2])), type: 'assignment', steps: [`Assign ${assign[1]} = ${assign[2]}`], confidence: 1.0, solved_by: 'local' };
  }
  // substitute known variables: 2x with x=4 -> 2*4
  let sub = expr;
  for (const [k, v] of Object.entries(variables)) {
    sub = sub.replace(new RegExp(`(?<![a-zA-Z])${k}(?![a-zA-Z])`, 'g'), `(${v})`);
  }
  sub = sub.replace(/(\d)([a-zA-Z(])/g, '$1*$2'); // 2(3) -> 2*(3)
  // linear: 3x+5=20  (after substitution, single variable left)
  const linEq = sub.match(/^([-\d.*/()]*)\*?([a-zA-Z])((?:[+\-][\d.*/()]+)*)=(-?[\d.*/()+\-]+)$/);
  if (sub.includes('=') && linEq) {
    // fallback: brute-force solve linear by evaluating: ax+b=c
    const varName = linEq[2];
    const rhs = safeEval(linEq[4]);
    const f = (x) => safeEval(sub.split('=')[0].replace(new RegExp(varName, 'g'), `(${x})`));
    if (rhs !== null && f(0) !== null && f(1) !== null) {
      const a = f(1) - f(0); const b = f(0);
      if (a !== 0) {
        const sol = (rhs - b) / a;
        return { expr, result: String(+sol.toFixed(6)), type: 'equation', steps: [`${sub.split('=')[0]} = ${rhs}`, `Isolate ${varName}: ${varName} = (${rhs} - (${b})) / (${a})`, `${varName} = ${+sol.toFixed(6)}`], confidence: 0.95, solved_by: 'local' };
      }
    }
  }
  // plain arithmetic
  if (!/[a-zA-Z=]/.test(sub)) {
    const v = safeEval(sub);
    if (v !== null) {
      return { expr, result: String(+v.toFixed(6)), type: 'arithmetic', steps: [`Evaluate with PEMDAS: ${expr} = ${+v.toFixed(6)}`], confidence: 1.0, solved_by: 'local' };
    }
  }
  return null;
}
function hashImage(image) {
  return crypto.createHash('sha1').update(image.slice(0, 20000)).digest('hex');
}

// ---------- Routes ----------
app.get('/', (_req, res) => {
  res.json({ status: 'ok', service: 'SolveAI backend v2', endpoints: ['POST /analyze-image', 'POST /solve-text', 'GET /history', 'POST /feedback', 'GET /analytics'] });
});

app.get('/analyze-image', (_req, res) => {
  res.status(405).json({ error: 'Use POST /analyze-image with JSON { image: dataUrl, variables?: {} }' });
});

// Public simulation stays separate from the single private SolveAI request.
function authorizedTrial(req) {
  const secret = process.env.SOLVEAI_TRIAL_CODE || '';
  const code = req.get('X-SolveAI-Trial') || '';
  return /^[a-f0-9]{64}$/.test(secret) && /^[a-f0-9]{64}$/.test(code) &&
    crypto.timingSafeEqual(Buffer.from(code), Buffer.from(secret));
}
const cloudOrigin = 'https://boisterous-crepe-972e2b.netlify.app';
const cloudUrl = 'https://inference-router-demo.onrender.com/v1';
const cloudKey = process.env.SOLVEAI_SIMULATION_KEY?.trim();

// Only called after the deterministic solver declines a typed question.
async function solveViaGateway(req, res, expr, variables, started, cloud = false, trial = false) {
  if (cloud) {
    if (req.headers.origin !== cloudOrigin) {
      return res.status(403).json({error: 'Use the SolveAI Studio website for this demo.'});
    }
    if (!cloudKey || !cloudKey.startsWith('ir_')) {
      return res.status(503).json({error: 'Gateway simulation is not configured.'});
    }
  } else if (!['127.0.0.1', '::1', '::ffff:127.0.0.1'].includes(req.socket.remoteAddress) ||
      (req.headers.origin && !/^http:\/\/(localhost|127\.0\.0\.1):5173$/.test(req.headers.origin))) {
    return res.status(403).json({error: 'Local demo only.'});
  }
  if (trial && (!cloud || !authorizedTrial(req))) {
    return res.status(403).json({error: 'Private test unavailable or invalid access code.'});
  }
  if (!checkRate(trial ? 'private-trial' : cloud ? 'simulation' : req.ip)) return res.status(429).json({error: 'Too many requests. Wait a minute.'});
  const url = trial ? cloudUrl + '/qubrid/gpt-oss' : cloud ? cloudUrl : process.env.INFERENCE_ROUTER_URL || 'http://127.0.0.1:8100/v1';
  const key = cloud ? cloudKey : process.env.INFERENCE_ROUTER_KEY;
  const known = Object.entries(variables).filter(([name]) =>
    new RegExp('(^|[^a-zA-Z])' + name + '(?![a-zA-Z])').test(expr)
  );
  const context = known.length ? ' Known variable values: ' + JSON.stringify(Object.fromEntries(known)) : '';
  if (trial && Buffer.byteLength(expr + context) > 900) {
    return res.status(400).json({error: 'Shorten the question and variables to 900 bytes.'});
  }
  res.set('Cache-Control', 'no-store');
  try {
    const response = await fetch(url.replace(/\/$/, '') + '/chat/completions', {
      method: 'POST', redirect: 'error', signal: AbortSignal.timeout(95000),
      headers: {'Content-Type':'application/json', Authorization:'Bearer ' + key},
      body: JSON.stringify({
        model:'default-chat', stream:false, max_tokens:trial ? 512 : 1024,
        messages:[
          {role:'system', content:'Solve the question step by step in plain text. State the final answer.' + context},
          {role:'user', content:expr.trim()}
        ]
      })
    });
    const requestId = response.headers.get('x-request-id');
    if (!response.ok) {
      if (trial && [403,429].includes(response.status)) {
        return res.status(response.status).json({error: 'Private test disabled, limited or already used.', requestId});
      }
      const errors = {401:'Check the SolveAI project key.',402:'Gateway budget or quota unavailable.',
        429:'Gateway limit reached. Wait before retrying.',503:'No gateway route available.'};
      return res.status([402,429,503].includes(response.status) ? response.status : 502)
        .json({error:errors[response.status] || 'Gateway rejected this question.', requestId});
    }
    const data = await response.json();
    const answer = data.choices?.[0]?.message?.content;
    if (typeof answer !== 'string' || !answer.trim() || data.choices[0].finish_reason === 'length') {
      return res.status(502).json({error:'The gateway returned an empty or incomplete answer.', requestId});
    }
    // Do not copy arbitrary questions or generated text to SolveAI's public history.
    return res.json({expr, result:answer, steps:[], type:'explanation', solved_by:'router',
      simulated:data.model === 'simulator', provider:response.headers.get('x-provider'),
      tokens:data.usage?.total_tokens, requestId, latency_ms:Date.now()-started, cached:false});
  } catch (error) {
    const timeout = error.name === 'TimeoutError';
    return res.status(timeout ? 504 : 502).json({error:timeout ? 'Gateway timed out.' : 'Cannot reach InferenceRouter or read its reply.'});
  }
}

// Keep local answers free. The launcher explicitly enables inference fallback.
app.post('/solve-text', (req, res) => {
  const t0 = Date.now();
  const { expr, variables = {} } = req.body || {};
  if (typeof expr !== 'string' || !expr.trim() || expr.length > 2000 ||
      !variables || typeof variables !== 'object' || Array.isArray(variables) ||
      Object.entries(variables).some(([k,v]) => !/^[a-zA-Z]$/.test(k) || !Number.isFinite(v))) {
    return res.status(400).json({error:'Enter a valid question (up to 2,000 characters) and numeric variables.'});
  }
  // Avoid letting safeEval silently discard unsupported symbols such as %.
  const solved = /^[\dA-Za-z.()+*/^=\s-]+$/.test(expr) ? localSolve(expr, variables) : null;
  if (req.body.privateTrial === true) {
    if (req.body.simulate || solved) return res.status(400).json({error: 'Use a non-arithmetic question in private mode only.'});
    return solveViaGateway(req, res, expr, variables, t0, true, true);
  }
  if (!solved && req.body.simulate === true) {
    return solveViaGateway(req, res, expr, variables, t0, true);
  }
  if (!solved && process.env.SOLVEAI_DEMO === '1' && process.env.INFERENCE_ROUTER_KEY?.trim()) {
    return solveViaGateway(req, res, expr, variables, t0);
  }
  const entry = {
    id: crypto.randomUUID(), expr, result: solved?.result ?? null,
    steps: solved?.steps ?? [], type: solved?.type ?? 'unknown',
    solved_by: solved ? 'local' : 'unsolved', confidence: solved?.confidence ?? 0,
    latency_ms: Date.now() - t0, cached: false, gemini_used: false,
    timestamp: new Date().toISOString(), feedback: null,
  };
  if (solved) {
    // track variable assignments for memory feature
    appendHistory(entry);
    return res.json({ ...entry, variables: extractVars(expr, solved, variables) });
  }
  return res.status(422).json({ ...entry, hint: 'Local solver could not parse it. Try simpler form like 2+3*4 or 3x+5=20, or use canvas + Gemini.' });
});

function extractVars(expr, solved, variables) {
  const next = { ...variables };
  if (solved?.type === 'assignment') {
    const m = expr.replace(/\s/g, '').match(/^([a-zA-Z])=(-?\d+\.?\d*)$/);
    if (m) next[m[1]] = Number(m[2]);
  }
  if (solved?.type === 'equation' && /^[a-zA-Z]$/.test(solved.expr) === false) {
    // single-var equation result -> remember it? only if expr was like x+2=6 with known var name
  }
  return next;
}

app.post('/analyze-image', async (req, res) => {
  const t0 = Date.now();
  const ip = req.ip || 'unknown';
  if (!checkRate(ip)) return res.status(429).json({ error: 'Rate limited (free-tier guard). Wait ~30s or try simple local arithmetic.' });

  try {
    const { image, variables = {}, mode = 'manual' } = req.body;
    if (!image) return res.status(400).json({ error: 'No image provided' });

    const h = hashImage(image);
    if (cache.has(h)) {
      const c = cache.get(h);
      return res.json({ ...c, cached: true, latency_ms: Date.now() - t0 });
    }
    if (!geminiBudgetOk()) {
      return res.status(429).json({ error: 'Daily Gemini free-tier budget reached (40/day cap). Use /solve-text simple local arithmetic or try tomorrow.', solved_by: 'none' });
    }

    const matches = image.match(/^data:(image\/\w+);base64,(.+)$/);
    if (!matches) return res.status(400).json({ error: 'Invalid image format' });

    const model = genAI.getGenerativeModel({ model: 'gemini-2.5-flash' });
    // Short, strict prompt = fewer tokens = free-tier friendly.
    // Two modes: (A) math -> transcribe+solve, (B) any other drawing -> describe.
    const prompt = `Look at this image. First decide: (A) handwritten math, or (B) a general drawing/doodle/text/diagram?
Case A (math): transcribe and solve. Return STRICT JSON only, no markdown: {"expr":"transcribed","result":"answer","type":"arithmetic|equation|assignment|diagram","steps":["short step 1","short step 2"],"confidence":0.0-1.0}. Max 4 steps. Known variables: ${JSON.stringify(variables)}.
Case B (drawing/doodle/anything else, e.g. a heart, animal, face, object, abstract sketch): describe what you see. Return STRICT JSON only, no markdown: {"expr":"one-line description of the drawing","result":"what it is (e.g. Heart, Cat, Smiley face)","type":"vision","steps":["observation 1","observation 2"],"confidence":0.0-1.0}. Max 3 short observations.
If blank canvas or totally unreadable: {"expr":"?","result":"?","type":"unknown","steps":[],"confidence":0}.`;
    geminiCallsToday += 1;
    // Free-tier reality: 2.5-flash often 503s under load. Fall through older free models.
    const MODELS = ['gemini-2.5-flash', 'gemini-2.0-flash', 'gemini-1.5-flash'];
    let text = null; let lastErr = null; let usedModel = MODELS[0];
    for (const m of MODELS) {
      try {
        const model = genAI.getGenerativeModel({ model: m });
        const result = await model.generateContent([{ text: prompt }, { inlineData: { data: matches[2], mimeType: matches[1] } }]);
        text = (await result.response).text();
        usedModel = m;
        break;
      } catch (e) {
        lastErr = e;
        if (/429|quota|exceed/i.test(e.message || '')) break; // quota won't fix itself by switching models
      }
    }
    if (!text) throw lastErr || new Error('All models busy');
    let parsed = null;
    try {
      const m = text.match(/\{[\s\S]*\}/);
      if (m) parsed = JSON.parse(m[0]);
    } catch { /* keep null */ }

    let final;
    if (parsed && parsed.result && parsed.result !== '?') {
      // Verify math locally when possible (anti-hallucination). Vision/descriptions skip this.
      const isMath = ['arithmetic', 'equation', 'assignment', 'diagram'].includes(parsed.type);
      const check = isMath ? localSolve(parsed.expr, variables) : null;
      const trusted = check && check.result !== undefined;
      final = {
        id: crypto.randomUUID(),
        expr: parsed.expr, result: trusted ? check.result : String(parsed.result),
        type: parsed.type || 'unknown',
        steps: trusted && check.steps.length > (parsed.steps || []).length ? check.steps : (parsed.steps || []),
        solved_by: trusted ? 'hybrid' : 'gemini',
        model: usedModel,
        confidence: parsed.confidence ?? 0.8,
        gemini_used: true, cached: false,
        latency_ms: Date.now() - t0,
        timestamp: new Date().toISOString(), feedback: null, mode,
      };
    } else {
      final = {
        id: crypto.randomUUID(), expr: '?', result: '?', type: 'unknown', steps: [],
        solved_by: 'unsolved', confidence: 0, gemini_used: true, cached: false,
        latency_ms: Date.now() - t0, timestamp: new Date().toISOString(),
        feedback: null, mode, raw: text.slice(0, 500),
      };
    }
    cache.set(h, final);
    if (final.result !== '?') appendHistory(final);
    res.json({ ...final, analysis: JSON.stringify([{ expr: final.expr, result: final.result }]), rawResponse: text });
  } catch (error) {
    console.error('Error analyzing image:', scrub(error.message));
    const msg = scrub(error.message || '');
    const quota = /429|quota|exceed/i.test(msg);
    const busy = /503|overload|high demand|unavailable|All models busy/i.test(msg);
    res.status(quota ? 429 : busy ? 503 : 500).json({
      error: quota
        ? 'Gemini free-tier quota hit. Wait a minute or try simple local arithmetic.'
        : busy
          ? 'All Gemini free models are overloaded right now. Wait ~30s and retry, or use simple local arithmetic.'
          : 'Analysis failed',
      details: msg,
    });
  }
});

app.get('/history', (req, res) => {
  const limit = Math.min(Number(req.query.limit || 30), 100);
  res.json(readHistory().slice(0, limit));
});

app.post('/feedback', (req, res) => {
  const { id, vote } = req.body || {};
  if (!id || !['up', 'down'].includes(vote)) return res.status(400).json({ error: 'Need { id, vote: up|down }' });
  const row = updateFeedback(id, vote);
  if (!row) return res.status(404).json({ error: 'Not found' });
  res.json({ ok: true });
});

app.get('/analytics', (_req, res) => {
  const h = readHistory();
  const byType = {}; let up = 0, down = 0, lat = 0, gem = 0, loc = 0, hyb = 0;
  for (const r of h) {
    byType[r.type || 'unknown'] = (byType[r.type || 'unknown'] || 0) + 1;
    if (r.feedback === 'up') up++; if (r.feedback === 'down') down++;
    lat += r.latency_ms || 0;
    if (r.solved_by === 'gemini') gem++; if (r.solved_by === 'local') loc++; if (r.solved_by === 'hybrid') hyb++;
  }
  res.json({
    total: h.length,
    byType, thumbsUp: up, thumbsDown: down,
    accuracy: up + down ? +(up / (up + down)).toFixed(3) : null,
    avg_latency_ms: h.length ? Math.round(lat / h.length) : 0,
    solverSplit: { gemini: gem, local: loc, hybrid: hyb },
    geminiCallsToday, geminiDailyCap: GEMINI_DAILY_CAP,
  });
});

app.listen(port, process.env.SOLVEAI_DEMO === '1' ? '127.0.0.1' : undefined, () => console.log(`SolveAI v2 running on http://localhost:${port}`));
