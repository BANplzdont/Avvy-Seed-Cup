import { useEffect, useMemo, useRef, useState } from "react";
import "./App.css";
import { supabase } from "./supabase";

const HISTORY_KEY = "avvy-seed-history-v1";
const INPUT_KEY = "avvy-seed-input-v1";
const MAX_POINTS = 1000000000;
const MAX_RANK = 1000000000;
const LEGACY_MAX_RANK = new Map([["1", 1], ["2-5", 5], ["6-10", 10], ["11-30", 30]]);
const MAX_SEEDS = 1000000000000000;
const isInt = (n, min, max) => Number.isSafeInteger(n) && n >= min && n <= max;

// Older settings have IDs for the original rank ranges, but no numeric cutoff.
function normalizeSettings(settings) {
  if (!settings || !Array.isArray(settings.bonuses)) return settings;
  const bonuses = settings.bonuses.map(b => b && typeof b === "object"
    ? { ...b, maxRank: b.maxRank ?? LEGACY_MAX_RANK.get(b.id) }
    : b);
  if (bonuses.some(b => !b || !isInt(b.maxRank, 1, MAX_RANK))) return { ...settings, bonuses };
  bonuses.sort((a, b) => a.maxRank - b.maxRank);
  let previous = 0;
  const labeled = bonuses.map(b => {
    const first = previous + 1;
    previous = b.maxRank;
    return { ...b, label: first === b.maxRank ? b.maxRank + "位" : first + "位〜" + b.maxRank + "位" };
  });
  return { ...settings, bonuses: labeled };
}

function validateData(settings, rewards) {
  if (!settings || !isInt(settings.step, 1, MAX_POINTS) ||
      !isInt(settings.firstLimit, 0, MAX_POINTS) ||
      settings.firstLimit % settings.step !== 0 ||
      !isInt(settings.firstRate, 0, 1000000) ||
      !isInt(settings.nextRate, 0, 1000000)) {
    return "ポイント設定を確認してください（上限は区切りポイントの整数倍、付与数は0〜100万の整数）。";
  }
  if (!Array.isArray(settings.bonuses) || settings.bonuses.some(b =>
    !b || typeof b.id !== "string" || b.id === "none" ||
    !isInt(b.maxRank, 1, MAX_RANK) ||
    !isInt(b.minPoints, 0, MAX_POINTS) || !isInt(b.seeds, 0, 1000000)) ||
    new Set(settings.bonuses.map(b => b.id)).size !== settings.bonuses.length ||
    new Set(settings.bonuses.map(b => b.maxRank)).size !== settings.bonuses.length) {
    return "順位ボーナスの対象順位（1以上、重複不可）・必要ポイント・シード数を確認してください。";
  }
  if (!Array.isArray(rewards) || rewards.some(r =>
    !r || typeof r.id !== "string" || typeof r.name !== "string" ||
    !r.name.trim() || !isInt(r.cost, 0, MAX_SEEDS) ||
    typeof r.description !== "string") ||
    new Set(rewards.map(r => r.id)).size !== rewards.length) {
    return "交換特典の名前・必要シード数・説明を確認してください。";
  }
  return "";
}

async function fetchAppData() {
  const { data, error } = await supabase.from("app_data")
    .select("settings,rewards,updated_at").eq("id", "main").single();
  if (error) throw error;
  const settings = normalizeSettings(data.settings);
  const invalid = validateData(settings, data.rewards);
  if (invalid) throw new Error(invalid);
  return { ...data, settings };
}

function reverseFor(target, settings, scenario) {
  // The same fallback logic as forward calculation is monotone with points.
  const totalAt = p => pointSeeds(p, settings) + getBonus(scenario.id, p, settings);
  let lo = 0;
  let hi = MAX_POINTS;
  if (totalAt(hi) < target) return { ...scenario, points: null };
  while (lo < hi) {
    const mid = lo + Math.floor((hi - lo) / 2);
    if (totalAt(mid) >= target) hi = mid;
    else lo = mid + 1;
  }
  const base = pointSeeds(lo, settings);
  const bonus = getBonus(scenario.id, lo, settings);
  return { ...scenario, points: lo, base, bonus, total: base + bonus };
}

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
  const rankGroup = settings.bonuses.find(item => item.id === rankId);
  if (!rankGroup) return 0;
  return settings.bonuses.reduce((best, rule) =>
    rankGroup.maxRank <= rule.maxRank && Number(points) >= rule.minPoints
      ? Math.max(best, rule.seeds) : best, 0);
}

function formatNumber(value) {
  return new Intl.NumberFormat("ja-JP").format(Number(value) || 0);
}

function App() {
  const [shared, setShared] = useState(null);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState("");
  const [session, setSession] = useState(null);
  const [authReady, setAuthReady] = useState(false);
  const [recovering, setRecovering] = useState(false);
  const [membership, setMembership] = useState(null);
  const [authError, setAuthError] = useState("");
  const [saving, setSaving] = useState(false);
  const saveLock = useRef(false);
  const [signingOut, setSigningOut] = useState(false);
  const [tab, setTab] = useState("calculator");
  const [points, setPoints] = useState(() => readStorage(INPUT_KEY, {})?.points ?? "");
  const [rank, setRank] = useState(() => readStorage(INPUT_KEY, {})?.rank ?? "none");
  const [target, setTarget] = useState(() => readStorage(INPUT_KEY, {})?.target ?? "500");
  const [notice, setNotice] = useState("");
  const [sort, setSort] = useState("points");
  const [version, setVersion] = useState(0);
  const userId = session?.user?.id;
  const isAdmin = !!userId && membership?.id === userId && membership.allowed;
  const settings = shared?.settings;
  const rewards = shared?.rewards ?? [];
  const selectedRank = settings?.bonuses.some(b => b.id === rank) ? rank : "none";

  useEffect(() => {
    let active = true;
    fetchAppData().then(data => {
      if (active) { setShared(data); setLoadError(""); }
    }).catch(error => {
      if (active) setLoadError(error.message || "通信に失敗しました。");
    }).finally(() => { if (active) setLoading(false); });
    return () => { active = false; };
  }, [version]);

  useEffect(() => {
    const { data: { subscription } } = supabase.auth.onAuthStateChange((event, nextSession) => {
      if (event === "PASSWORD_RECOVERY") { setRecovering(true); setTab("account"); }
      if (event === "SIGNED_OUT") { setRecovering(false); setMembership(null); setNotice(""); }
      setSession(nextSession);
      setAuthReady(true);
    });
    return () => subscription.unsubscribe();
  }, []);

  useEffect(() => {
    let active = true;
    if (userId) {
      supabase.from("admin_users").select("user_id").eq("user_id", userId).maybeSingle()
        .then(({ data, error }) => {
          if (!active) return;
          setMembership({ id: userId, allowed: !error && !!data });
          setAuthError(error ? "管理者権限を確認できません: " + error.message : "");
        }).catch(() => {
          if (active) {
            setMembership({ id: userId, allowed: false });
            setAuthError("管理者権限を確認できません。");
          }
        });
    }
    return () => { active = false; };
  }, [userId]);

  useEffect(() => {
    try { localStorage.setItem(INPUT_KEY, JSON.stringify({ points, rank, target })); } catch { /* unavailable */ }
  }, [points, rank, target]);

  const calculation = useMemo(() => {
    const p = Number(points);
    if (!settings || points === "" || !isInt(p, 0, MAX_POINTS)) return null;
    const base = pointSeeds(p, settings);
    const bonus = getBonus(selectedRank, p, settings);
    return { points: p, base, bonus, total: base + bonus };
  }, [points, selectedRank, settings]);

  const reverseResults = useMemo(() => {
    const desired = Number(target);
    if (!settings || !target || !isInt(desired, 1, MAX_SEEDS)) return [];
    const scenarios = [
      { id: "none", label: "順位ボーナスなし", minPoints: 0, seeds: 0 },
      ...settings.bonuses,
    ];
    const results = scenarios.map(scenario => reverseFor(desired, settings, scenario));
    return sort === "points" ? results.sort((a, b) =>
      (a.points ?? Infinity) - (b.points ?? Infinity) ||
      (a.total ?? Infinity) - (b.total ?? Infinity)) : results;
  }, [target, settings, sort]);

  function retry() {
    setLoading(true);
    setLoadError("");
    setVersion(v => v + 1);
  }

  async function signOut() {
    if (signingOut) return;
    setSigningOut(true);
    setAuthError("");
    try {
      const { error } = await supabase.auth.signOut({ scope: "local" });
      if (error) throw error;
      setMembership(null);
      setSession(null);
      setRecovering(false);
      setNotice("");
      setTab("calculator");
    } catch {
      setNotice("ログアウトできませんでした。通信状態を確認してください。");
    } finally {
      setSigningOut(false);
    }
  }

  async function saveCalculation() {
    if (!calculation || !authReady || saveLock.current) return;
    if (!userId) { setTab("account"); return; }
    if (recovering) { setTab("account"); return; }
    saveLock.current = true;
    setSaving(true);
    setNotice("");
    const entry = {
      user_id: userId,
      points: calculation.points,
      rank_label: selectedRank === "none" ? "順位ボーナスなし" :
        settings.bonuses.find(b => b.id === selectedRank)?.label || "順位ボーナスなし",
      base_seeds: calculation.base,
      bonus_seeds: calculation.bonus,
    };
    try {
      const { error } = await supabase.from("calculation_history").insert(entry);
      if (error) throw error;
      setNotice("計算結果をアカウントに保存しました。");
    } catch (error) {
      setNotice("履歴を保存できませんでした: " + (error.message || "通信エラー"));
    } finally {
      saveLock.current = false;
      setSaving(false);
    }
  }

  function resetCalculator() {
    setPoints("");
    setRank("none");
  }

  return (
    <main className="app-shell">
      <header className="topbar">
        <div className="brand">
          <div className="brand-mark">A</div>
          <div><strong>AVVY SEED CUP</strong><span>SEED CALCULATOR</span></div>
        </div>
        <button className="text-button" onClick={() => setTab("account")}>
          {!authReady ? "アカウント" : userId ? "マイアカウント" : "ログイン・登録"}
        </button>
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
        <button className={tab === "rewards" ? "active" : ""} onClick={() => setTab("rewards")}>交換特典</button>
      </nav>

      {notice && <div className="notice" role="status">{notice} <button className="text-button" onClick={() => setNotice("")} aria-label="通知を閉じる">×</button></div>}

      {["calculator", "reverse", "rewards"].includes(tab) && (loading || loadError) && (
        <section className="panel" role="status">
          {loading ? "計算ルールを読み込み中…" : <>
            <p>共有設定を読み込めませんでした。再読み込みしてください。</p>
            <p className="helper">{loadError}</p>
            <button className="primary-button" onClick={retry}>再読み込み</button>
          </>}
        </section>
      )}
      {tab === "calculator" && settings && !loading && !loadError && (
        <section className="panel">
          <div className="section-heading"><div><span className="eyebrow">CALCULATOR</span><h2>シードを計算</h2></div><button className="text-button" onClick={resetCalculator}>入力をリセット ↺</button></div>
          <label className="field-label" htmlFor="points">獲得ポイント</label>
          <div className="input-wrap"><input id="points" inputMode="numeric" type="number" min="0" max={MAX_POINTS} step="1" placeholder="例：350000" value={points} onChange={(e) => setPoints(e.target.value)} /><span>ポイント</span></div>
          <p className="helper">{formatNumber(settings.step)}ポイント単位で計算します（最大10億ポイント）。</p>
          {points !== "" && !calculation && <p role="alert">0〜10億の整数を入力してください。</p>}
          <label className="field-label" htmlFor="rank">獲得順位</label>
          <select id="rank" value={selectedRank} onChange={(e) => setRank(e.target.value)}>
            <option value="none">順位ボーナスなし</option>
            {settings.bonuses.map((item) => <option key={item.id} value={item.id}>{item.label}</option>)}
          </select>
          <p className="helper">条件を満たす順位ボーナスのうち、最大の1つを適用します。</p>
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
          <button className="primary-button" disabled={!calculation || !authReady || saving}
            onClick={saveCalculation}>{saving ? "保存中…" : userId ? "この計算を保存" : "ログインして計算を保存"}</button>
        </section>
      )}

      {tab === "reverse" && settings && !loading && !loadError && (
        <section className="panel">
          <div className="section-heading"><div><span className="eyebrow">REVERSE CALCULATOR</span><h2>欲しいシードから逆算</h2></div><button className="text-button" onClick={() => setTarget("")}>入力をリセット ↺</button></div>
          <label className="field-label" htmlFor="target">欲しいシード数</label>
          <div className="input-wrap"><input id="target" inputMode="numeric" type="number" min="1" max={MAX_SEEDS} step="1" placeholder="例：500" value={target} onChange={(e) => setTarget(e.target.value)} /><span>シード</span></div>
          <p className="helper">順位ボーナスなし・各順位区分の最小必要ポイントを比較します。下位条件のボーナスも適用します。</p>
          {target !== "" && !isInt(Number(target), 1, MAX_SEEDS) && <p role="alert">1以上の整数を入力してください。</p>}
          <label className="field-label" htmlFor="sort">表示順</label>
          <select id="sort" value={sort} onChange={e => setSort(e.target.value)}>
            <option value="points">必要ポイントが少ない順</option>
            <option value="rank">順位区分順</option>
          </select>
          <div className="reverse-list">
            {reverseResults.map((item) => (
              <article className="reverse-card" key={item.id}>
                <div className="reverse-card-head"><strong>{item.label}</strong><span>{item.points === null ? "達成不可" : formatNumber(item.total) + " シード"}</span></div>
                {item.points === null ? <p className="helper">現在の設定・上限内では達成できません。</p> : <>
                <div className="reverse-points">{formatNumber(item.points)}<small> ポイント</small></div>
                <div className="mini-breakdown"><span>ポイント分 {formatNumber(item.base)}</span><span>ボーナス ＋{formatNumber(item.bonus)}</span></div>
                {item.total > Number(target) && <p className="helper">設定ルール上、目標を超えるシード数になります。</p>}
                </>}
              </article>
            ))}
          </div>
        </section>
      )}

      {tab === "history" && (
        !authReady ? <section className="panel">ログイン状態を確認しています…</section> :
        !userId ? <section className="panel">
          <div className="section-heading"><h2>計算履歴</h2></div>
          <div className="empty-state">ログインすると、自分の計算履歴を保存・閲覧できます。</div>
          <button className="primary-button" style={{marginTop:16}} onClick={() => setTab("account")}>ログイン・新規登録</button>
        </section> :
        recovering ? <section className="panel">
          <p>パスワードの設定を完了してください。</p>
          <button className="primary-button" onClick={() => setTab("account")}>パスワード設定へ</button>
        </section> :
        <HistoryPanel key={userId} userId={userId} />
      )}

      {tab === "account" && (
        !authReady ? <section className="panel">ログイン状態を確認しています…</section> :
        !userId ? <Login /> :
        recovering ? <PasswordSetup onDone={() => setRecovering(false)} onCancel={signOut} /> :
        <section className="panel">
          <div className="section-heading"><h2>マイアカウント</h2></div>
          <div className="admin-note" style={{overflowWrap:"anywhere"}}>
            <strong>{session.user.email}</strong>
            <p>{membership?.id !== userId ? "権限を確認しています…" : isAdmin ? "管理者" : "一般会員"}</p>
          </div>
          {authError && <p className="helper" role="status">{authError}</p>}
          <button className="primary-button" style={{marginTop:16}} onClick={() => setTab("calculator")}>計算画面へ</button>
          <button className="secondary-button" onClick={() => setTab("history")}>計算履歴を見る</button>{" "}
          {isAdmin && <button className="secondary-button" onClick={() => setTab("manage")}>管理画面</button>}{" "}
          <button className="secondary-button" disabled={signingOut} onClick={signOut}>{signingOut ? "ログアウト中…" : "ログアウト"}</button>
        </section>
      )}

      {tab === "rewards" && shared && !loading && !loadError && (
        <section className="panel">
          <div className="section-heading"><h2>シード交換特典</h2></div>
          {rewards.length === 0 ? <div className="empty-state">登録された交換特典はまだありません。</div> :
            <div className="reward-preview">{rewards.map(item => (
              <div key={item.id}><strong>{item.name}</strong><span>{formatNumber(item.cost)} シード</span>
                {item.description && <p>{item.description}</p>}
              </div>
            ))}</div>}
        </section>
      )}

      {tab === "manage" && (
        !authReady ? <section className="panel">ログイン状態を確認しています…</section> :
        !session ? <section className="panel"><p>管理者としてログインしてください。</p><button className="primary-button" onClick={() => setTab("account")}>ログインへ</button></section> :
        membership?.id !== userId ? <section className="panel">管理者権限を確認しています…</section> :
        !isAdmin ? <section className="panel">
          <p>{authError || "このアカウントには管理者権限がありません。"}</p>
          <button className="secondary-button" onClick={signOut}>ログアウト</button>
        </section> :
        recovering ? <section className="panel"><p>パスワードの設定を完了してください。</p><button className="primary-button" onClick={() => setTab("account")}>パスワード設定へ</button></section> :
        loading || loadError || !shared ? <section className="panel">
          <p>{loading ? "設定を読み込み中…" : "共有設定を読み込めません: " + loadError}</p>
          {!loading && <button className="secondary-button" onClick={retry}>再読み込み</button>}
          <button className="secondary-button" onClick={signOut}>ログアウト</button>
        </section> :
        <AdminEditor key={userId + shared.updated_at} initial={shared} onSaved={data => setShared(data)} onSignOut={signOut} authError={authError} />
      )}

      <footer className="footer"><span>AVVY SEED CUP · FAN-MADE TOOL</span>{isAdmin && !recovering && <button className="text-button" onClick={() => setTab("manage")}>管理画面</button>}</footer>
    </main>
  );
}

function numberInput(value) { return value === "" ? "" : Number(value); }

function authMessage(error, kind) {
  const code = error?.code;
  if (code === "email_not_confirmed") return "確認メールのリンクを開いてからログインしてください。";
  if (code === "signup_disabled") return "現在、新規登録は受け付けていません。";
  if (code === "over_email_send_rate_limit" || code === "over_request_rate_limit" || error?.status === 429)
    return "しばらく時間をおいてから再試行してください。メール送信回数の制限に達している可能性があります。";
  if (code === "email_address_not_authorized") return "この宛先へ確認メールを送れません。サイト管理者にお問い合わせください。";
  if (code === "weak_password") return "より強いパスワードを設定してください。";
  if (kind === "login") return "ログインできませんでした。メールアドレスとパスワードを確認してください。";
  if (kind === "signup") return "登録を完了できませんでした。メールアドレス・パスワード・メール送信設定を確認してください。";
  return "メールを送信できませんでした。時間をおいて再試行してください。";
}

function Login() {
  const [mode, setMode] = useState("login");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [confirmation, setConfirmation] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [message, setMessage] = useState("");

  function changeMode(next) {
    setMode(next); setError(""); setMessage(""); setPassword(""); setConfirmation("");
  }

  async function submit(event) {
    event.preventDefault();
    if (busy) return;
    if (mode === "signup" && (password.length < 12 || password !== confirmation)) {
      setError("12文字以上のパスワードを確認欄にも同じように入力してください。"); return;
    }
    setBusy(true); setError(""); setMessage("");
    try {
      if (mode === "signup") {
        const { data, error } = await supabase.auth.signUp({
          email: email.trim(), password,
          options: { emailRedirectTo: window.location.origin + "/" },
        });
        if (error) throw error;
        if (!data.session) {
          changeMode("login");
          setMessage("確認メールが届いたらリンクを開いて登録を完了し、ログインしてください。");
        }
      } else {
        const { error } = await supabase.auth.signInWithPassword({email: email.trim(), password});
        if (error) throw error;
      }
    } catch (error) { setError(authMessage(error, mode)); }
    finally { setBusy(false); setPassword(""); setConfirmation(""); }
  }

  async function sendEmail(kind) {
    if (busy) return;
    if (!email.trim()) { setError("メールアドレスを入力してください。"); return; }
    setBusy(true); setError(""); setMessage("");
    try {
      const redirectTo = window.location.origin + "/";
      const { error } = kind === "reset"
        ? await supabase.auth.resetPasswordForEmail(email.trim(), { redirectTo })
        : await supabase.auth.resend({ type:"signup", email:email.trim(), options:{emailRedirectTo:redirectTo} });
      if (error) throw error;
      setMessage(kind === "reset" ?
        "再設定メールが届いたら、リンクを開いてください。" :
        "確認メールが届いたら、リンクを開いてください。");
    } catch (error) { setError(authMessage(error, "email")); }
    finally { setBusy(false); }
  }

  return <section className="panel">
    <div className="section-heading"><h2>{mode === "signup" ? "新規会員登録" : "ログイン"}</h2></div>
    <div style={{display:"flex",gap:8,marginBottom:18}}>
      <button className={mode === "login" ? "secondary-button" : "text-button"} style={{marginTop:0,flex:1}} disabled={busy} onClick={() => changeMode("login")}>ログイン</button>
      <button className={mode === "signup" ? "secondary-button" : "text-button"} style={{marginTop:0,flex:1}} disabled={busy} onClick={() => changeMode("signup")}>新規登録</button>
    </div>
    <p className="helper">ログインすると計算履歴をアカウントに保存できます。計算だけなら登録は不要です。</p>
    <form onSubmit={submit}>
      <label className="field-label" htmlFor="account-email">メールアドレス</label>
      <div className="input-wrap"><input id="account-email" type="email" value={email} required autoComplete="username" onChange={e => setEmail(e.target.value)} /></div>
      <label className="field-label" htmlFor="account-password">パスワード{mode === "signup" ? "（12文字以上）" : ""}</label>
      <div className="input-wrap"><input id="account-password" type="password" value={password} required minLength={mode === "signup" ? 12 : undefined} autoComplete={mode === "signup" ? "new-password" : "current-password"} onChange={e => setPassword(e.target.value)} /></div>
      {mode === "signup" && <>
        <label className="field-label" htmlFor="account-confirm">確認用パスワード</label>
        <div className="input-wrap"><input id="account-confirm" type="password" value={confirmation} required autoComplete="new-password" onChange={e => setConfirmation(e.target.value)} /></div>
        <p className="helper">登録したメールアドレスと計算履歴はアカウントの認証・履歴管理に利用します。</p>
      </>}
      {error && <p role="alert">{error}</p>}
      {message && <p role="status">{message}</p>}
      <button className="primary-button" type="submit" style={{marginTop:18}} disabled={busy}>{busy ? "確認中…" : mode === "signup" ? "確認メールを送って登録" : "ログイン"}</button>
    </form>
    {mode === "login" && <div style={{display:"flex",flexWrap:"wrap",gap:8,marginTop:12}}>
      <button className="text-button" disabled={busy} onClick={() => sendEmail("reset")}>パスワード設定・再設定</button>
      <button className="text-button" disabled={busy} onClick={() => sendEmail("confirm")}>確認メールを再送</button>
    </div>}
  </section>;
}

function HistoryPanel({userId}) {
  const PAGE_SIZE = 20;
  const [page, setPage] = useState(0);
  const [version, setVersion] = useState(0);
  const [rows, setRows] = useState([]);
  const [hasMore, setHasMore] = useState(false);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [message, setMessage] = useState("");
  const legacy = readStorage(HISTORY_KEY, []);
  const hasLegacy = Array.isArray(legacy) && legacy.length > 0;

  useEffect(() => {
    let active = true;
    const first = page * PAGE_SIZE;
    supabase.from("calculation_history")
      .select("id,points,rank_label,base_seeds,bonus_seeds,total_seeds,created_at")
      .eq("user_id",userId)
      .order("created_at",{ascending:false}).order("id",{ascending:false})
      .range(first,first+PAGE_SIZE)
      .then(({data,error}) => {
        if (!active) return;
        if (error) throw error;
        setRows(data.slice(0,PAGE_SIZE));
        setHasMore(data.length > PAGE_SIZE);
        setError("");
      }).catch(error => {
        if (active) {setError("履歴を読み込めませんでした: " + (error.message || "通信エラー")); setRows([]);setHasMore(false);}
      }).finally(() => { if (active) setLoading(false); });
    return () => { active = false; };
  }, [userId,page,version]);

  function refresh(nextPage=page) {
    setLoading(true); setError(""); setPage(nextPage); setVersion(v=>v+1);
  }

  async function remove(id=null) {
    if (busy || loading) return;
    if (!window.confirm(id ? "この計算履歴を削除しますか？" :
      "このアカウントの履歴をすべて削除しますか？ 他の端末からも消えます。")) return;
    setBusy(true); setMessage(""); setError("");
    try {
      let query = supabase.from("calculation_history").delete().eq("user_id",userId);
      if (id) query = query.eq("id",id);
      const {error} = await query;
      if (error) throw error;
      setMessage("削除処理が完了しました。");
      refresh(0);
    } catch(error) {setMessage("削除できませんでした: " + (error.message || "通信エラー"));}
    finally {setBusy(false);}
  }

  return <section className="panel">
    <div className="section-heading">
      <div><span className="eyebrow">SAVED RECORDS</span><h2>計算履歴</h2></div>
      <button className="text-button" disabled={busy || loading} onClick={() => refresh(0)}>再読み込み</button>
    </div>
    {message && <p role="status">{message}</p>}
    {loading ? <div className="empty-state">履歴を読み込み中…</div> :
      error ? <div role="alert"><p>{error}</p><button className="secondary-button" onClick={() => refresh(0)}>再試行</button></div> :
      rows.length === 0 ? <div className="empty-state">このページに保存済みの計算はありません。</div> :
      <div className="history-list">{rows.map(item => (
        <article className="history-item" key={item.id}>
          <div><span className="history-date">{new Date(item.created_at).toLocaleString("ja-JP")}</span><strong>{formatNumber(item.points)} pt · {item.rank_label}</strong></div>
          <div className="history-total">{formatNumber(item.total_seeds)} <small>SEED</small></div>
          <div className="history-detail">ポイント分 {formatNumber(item.base_seeds)} ＋ ボーナス {formatNumber(item.bonus_seeds)}</div>
          <button className="text-button danger-text" style={{gridColumn:"1 / -1",justifySelf:"end"}} disabled={busy} onClick={() => remove(item.id)}>削除</button>
        </article>
      ))}</div>}
    <div style={{display:"flex",alignItems:"center",justifyContent:"space-between",gap:8,marginTop:16}}>
      <button className="text-button" disabled={loading || busy || page === 0} onClick={() => refresh(page-1)}>前へ</button>
      <span className="helper">{page+1}ページ</span>
      <button className="text-button" disabled={loading || busy || !hasMore} onClick={() => refresh(page+1)}>次へ</button>
    </div>
    <p className="helper">履歴はログインしたアカウントに保存され、別の端末でも確認できます。保存時点の計算結果です。</p>
    {hasLegacy && <p className="helper">以前のブラウザ内履歴は端末内に残っていますが、アカウントには自動移行されません。</p>}
    {!loading && !error && (rows.length > 0 || page > 0) && <button className="text-button danger-text" style={{marginTop:12}} disabled={busy} onClick={() => remove()}>履歴を全削除</button>}
  </section>;
}

function PasswordSetup({onDone,onCancel}) {
  const [password, setPassword] = useState("");
  const [confirmation, setConfirmation] = useState("");
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");
  async function save(event) {
    event.preventDefault();
    if (password.length < 12 || password !== confirmation) {
      setMessage("12文字以上のパスワードを2回同じように入力してください。");
      return;
    }
    setBusy(true);
    try {
      const {error} = await supabase.auth.updateUser({password});
      if (error) throw error;
      window.alert("パスワードを設定しました。");
      onDone();
    } catch (error) { setMessage("設定できませんでした: " + error.message); }
    finally { setBusy(false); }
  }
  return <section className="panel"><h2>パスワードの設定</h2>
    <form onSubmit={save}>
      <label className="field-label" htmlFor="new-pass">新しいパスワード（12文字以上）</label>
      <div className="input-wrap"><input id="new-pass" type="password" autoComplete="new-password" required minLength={12} value={password} onChange={e => setPassword(e.target.value)} /></div>
      <label className="field-label" htmlFor="confirm-pass">確認用パスワード</label>
      <div className="input-wrap"><input id="confirm-pass" type="password" autoComplete="new-password" required value={confirmation} onChange={e => setConfirmation(e.target.value)} /></div>
      {message && <p role="alert">{message}</p>}
      <button className="primary-button" style={{marginTop:18}} disabled={busy}>パスワードを保存</button>
    </form>
    <button className="text-button" style={{marginTop:12}} disabled={busy} onClick={onCancel}>再設定を中止してログアウト</button>
  </section>;
}

function AdminEditor({initial, onSaved, onSignOut, authError}) {
  const [settings, setSettings] = useState(initial.settings);
  const [rewards, setRewards] = useState(initial.rewards);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");
  async function save() {
    const normalized = normalizeSettings(settings);
    const invalid = validateData(normalized, rewards);
    if (invalid) { setMessage(invalid); return; }
    if (!window.confirm("計算ルールと特典を公開サイトに反映しますか？")) return;
    setBusy(true); setMessage("");
    try {
      const { data, error } = await supabase.from("app_data").update({
        settings: normalized, rewards, updated_at: new Date().toISOString(),
      }).eq("id","main").eq("updated_at", initial.updated_at)
        .select("settings,rewards,updated_at").maybeSingle();
      if (error) throw error;
      if (!data) throw new Error("権限不足、または別の画面で更新済みです。再読み込みして確認してください。");
      onSaved({ ...data, settings: normalizeSettings(data.settings) });
      window.alert("変更を保存しました。");
    } catch (error) { setMessage("保存できませんでした: " + error.message); }
    finally { setBusy(false); }
  }
  function updateBonus(id, field, value) {
    setSettings((current) => ({
      ...current,
      bonuses: current.bonuses.map((item) =>
        item.id === id ? { ...item, [field]: numberInput(value) } : item
      ),
    }));
  }

  function addReward() {
    setRewards((current) => [...current, {
      id: crypto.randomUUID(),
      name: "新しい特典",
      cost: 0,
      description: "",
    }]);
  }

  function updateReward(id, field, value) {
    setRewards((current) => current.map((item) => item.id === id ? { ...item, [field]: field === "cost" ? numberInput(value) : value } : item));
  }

  function removeReward(id) {
    setRewards((current) => current.filter((item) => item.id !== id));
  }

  return (
        <section className="panel">
          <div className="section-heading"><div><span className="eyebrow">ADMIN SETTINGS</span><h2>計算ルール・特典の管理</h2></div></div>
          <div className="admin-note">「変更を保存」を押すと全利用者に反映されます。未保存の変更は画面を離れると失われます。</div>
          {authError && <p role="alert">{authError}</p>}
          <fieldset disabled={busy} style={{border:0,padding:0,margin:0,minWidth:0}}>
          <h3 className="subheading">ポイント計算ルール</h3>
          <div className="settings-grid">
            <label>区切りポイント<input type="number" min="1" value={settings.step} onChange={(e) => setSettings({ ...settings, step: numberInput(e.target.value) })} /></label>
            <label>第1段階の上限<input type="number" min="0" value={settings.firstLimit} onChange={(e) => setSettings({ ...settings, firstLimit: numberInput(e.target.value) })} /></label>
            <label>上限まで（区切りごと）のシード<input type="number" min="0" value={settings.firstRate} onChange={(e) => setSettings({ ...settings, firstRate: numberInput(e.target.value) })} /></label>
            <label>上限超過後（区切りごと）のシード<input type="number" min="0" value={settings.nextRate} onChange={(e) => setSettings({ ...settings, nextRate: numberInput(e.target.value) })} /></label>
          </div>
          <h3 className="subheading">順位ボーナス</h3>
          <p className="helper">対象順位は「何位以内か」を数字で設定します。例：5は1位〜5位が対象。条件を複数満たす場合も最大の1つだけ加算します。</p>
          <div className="bonus-editor">{settings.bonuses.map((item) => (
            <div className="bonus-row" key={item.id}>
              <label>対象順位（以内）<input type="number" min="1" max={MAX_RANK} step="1" value={item.maxRank} onChange={(e) => updateBonus(item.id, "maxRank", e.target.value)} /></label>
              <label>必要ポイント<input type="number" min="0" value={item.minPoints} onChange={(e) => updateBonus(item.id, "minPoints", e.target.value)} /></label>
              <label>ボーナスシード<input type="number" min="0" value={item.seeds} onChange={(e) => updateBonus(item.id, "seeds", e.target.value)} /></label>
              <button className="remove-button" onClick={() => setSettings(current => ({...current, bonuses: current.bonuses.filter(b => b.id !== item.id)}))}>順位区分を削除</button>
            </div>
          ))}</div>
          <button className="secondary-button" onClick={() => setSettings(current => {
            const maxRank = current.bonuses.reduce((max, b) => Math.max(max, Number(b.maxRank) || 0), 0) + 1;
            return {...current, bonuses: [...current.bonuses, {id: crypto.randomUUID(), label: "", maxRank, minPoints: 0, seeds: 0}]};
          })}>＋ 順位区分を追加</button>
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
          </fieldset>
          {message && <p className="admin-note" role="status">{message}</p>}
          <button className="primary-button" disabled={busy} onClick={save}>{busy ? "保存中…" : "変更を保存"}</button>
          <button className="secondary-button" disabled={busy} onClick={() => {
            if (window.confirm("未保存の変更を取り消してよいですか？")) {
              setSettings(initial.settings); setRewards(initial.rewards); setMessage("");
            }
          }}>変更を取り消す</button>{" "}
          <button className="secondary-button" disabled={busy} onClick={onSignOut}>ログアウト</button>
          <button className="secondary-button" disabled={busy} onClick={() => {
            const blob = new Blob([JSON.stringify({settings: initial.settings, rewards: initial.rewards}, null, 2)], {type:"application/json"});
            const url = URL.createObjectURL(blob);
            const a = document.createElement("a"); a.href = url; a.download = "seedcup-settings.json"; a.click();
            setTimeout(() => URL.revokeObjectURL(url), 1000);
          }}>保存済み設定をバックアップ</button>
        </section>

  );
}

export default App;
