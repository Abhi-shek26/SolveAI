import React, { useState, useEffect } from 'react';
import DrawingCanvas from './components/DrawingCanvas';
import Dashboard from './components/Dashboard';

function App() {
  const [isDark, setIsDark] = useState(() => {
    const saved = localStorage.getItem('theme');
    return saved ? saved === 'dark' : true;
  });
  const [refreshKey, setRefreshKey] = useState(0);

  useEffect(() => {
    document.documentElement.setAttribute('data-theme', isDark ? 'dark' : 'light');
    localStorage.setItem('theme', isDark ? 'dark' : 'light');
  }, [isDark]);

  return (
    <div className="page">
      <button className="theme-toggle" onClick={() => setIsDark(!isDark)} title="toggle theme">
        {isDark ? '☀️' : '🌙'}
      </button>

      <header className="hero">
        <div className="hero__eyebrow">SolveAI Studio v2 · hybrid solver</div>
        <h1>Sketch math. Get instant reasoning.</h1>
        <p className="hero__lede">
          Draw or type. Simple math solves <b>locally (free, instant)</b>; diagrams fall back to Gemini.
          Live mode, variable memory, steps, and analytics included.
        </p>
        <div className="hero__meta">
          <span className="pill pill--accent">Local-first · free-tier safe</span>
          <span className="pill">Steps + confidence</span>
          <span className="pill">History + CSV</span>
        </div>
      </header>

      <main className="layout">
        <section className="panel panel--primary">
          <div className="panel__head"><h2 className="panel__title">Drawing canvas</h2></div>
          <DrawingCanvas onSolved={() => setRefreshKey((k) => k + 1)} />
        </section>
        <section className="panel">
          <div className="panel__head"><h2 className="panel__title">Analytics — for your Data/AI story</h2></div>
          <Dashboard refreshKey={refreshKey} />
        </section>
      </main>
    </div>
  );
}

export default App;
