import React, { useEffect, useState } from 'react';

const BACKEND = (import.meta.env.VITE_BACKEND_URL || 'http://localhost:5002').replace(/\/$/, '');

export default function Dashboard({ refreshKey }) {
  const [a, setA] = useState(null);
  const [hist, setHist] = useState([]);

  const load = async () => {
    try {
      const [ar, hr] = await Promise.all([
        fetch(`${BACKEND}/analytics`).then((r) => r.json()),
        fetch(`${BACKEND}/history?limit=12`).then((r) => r.json()),
      ]);
      setA(ar); setHist(hr);
    } catch { /* backend offline */ }
  };
  useEffect(() => { load(); }, [refreshKey]);

  const exportCSV = () => {
    const rows = [['time', 'expr', 'result', 'type', 'solved_by', 'latency_ms', 'feedback'],
      ...hist.map((r) => [r.timestamp, `"${(r.expr || '').replace(/"/g, "'")}"`, r.result, r.type, r.solved_by, r.latency_ms, r.feedback || ''])];
    const blob = new Blob([rows.map((r) => r.join(',')).join('\n')], { type: 'text/csv' });
    const l = document.createElement('a');
    l.href = URL.createObjectURL(blob); l.download = 'solveai-history.csv'; l.click();
  };

  if (!a) return <p className="muted">Start solving to build your analytics…</p>;

  const maxType = Math.max(1, ...Object.values(a.byType || {}));
  return (
    <div className="dash">
      <div className="dash__grid">
        <div className="stat"><b>{a.total}</b><span>solves logged</span></div>
        <div className="stat"><b>{a.accuracy == null ? '—' : `${Math.round(a.accuracy * 100)}%`}</b><span>thumbs-up rate</span></div>
        <div className="stat"><b>{a.avg_latency_ms}ms</b><span>avg latency</span></div>
        <div className="stat"><b>{a.geminiCallsToday}/{a.geminiDailyCap}</b><span>free-tier used</span></div>
      </div>
      <div className="dash__row">
        <div className="dash__col">
          <p className="label">Solver split (local = ₹0 cost)</p>
          {Object.entries(a.solverSplit || {}).map(([k, v]) => (
            <div key={k} className="bar"><span>{k}</span><div className="bar__track"><div className="bar__fill" style={{ width: `${a.total ? (v / a.total) * 100 : 0}%` }} /></div><b>{v}</b></div>
          ))}
          <p className="label" style={{ marginTop: 12 }}>Problem types</p>
          {Object.entries(a.byType || {}).map(([k, v]) => (
            <div key={k} className="bar"><span>{k}</span><div className="bar__track"><div className="bar__fill bar__fill--alt" style={{ width: `${(v / maxType) * 100}%` }} /></div><b>{v}</b></div>
          ))}
        </div>
        <div className="dash__col">
          <div className="analysis__header">
            <p className="label">Recent history</p>
            <button className="btn btn--ghost" onClick={exportCSV}>Export CSV</button>
          </div>
          <ul className="hist">
            {hist.map((r) => (
              <li key={r.id}><code>{r.expr} = {r.result}</code><span className="muted">{r.solved_by} · {r.feedback === 'up' ? '👍' : r.feedback === 'down' ? '👎' : ''}</span></li>
            ))}
          </ul>
        </div>
      </div>
    </div>
  );
}
