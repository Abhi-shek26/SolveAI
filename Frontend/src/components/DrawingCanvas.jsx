import React, { useEffect, useRef, useState, useCallback } from 'react';

const palette = ['#4ff1c8', '#f472b6', '#93c5fd', '#c4b5fd', '#facc15', '#fb7185', '#22d3ee'];
const backgrounds = ['#0f172a', '#1a1f35', '#000000', '#ffffff', '#fef3c7', '#e0e7ff'];
const BACKEND = (import.meta.env.VITE_BACKEND_URL || 'http://localhost:5002').replace(/\/$/, '');

function downscale(canvas, maxW = 640) {
  const scale = Math.min(1, maxW / canvas.width);
  if (scale === 1) return canvas.toDataURL('image/png');
  const c = document.createElement('canvas');
  c.width = Math.round(canvas.width * scale);
  c.height = Math.round(canvas.height * scale);
  c.getContext('2d').drawImage(canvas, 0, 0, c.width, c.height);
  return c.toDataURL('image/png'); // smaller payload = fewer free-tier errors
}

const DrawingCanvas = ({ onSolved }) => {
  const hosted = window.location.origin === 'https://boisterous-crepe-972e2b.netlify.app';
  const [simulate, setSimulate] = useState(false);
  const privateTrial = hosted && window.location.hash === '#private-trial';
  const [trialCode, setTrialCode] = useState('');
  const canvasRef = useRef(null);
  const containerRef = useRef(null);
  const liveTimer = useRef(null);

  const [isDrawing, setIsDrawing] = useState(false);
  const [color, setColor] = useState(palette[0]);
  const [brushSize, setBrushSize] = useState(6);
  const [isEraser, setIsEraser] = useState(false);
  const [background, setBackground] = useState(backgrounds[0]);
  const [canvasSize, setCanvasSize] = useState({ width: 720, height: 480 });

  const [live, setLive] = useState(false); // OFF by default to protect free tier
  const [loading, setLoading] = useState(false);
  const [status, setStatus] = useState('Ready');
  const [result, setResult] = useState(null);
  const [typed, setTyped] = useState('');
  const [variables, setVariables] = useState(() => {
    try { return JSON.parse(localStorage.getItem('solveai-vars') || '{}'); } catch { return {}; }
  });

  useEffect(() => {
    const node = containerRef.current;
    if (!node) return;
    const resize = () => {
      const w = Math.max(320, Math.min(760, node.clientWidth - 12));
      const h = Math.round(w * 0.66);
      // Guard: new object identity would repaint (wipe) canvas even when size is same
      setCanvasSize((prev) => (prev.width === w && prev.height === h ? prev : { width: w, height: h }));
    };
    resize();
    const ob = new ResizeObserver(resize);
    ob.observe(node);
    return () => ob.disconnect();
  }, []);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    // Snapshot current drawing so no repaint ever wipes user art (only Reset clears)
    const prev = document.createElement('canvas');
    const hadArt = canvas.width > 0 && canvas.height > 0;
    if (hadArt) {
      prev.width = canvas.width;
      prev.height = canvas.height;
      prev.getContext('2d').drawImage(canvas, 0, 0);
    }

    const ctx = canvas.getContext('2d');
    const dpr = window.devicePixelRatio || 1;
    canvas.width = canvasSize.width * dpr;
    canvas.height = canvasSize.height * dpr;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.lineCap = 'round'; ctx.lineJoin = 'round';
    ctx.fillStyle = background;
    ctx.fillRect(0, 0, canvasSize.width, canvasSize.height);
    if (hadArt && prev.width > 0) {
      ctx.drawImage(prev, 0, 0, canvasSize.width, canvasSize.height);
    }
  }, [background, canvasSize]);

  useEffect(() => {
    localStorage.setItem('solveai-vars', JSON.stringify(variables));
  }, [variables]);

  const getCtx = () => canvasRef.current?.getContext('2d');
  const point = (e) => {
    const r = canvasRef.current.getBoundingClientRect();
    return { x: e.clientX - r.left, y: e.clientY - r.top };
  };

  const runImage = useCallback(async (mode) => {
    const canvas = canvasRef.current;
    if (!canvas || loading) return;
    setLoading(true); setStatus(mode === 'auto' ? 'Live solving…' : 'Uploading sketch…');
    try {
      const image = downscale(canvas);
      const res = await fetch(`${BACKEND}/analyze-image`, {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ image, variables, mode }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || `HTTP ${res.status}`);
      setResult(data); setStatus(data.cached ? 'Served from cache (0 API cost)' : `Solved via ${data.solved_by}`);
      if (data.variables) setVariables(data.variables);
      // learn assignments from image transcription like "x=4"
      const m = String(data.expr || '').replace(/\s/g, '').match(/^([a-zA-Z])=(-?\d+\.?\d*)$/);
      if (m) setVariables((v) => ({ ...v, [m[1]]: Number(m[2]) }));
      onSolved?.();
    } catch (err) {
      setStatus('Failed'); setResult({ expr: '?', result: '?', type: 'error', steps: [], error: err.message });
    } finally { setLoading(false); }
  }, [loading, variables, onSolved]);

  const scheduleLive = () => {
    if (!live) return;
    clearTimeout(liveTimer.current);
    liveTimer.current = setTimeout(() => runImage('auto'), 1800); // debounce saves quota
  };

  const runTyped = async () => {
    if (!typed.trim() || loading) return;
    if (privateTrial && !window.confirm('Send this question and relevant variables to Qubrid GPT-OSS? This consumes the single test attempt and may use prepaid credits.')) return;
    setLoading(true); setStatus('Solving...');
    setTrialCode('');
    try {
      const res = await fetch(`${BACKEND}/solve-text`, {
        method: 'POST', redirect: 'error',
        headers: { 'Content-Type': 'application/json', ...(privateTrial ? {'X-SolveAI-Trial': trialCode} : {}) },
        body: JSON.stringify({ expr: typed.trim(), variables, simulate: hosted && !privateTrial && simulate, privateTrial }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.hint || data.error);
      setResult(data); setStatus(data.solved_by === 'router' ? (data.simulated ? 'Gateway simulation' : 'Gateway answer') : 'Solved locally');
      if (data.variables) setVariables(data.variables);
      const m = typed.replace(/\s/g, '').match(/^([a-zA-Z])=(-?\d+\.?\d*)$/);
      if (m) setVariables((v) => ({ ...v, [m[1]]: Number(m[2]) }));
      onSolved?.();
    } catch (err) {
      setResult({ expr: typed, result: '?', type: 'error', steps: [], error: err.message });
      setStatus('Could not solve');
    } finally { setLoading(false); }
  };

  const sendFeedback = async (vote) => {
    if (!result?.id) return;
    await fetch(`${BACKEND}/feedback`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ id: result.id, vote }),
    });
    setResult((r) => ({ ...r, feedback: vote }));
  };

  return (
    <div className="canvas-shell" ref={containerRef}>
      <div className="toolbar">
        <div className="toolbar__group">
          <p className="label">Palette</p>
          <div className="swatches">
            {palette.map((s) => (
              <button key={s} className={`swatch ${color === s && !isEraser ? 'swatch--active' : ''}`}
                style={{ background: s }} aria-label={s}
                onClick={() => { setColor(s); setIsEraser(false); }} />
            ))}
          </div>
        </div>
        <div className="toolbar__group">
          <p className="label">Brush {brushSize}px · Bg</p>
          <div className="slider-row">
            <input type="range" min="2" max="32" value={brushSize} onChange={(e) => setBrushSize(Number(e.target.value))} />
            <div className="swatches">
              {backgrounds.map((bg) => (
                <button key={bg} className={`swatch ${background === bg ? 'swatch--active' : ''}`}
                  style={{ background: bg, width: 24, height: 24 }} aria-label={bg} onClick={() => setBackground(bg)} />
              ))}
            </div>
          </div>
        </div>
        <div className="toolbar__actions">
          <button className="btn" onClick={() => setIsEraser(false)} disabled={loading}>Draw</button>
          <button className={`btn ${isEraser ? 'btn--ghost-active' : 'btn--ghost'}`} onClick={() => setIsEraser(true)}>Eraser</button>
          <button className="btn btn--ghost" onClick={() => getCtx() && (getCtx().fillStyle = background, getCtx().fillRect(0, 0, canvasSize.width, canvasSize.height))}>Reset</button>
          <button className={`btn ${live ? 'btn--accent' : 'btn--ghost'}`} onClick={() => setLive(!live)} title="Auto-solve 1.8s after you stop drawing">
            {live ? '● Live ON' : '○ Live OFF'}
          </button>
          <button className="btn btn--accent" onClick={() => runImage('manual')} disabled={loading}>
            {loading ? 'Analyzing…' : 'Run AI analysis'}
          </button>
        </div>
        <div className="toolbar__group">
          <p className="label">{import.meta.env.VITE_ENABLE_ROUTER === '1'
            ? 'Solve locally first. Other questions and relevant variables go to InferenceRouter.'
            : 'Type a local expression such as 3x+5=20'}</p>
          {privateTrial && <label style={{display:'block', marginBottom:8}}>
            Private GPT-OSS test · one attempt · up to 512 output tokens
            <input type="password" autoComplete="off" className="text-input" placeholder="One-time SolveAI code" value={trialCode}
              onChange={e => setTrialCode(e.target.value)} disabled={loading} />
          </label>}
          {hosted && !privateTrial && (
            <label style={{display:'block', marginBottom:8}}>
              <input type="checkbox" checked={simulate} disabled={loading}
                onChange={(e) => setSimulate(e.target.checked)} /> Try InferenceRouter simulation
              {simulate && <span style={{display:'block'}}>Only unsolved text and relevant variables go to the gateway. Try /fail for fallback. Responses are simulated.</span>}
            </label>
          )}
          <div className="slider-row">
            <input className="text-input" value={typed} onChange={(e) => setTyped(e.target.value)}
              onKeyDown={(e) => e.key === 'Enter' && runTyped()} placeholder="e.g. 12/4+5*2" />
            <button className="btn" onClick={runTyped} disabled={loading}>Solve</button>
          </div>
          {Object.keys(variables).length > 0 && (
            <div className="chips" style={{ marginTop: 8 }}>
              {Object.entries(variables).map(([k, v]) => (
                <span key={k} className="chip">{k} = {String(v)}
                  <button className="chip-x" onClick={() => setVariables((p) => { const n = { ...p }; delete n[k]; return n; })}>×</button>
                </span>
              ))}
            </div>
          )}
        </div>
      </div>

      <div className="canvas-frame">
        <canvas ref={canvasRef}
          onPointerDown={(e) => { e.preventDefault(); const c = getCtx(); const { x, y } = point(e);
            c.globalCompositeOperation = 'source-over'; c.strokeStyle = isEraser ? background : color;
            c.lineWidth = isEraser ? brushSize * 2.2 : brushSize; c.beginPath(); c.moveTo(x, y); setIsDrawing(true); }}
          onPointerMove={(e) => { if (!isDrawing) return; const c = getCtx(); const { x, y } = point(e); c.lineTo(x, y); c.stroke(); }}
          onPointerUp={() => { setIsDrawing(false); scheduleLive(); }}
          onPointerLeave={() => setIsDrawing(false)}
        />
        <div className="canvas-meta"><span>{canvasSize.width}×{canvasSize.height} · downscaled to ≤640px on send</span><span className="status">{status}</span></div>
      </div>

      <div className="analysis">
        <div className="analysis__header">
          <div><p className="panel__eyebrow">AI response</p><h3 className="panel__title">Result</h3></div>
          {result?.id && (
            <div className="analysis__actions">
              <button className="btn btn--ghost" onClick={() => sendFeedback('up')}>{result.feedback === 'up' ? '👍✓' : '👍'}</button>
              <button className="btn btn--ghost" onClick={() => sendFeedback('down')}>{result.feedback === 'down' ? '👎✓' : '👎'}</button>
            </div>
          )}
        </div>
        <div className="analysis__body">
          {!result ? <p className="muted">Draw + Run, or type above. Live mode auto-solves after you pause.</p> : result.error ? (
            <p className="err" role="alert">{result.error}</p>
          ) : (
            <div className="response-container">
              {result.solved_by === 'router' ? (
                <div className="answer-card" style={{display:'block', overflowWrap:'anywhere'}} aria-live="polite">
                  <strong>{result.simulated ? 'Simulation only - no model answer' : 'InferenceRouter answer'}</strong>
                  <p style={{whiteSpace:'pre-wrap'}}>{result.result}</p>
                  <small>Request ID {result.requestId}</small>
                </div>
              ) : <div className="answer-card">
                <span className="answer-expr">{result.expr}</span>
                <span className="answer-eq">=</span>
                <span className="answer-val">{result.result}</span>
              </div>}
              <div className="chips">
                <span className="chip solver">{result.solved_by === 'router' ? 'InferenceRouter / ' + result.provider : result.cached ? 'cache' : result.solved_by}</span>
                {result.tokens != null && <span className="chip">{result.tokens} tokens</span>}
                {result.confidence != null && <span className="chip">confidence {Math.round(result.confidence * 100)}%</span>}
                {result.latency_ms != null && <span className="chip">{result.latency_ms}ms</span>}
                {result.solved_by === 'local' && <span className="chip free">FREE - no API</span>}
              </div>
              {result.steps?.length > 0 && (
                <details open className="steps"><summary>{result.type === 'vision' ? `What I see (${result.steps.length})` : `Steps (${result.steps.length})`}</summary>
                  <ol>{result.steps.map((s, i) => <li key={i}>{s}</li>)}</ol>
                </details>
              )}
            </div>
          )}
        </div>
      </div>
    </div>
  );
};

export default DrawingCanvas;
