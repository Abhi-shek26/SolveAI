# [Solve AI](https://boisterous-crepe-972e2b.netlify.app/) 🧑‍🏫🤖

Draw **math or anything** — get instant AI reasoning. A local-first hybrid solver inspired by iPad Math Notes.

## 🚀 Features
- **Interactive Drawing Canvas** — draw equations, diagrams, or any doodle (a heart → "Heart" with observations)
- **Live auto-solve mode** — debounced re-analysis 1.8s after you lift the pen (OFF by default to protect free-tier quota)
- **Hybrid solver (free-tier safe)** — typed/simple math solves **locally with zero API cost**; canvas images go to Gemini with strict low-token JSON, automatic fallback across free models (`2.5-flash → 2.0-flash → 1.5-flash`), response caching, and downscaled uploads
- **Step-by-step + confidence** — every answer ships with steps/observations, a `solved_by` badge (`local` / `hybrid` / `gemini` / `cache`), latency, and confidence
- **Variable memory** — write `x=4` once, reuse `x` everywhere (stored per-browser)
- **History + analytics dashboard** — solve log, solver-cost split, accuracy from 👍/👎 feedback, CSV export (local runtime file, gitignored — resets on hosting sleep)
- **Canvas never wipes on analysis** — only the Reset button clears

## 🛠️ Tech Stack
- **Frontend**: React.js (Vite), HTML, CSS
- **Backend**: Node.js, Express (nodemon for dev)
- **AI**: Google Gemini API (vision fallback only) + deterministic local JS solver (PEMDAS, linear equations, assignments)
- **Data**: file-based solve log + `/history`, `/feedback`, `/analytics` endpoints

## 💻 Local dev
```bash
# terminal 1 — backend on :5002
cd Backend && npm run dev

# terminal 2 — frontend on :5173 (uses Frontend/.env.local → localhost:5002)
cd Frontend && npm run dev
```
`Frontend/.env` holds the production backend URL (committed). `Frontend/.env.local` overrides it locally (gitignored).

### Deployed Link -
https://boisterous-crepe-972e2b.netlify.app/
