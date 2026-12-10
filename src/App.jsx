import { useEffect, useMemo, useState } from "react";
import "./App.css";

const DEFAULT_SETTINGS = {
  firstLimit: 500000,
  firstRate: 10,
  nextRate: 7,
  step: 10000,
  bonuses: [
    { id: "1", label: "1位", minPoints: 150000, seeds: 300 },
    { id: "2-5", label: "2位〜5位", minPoints: 100000, seeds: 150 },
    { id: "6-10", label: "6位〜10位", minPoints: 50000, seeds: 50 },
    { id: "11-30", label: "11位〜30位", minPoints: 10000, seeds: 10 },
  ],
};

const STORAGE = {
  settings: "avvy-seed-settings-v1",
  history: "avvy-seed-history-v1",
  rewards: "avvy-seed-rewards-v1",
};

function readStorage(key, fallback) {
  try {
    const value = localStorage.getItem(key);
    return value ? JSON.parse(value) : fallback;
  } catch {
    return fallback;
  }
}

function pointSeeds(points, settings) {
  const p = Math.max(0, Number(points) || 0);
  const step = Math.max(1, Number(settings.step) || 10000);
  const firstLimit = Math.max(0, Number(settings.firstLimit) || 0);
  const firstSteps = Math.floor(Math.min(p, firstLimit) / step);
  const extraSteps = Math.floor(Math.max(0, p - firstLimit) / step);
  return firstSteps * Number(settings.firstRate) + extraSteps * Number(settings.nextRate);
}

function getBonus(rankId, points, settings) {
  if (!rankId || rankId === "none") return 0;
  const rule = settings.bonuses.find((item) => item.id === rankId);
  return rule && Number(points) >= Number(rule.minPoints) ? Number(rule.seeds) : 0;
}

function formatNumber(value) {
  return new Intl.NumberFormat("ja-JP").format(Number(value) || 0);
}

function App() {
  const [settings, setSettings] = useState(() => readStorage(STORAGE.settings, DEFAULT_SETTINGS));
  const [history, setHistory] = useState(() => readStorage(STORAGE.history, []));
  const [rewards, setRewards] = useState(() => readStorage(STORAGE.rewards, []));
  const [tab, setTab] = useState("calculator");
  const [points, setPoints] = useState("");
  const [rank, setRank] = useState("none");
  const [target, setTarget] = useState("500");
  const [notice, setNotice] = useState("");

  useEffect(() => localStorage.setItem(STORAGE.settings, JSON.stringify(settings)), [settings]);
  useEffect(() => localStorage.setItem(STORAGE.history, JSON.stringify(history)), [history]);
  useEffect(() => localStorage.setItem(STORAGE.rewards, JSON.stringify(rewards)), [rewards]);

  const calculation = useMemo(() => {
    const p = Number(points);
    if (points === "" || !Number.isFinite(p) || p < 0) return null;
    const base = pointSeeds(p, settings);
    const bonus = getBonus(rank, p, settings);
    return { points: p, base, bonus, total: base + bonus };
  }, [points, rank, settings]);

  const reverseResults = useMemo(() => {
    const desired = Number(target);
    if (!target || !Number.isFinite(desired) || desired <= 0) return [];
    const scenarios = [
      { id: "none", label: "順位ボーナスなし", minPoints: 0, seeds: 0 },
      ...settings.bonuses,
    ];
    return scenarios.map((scenario) => {
      let p = Math.max(Number(settings.step), Number(scenario.minPoints) || 0);
      const step = Math.max(1, Number(settings.step) || 10000);
      p = Math.ceil(p / step) * step;
      let base = pointSeeds(p, settings);
      let bonus = scenario.seeds;
      let guard = 0;
      while (base + bonus < desired && guard < 100000) {
        p += step;
        base = pointSeeds(p, settings);
        guard += 1;
      }
      return {
        id: scenario.id,
        label: scenario.label,
        points: p,
        base,
        bonus,
        total: base + bonus,
      };
    }).filter((item) => item.total >= desired)
      .sort((a, b) => a.points - b.points || a.total - b.total);
  }, [target, settings]);

  function saveCalculation() {
    if (!calculation) return;
    const entry = {
      id: `${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
      date: new Date().toLocaleString("ja-JP"),
      points: calculation.points,
      rank: rank === "none" ? "なし" : settings.bonuses.find((b) => b.id === rank)?.label || "なし",
      base: calculation.base,
      bonus: calculation.bonus,
      total: calculation.total,
    };
    setHistory((current) => [entry, ...current]);
    setNotice("計算結果を履歴に保存しました");
    window.setTimeout(() => setNotice(""), 2500);
  }

  function resetCalculator() {
    setPoints("");
    setRank("none");
  }

  function updateBonus(id, field, value) {
    setSettings((current) => ({
      ...current,
      bonuses: current.bonuses.map((item) =>
        item.id === id ? { ...item, [field]: field === "label" ? value : Number(value) } : item
      ),
    }));
  }

  function addReward() {
    setRewards((current) => [...current, {
      id: `${Date.now()}`,
      name: "新しい特典",
      cost: 0,
      description: "",
    }]);
  }

  function updateReward(id, field, value) {
    setRewards((current) => current.map((item) => item.id === id ? { ...item, [field]: field === "cost" ? Number(value) : value } : item));
  }

  function removeReward(id) {
    setRewards((current) => current.filter((item) => item.id !== id));
  }

  return (
    <main className="app-shell">
      <header className="topbar">
        <div className="brand">
          <div className="brand-mark">A</div>
          <div><strong>AVVY SEED CUP</strong><span>SEED CALCULATOR</span></div>
        </div>
        <span className="top-caption">シード計算ツール</span>
      </header>

      <section className="hero">
        <div className="hero-kicker">AVVY SEED CUP</div>
        <h1>シード計算ツール</h1>
        <p>獲得ポイントと順位から、もらえるシードを簡単に計算。</p>
      </section>

      <nav className="tabs" aria-label="メインメニュー">
        <button className={tab === "calculator" ? "active" : ""} onClick={() => setTab("calculator")}>シード計算</button>
        <button className={tab === "reverse" ? "active" : ""} onClick={() => setTab("reverse")}>逆算する</button>
        <button className={tab === "history" ? "active" : ""} onClick={() => setTab("history")}>計算履歴</button>
        <button className={tab === "manage" ? "active" : ""} onClick={() => setTab("manage")}>管理</button>
      </nav>

      {notice && <div className="notice" role="status">{notice}</div>}

      {tab === "calculator" && (
        <section className="panel">
          <div className="section-heading"><div><span className="eyebrow">CALCULATOR</span><h2>シードを計算</h2></div><button className="text-button" onClick={resetCalculator}>入力をリセット ↺</button></div>
          <label className="field-label" htmlFor="points">獲得ポイント</label>
          <div className="input-wrap"><input id="points" inputMode="numeric" type="number" min="0" step="10000" placeholder="例：350000" value={points} onChange={(e) => setPoints(e.target.value)} /><span>ポイント</span></div>
          <p className="helper">1万ポイント未満の端数は計算対象外です。</p>
          <label className="field-label" htmlFor="rank">順位ボーナス</label>
          <select id="rank" value={rank} onChange={(e) => setRank(e.target.value)}>
            <option value="none">順位ボーナスなし</option>
            {settings.bonuses.map((item) => <option key={item.id} value={item.id}>{item.label}</option>)}
          </select>
          <div className="result-card">
            <span className="result-label">獲得シード合計</span>
            <div className="result-number">{calculation ? formatNumber(calculation.total) : "—"}<small> SEED</small></div>
            {calculation ? (
              <div className="breakdown">
                <div><span>ポイント分</span><strong>{formatNumber(calculation.base)} シード</strong></div>
                <div><span>順位ボーナス</span><strong>＋{formatNumber(calculation.bonus)} シード</strong></div>
              </div>
            ) : <p className="result-hint">ポイントを入力すると計算結果が表示されます</p>}
          </div>
          <button className="primary-button" disabled={!calculation} onClick={saveCalculation}>この計算を保存</button>
        </section>
      )}

      {tab === "reverse" && (
        <section className="panel">
          <div className="section-heading"><div><span className="eyebrow">REVERSE CALCULATOR</span><h2>欲しいシードから逆算</h2></div></div>
          <label className="field-label" htmlFor="target">欲しいシード数</label>
          <div className="input-wrap"><input id="target" inputMode="numeric" type="number" min="1" placeholder="例：500" value={target} onChange={(e) => setTarget(e.target.value)} /><span>シード</span></div>
          <p className="helper">順位ボーナスなし・各順位ボーナスの全パターンを比較します。</p>
          <div className="reverse-list">
            {reverseResults.map((item) => (
              <article className="reverse-card" key={item.id}>
                <div className="reverse-card-head"><strong>{item.label}</strong><span>{formatNumber(item.total)} シード</span></div>
                <div className="reverse-points">{formatNumber(item.points)}<small> ポイント</small></div>
                <div className="mini-breakdown"><span>ポイント分 {formatNumber(item.base)}</span><span>ボーナス ＋{formatNumber(item.bonus)}</span></div>
                {item.total > Number(target) && <p className="helper">設定ルール上、目標を超えるシード数になります。</p>}
              </article>
            ))}
          </div>
        </section>
      )}

      {tab === "history" && (
        <section className="panel">
          <div className="section-heading"><div><span className="eyebrow">SAVED RECORDS</span><h2>計算履歴</h2></div><button className="text-button danger-text" onClick={() => { if (window.confirm("履歴をすべて削除しますか？")) setHistory([]); }}>履歴を全削除</button></div>
          {history.length === 0 ? <div className="empty-state">保存された計算はまだありません。</div> : (
            <div className="history-list">{history.map((item) => (
              <article className="history-item" key={item.id}>
                <div><span className="history-date">{item.date}</span><strong>{formatNumber(item.points)} pt · {item.rank}</strong></div>
                <div className="history-total">{formatNumber(item.total)} <small>SEED</small></div>
                <div className="history-detail">ポイント分 {formatNumber(item.base)} ＋ ボーナス {formatNumber(item.bonus)}</div>
              </article>
            ))}</div>
          )}
          <p className="helper">履歴はこのブラウザ内に保存されます。同じ端末・ブラウザで利用してください。</p>
        </section>
      )}

      {tab === "manage" && (
        <section className="panel">
          <div className="section-heading"><div><span className="eyebrow">ADMIN SETTINGS</span><h2>計算ルール・特典の管理</h2></div></div>
          <div className="admin-note">ここで変更した内容は、このブラウザに自動保存されます。</div>
          <h3 className="subheading">ポイント計算ルール</h3>
          <div className="settings-grid">
            <label>区切りポイント<input type="number" min="1" value={settings.step} onChange={(e) => setSettings({ ...settings, step: Number(e.target.value) })} /></label>
            <label>第1段階の上限<input type="number" min="0" value={settings.firstLimit} onChange={(e) => setSettings({ ...settings, firstLimit: Number(e.target.value) })} /></label>
            <label>上限まで（区切りごと）のシード<input type="number" min="0" value={settings.firstRate} onChange={(e) => setSettings({ ...settings, firstRate: Number(e.target.value) })} /></label>
            <label>上限超過後（区切りごと）のシード<input type="number" min="0" value={settings.nextRate} onChange={(e) => setSettings({ ...settings, nextRate: Number(e.target.value) })} /></label>
          </div>
          <h3 className="subheading">順位ボーナス</h3>
          <div className="bonus-editor">{settings.bonuses.map((item) => (
            <div className="bonus-row" key={item.id}>
              <label>順位<input value={item.label} onChange={(e) => updateBonus(item.id, "label", e.target.value)} /></label>
              <label>必要ポイント<input type="number" min="0" value={item.minPoints} onChange={(e) => updateBonus(item.id, "minPoints", e.target.value)} /></label>
              <label>ボーナスシード<input type="number" min="0" value={item.seeds} onChange={(e) => updateBonus(item.id, "seeds", e.target.value)} /></label>
            </div>
          ))}</div>
          <h3 className="subheading">交換特典</h3>
          <p className="helper">特典名・交換に必要なシード数・説明を登録できます。</p>
          {rewards.map((item) => (
            <div className="reward-row" key={item.id}>
              <label>特典名<input value={item.name} onChange={(e) => updateReward(item.id, "name", e.target.value)} /></label>
              <label>必要シード<input type="number" min="0" value={item.cost} onChange={(e) => updateReward(item.id, "cost", e.target.value)} /></label>
              <label className="reward-description">説明<input value={item.description} onChange={(e) => updateReward(item.id, "description", e.target.value)} /></label>
              <button className="remove-button" onClick={() => removeReward(item.id)} aria-label={`${item.name}を削除`}>削除</button>
            </div>
          ))}
          <button className="secondary-button" onClick={addReward}>＋ 特典を追加</button>
          {rewards.length > 0 && <div className="reward-preview"><h4>登録済み特典</h4>{rewards.map((item) => <div key={item.id}><strong>{item.name}</strong><span>{formatNumber(item.cost)} シード</span>{item.description && <p>{item.description}</p>}</div>)}</div>}
          <div className="admin-warning">注意：現在の管理機能はブラウザ内保存です。別の人との共有・引き継ぎには、後からデータベースと管理者ログインを追加する必要があります。</div>
        </section>
      )}

      <footer className="footer"><span>AVVY SEED CUP · FAN-MADE TOOL</span><span>計算ルールは管理画面から変更できます</span></footer>
    </main>
  );
}

export default App;
