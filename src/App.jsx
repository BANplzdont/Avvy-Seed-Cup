import { useEffect, useMemo, useState } from "react";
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

function getShortfall(target, owned) {
  if (target === "" || !isInt(Number(target), 1, MAX_SEEDS) ||
      !isInt(Number(owned), 0, MAX_SEEDS)) return null;
  return Math.max(0, Number(target) - Number(owned));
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

function readHistory() {
  const raw = localStorage.getItem(HISTORY_KEY);
  if (raw === null) return [];
  const rows = JSON.parse(raw);
  if (!Array.isArray(rows) || rows.some(row => !row ||
    typeof row.id !== "string" || typeof row.date !== "string" ||
    typeof row.rank !== "string" || !isInt(row.points, 0, MAX_POINTS) ||
    !isInt(row.base, 0, MAX_SEEDS) || !isInt(row.bonus, 0, MAX_SEEDS) ||
    !isInt(row.total, 0, MAX_SEEDS)) ||
    new Set(rows.map(row => row.id)).size !== rows.length) {
    throw new Error("履歴データを読み込めません。");
  }
  return rows;
}

function saveHistory(entry) {
  const rows = readHistory();
  localStorage.setItem(HISTORY_KEY, JSON.stringify([entry, ...rows]));
}

function removeHistory(id) {
  if (id === null) localStorage.removeItem(HISTORY_KEY);
  else localStorage.setItem(HISTORY_KEY, JSON.stringify(readHistory().filter(row => row.id !== id)));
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

const SUPPORT_EMAIL = "avvy.sc.support@gmail.com";
const SUPPORT_X = "@km_rei03";
const SUPPORT_X_URL = "https://x.com/km_rei03";
const SUPPORT_NOTE = "個人運営のため、すべてのお問い合わせへの返信、不具合の修正、機能改善の実施及び対応時期をお約束することはできません。ただし、法令上必要な対応はこの限りではありません。";
const LEGAL_DOCUMENTS = {
  "privacy": {
    "title": "プライバシーポリシー",
    "blocks": [
      {
        "kind": "heading",
        "text": "1. 取得する情報・利用目的"
      },
      {
        "kind": "paragraph",
        "text": "本サイトの一般利用者はアカウントを作成せずに利用できます。通常のシード計算・逆算・履歴保存のために、氏名、住所、メールアドレス、電話番号、決済情報の入力を求めることはありません。"
      },
      {
        "kind": "paragraph",
        "text": "アクセスに伴い、IPアドレス、ブラウザ情報、アクセス・エラーログ等が、サービス提供、安全管理、不具合調査のために外部サービスに記録される場合があります。"
      },
      {
        "kind": "paragraph",
        "text": "お問い合わせの際は、送信元メールアドレス、Xのアカウント情報（ユーザー名・表示名等）、メッセージ内容及び添付情報等を、問い合わせ対応、改善の検討及び安全管理のために利用します。管理者の認証情報は管理機能のために利用します。本サイトには広告を掲載しておらず、運営者は利用者の個人情報を販売せず、広告配信目的で利用しません。"
      },
      {
        "kind": "heading",
        "text": "2. ブラウザ内への保存"
      },
      {
        "kind": "paragraph",
        "text": "計算の入力値（獲得ポイント、順位、目標シード数、所持シード数）及び利用者が保存した計算履歴（獲得ポイント、順位、シード数、保存日時）は、利用中のブラウザのローカルストレージに保存されます。これらの入力値及び計算履歴は、本サイトの計算・履歴保存機能によって運営者のサーバーへ送信されることはありません。ただし、利用者が問い合わせ時に任意で送信した情報は問い合わせ情報として取り扱います。"
      },
      {
        "kind": "paragraph",
        "text": "計算履歴はサイトの履歴画面から個別又は一括で削除できます。入力値はリセットできます。履歴は端末・ブラウザごとに保存され、別端末には同期されません。ブラウザのサイトデータ削除やプライベートブラウズ等により消える場合があります。共用端末では他の利用者が閲覧できる場合があります。"
      },
      {
        "kind": "heading",
        "text": "3. 外部サービス・国外での取扱い"
      },
      {
        "kind": "paragraph",
        "text": "Supabase（主要データベースは日本・東京）：計算ルール・交換特典の配信及び管理者認証。Vercel：サイト配信及びインフラの運用。Google（Gmail）：管理者認証メールの送信、お問い合わせの受信・返信。X：ダイレクトメッセージによるお問い合わせの受信・返信。"
      },
      {
        "kind": "paragraph",
        "text": "外部サービスによりログ、メールやダイレクトメッセージ等が国外で処理される場合があります。運営者は利用条件及び安全管理措置を確認し、法令上必要な手続を行います。"
      },
      {
        "kind": "list",
        "items": [
          {
            "text": "Supabase",
            "url": "https://supabase.com/legal/customer-resources/data-processing-addendum"
          },
          {
            "text": "Vercel",
            "url": "https://vercel.com/legal/privacy-notice"
          },
          {
            "text": "Google",
            "url": "https://policies.google.com/privacy?hl=ja"
          },
          {
            "text": "X",
            "url": "https://x.com/en/privacy"
          }
        ]
      },
      {
        "kind": "heading",
        "text": "4. 第三者への提供・安全管理"
      },
      {
        "kind": "paragraph",
        "text": "法令に基づく場合、本人の同意がある場合その他法令で認められる場合を除き、個人データを第三者に提供しません。必要な外部委託については法令に従い適切な管理を行います。"
      },
      {
        "kind": "paragraph",
        "text": "HTTPS通信、認証情報の保護、データベースのアクセス制限、管理者権限の限定等により漏えい、不正アクセス及び改ざんの防止に努めます。事故発生時は法令上必要な報告・通知を行います。"
      },
      {
        "kind": "heading",
        "text": "5. 保存期間・旧会員情報"
      },
      {
        "kind": "paragraph",
        "text": "ブラウザ内の情報は利用者が削除するまで又はブラウザ等により消去されるまで保存されます。お問い合わせの記録は、対応や安全管理、法令上の保存等に必要な期間に限り保管し、不要になったものは遅滞なく消去するよう努めます。外部サービスのログやバックアップ等は各サービスの取扱いに従って保持される場合があります。"
      },
      {
        "kind": "paragraph",
        "text": "一般会員機能は終了しました。旧一般会員アカウント及び本番データベース上の旧計算履歴は削除済みです。旧計算履歴はブラウザ内の履歴に自動移行されません。外部サービスのログやバックアップ等には各サービスの保存期間に従い情報が残る場合があります。旧データの取扱いについてはお問い合わせ窓口へご連絡ください。"
      },
      {
        "kind": "heading",
        "text": "6. 開示等の請求・お問い合わせ"
      },
      {
        "kind": "paragraph",
        "text": "法令に基づく保有個人データの利用目的の通知、開示、訂正、削除、利用停止及び第三者提供の停止等の請求や苦情は以下の窓口で受け付けます。請求の内容をお知らせいただき、必要に応じて本人確認の方法をご案内します。法令に従って対応します。パスワードや認証コードは送らないでください。"
      },
      {
        "kind": "paragraph",
        "text": "運営者の氏名・住所及び安全管理措置等、法令上必要な事項は本人の求めに応じ遅滞なくお知らせします。"
      },
      {
        "kind": "paragraph",
        "text": "運営者：Avvy Seed Cup シード計算ツール運営者（個人運営）"
      },
      {
        "kind": "paragraph",
        "text": "メール：avvy.sc.support@gmail.com"
      },
      {
        "kind": "paragraph",
        "text": "X（DM）：" + SUPPORT_X
      },
      {
        "kind": "heading",
        "text": "7. 変更"
      },
      {
        "kind": "paragraph",
        "text": "取扱いの変更や法令の改正等に応じて変更する場合があります。重要な変更はサイト上で告知し、法令上必要な手続を行います。"
      },
      {
        "kind": "paragraph",
        "text": "制定日：2027年1月1日"
      }
    ]
  },
  "terms": {
    "title": "利用規約",
    "blocks": [
      {
        "kind": "heading",
        "text": "第1条（本サイトについて）"
      },
      {
        "kind": "paragraph",
        "text": "本サイトはAvvyのイベント「シードカップ」の獲得シードの試算、必要ポイントの逆算、交換特典情報の確認及び計算履歴の保存を目的とする、個人運営の非公式ツールです。Avvy及びその運営会社とは提携・公認等の関係にありません。"
      },
      {
        "kind": "heading",
        "text": "第2条（利用料金と保存方法）"
      },
      {
        "kind": "paragraph",
        "text": "本サイトは無料で利用できます。通信費用は利用者の負担となります。一般会員の登録・ログイン機能はありません。計算履歴は利用者のブラウザ内に保存され、端末間で同期されません。ブラウザの設定、データ削除等により履歴が失われる場合があります。未成年者は法令上必要な場合、法定代理人の同意を得て利用してください。"
      },
      {
        "kind": "heading",
        "text": "第3条（計算結果と交換特典）"
      },
      {
        "kind": "paragraph",
        "text": "計算結果及び交換特典情報は参考情報です。公式ルールの改定、掲載時期、入力内容又は不具合等により実際の結果と異なる場合があります。イベント参加や交換の際は必ずAvvyの最新の公式情報を確認してください。本サイトから実際のシードの付与、景品交換、順位確定等を行うことはできません。"
      },
      {
        "kind": "heading",
        "text": "第4条（禁止事項）"
      },
      {
        "kind": "list",
        "items": [
          {
            "text": "不正アクセス、認証・権限制限の回避、他人の情報の無断取得"
          },
          {
            "text": "サイトの改ざん、過度なアクセスその他運営を妨害する行為"
          },
          {
            "text": "他人へのなりすまし、第三者の権利を侵害する行為"
          },
          {
            "text": "その他法令に違反する行為"
          }
        ]
      },
      {
        "kind": "heading",
        "text": "第5条（変更・停止・終了）"
      },
      {
        "kind": "paragraph",
        "text": "保守、障害、外部サービスの利用条件変更、運営上の事情等により、機能の変更、一時停止又はサービス終了を行う場合があります。可能な限り事前に告知しますが、緊急の場合は事後の告知となることがあります。不正利用や安全管理上の問題がある場合には必要かつ合理的な範囲で利用を制限することがあります。"
      },
      {
        "kind": "heading",
        "text": "第6条（免責及び責任）"
      },
      {
        "kind": "paragraph",
        "text": "運営者は情報の正確性及び継続的な提供に努めますが、常に正確で中断なく利用できることを保証しません。本サイトの利用に関する損害への運営者の責任は適用される法令に従います。本規約は運営者の故意又は過失について法令上負う責任を免除するものではありません。"
      },
      {
        "kind": "heading",
        "text": "第7条（個人情報・知的財産権）"
      },
      {
        "kind": "paragraph",
        "text": "利用者の情報はプライバシーポリシーに従って取り扱います。Avvyの名称等に関する権利は各権利者に帰属し、本サイト独自のプログラム及びコンテンツ等は運営者又は正当な権利者に帰属します。法令又は許可に反する権利侵害を禁止します。"
      },
      {
        "kind": "heading",
        "text": "第8条（規約の変更・準拠法・問い合わせ）"
      },
      {
        "kind": "paragraph",
        "text": "本規約は日本法に準拠します。法令又はサービス内容の変更等に応じ規約を変更する場合は、変更内容と適用開始日を告知し、法令上必要な手続を行います。"
      },
      {
        "kind": "paragraph",
        "text": "お問い合わせ、不具合報告、機能改善のご要望はメール又はXのダイレクトメッセージで受け付けます。個人運営のため、すべてのお問い合わせへの返信、不具合の修正、機能改善の実施及び対応時期をお約束することはできません。ただし、法令上必要な対応はこの限りではありません。"
      },
      {
        "kind": "paragraph",
        "text": "運営者：Avvy Seed Cup シード計算ツール運営者（個人運営）"
      },
      {
        "kind": "paragraph",
        "text": "メール：avvy.sc.support@gmail.com"
      },
      {
        "kind": "paragraph",
        "text": "X（DM）：" + SUPPORT_X
      },
      {
        "kind": "paragraph",
        "text": "制定日：2027年1月1日"
      }
    ]
  }
};

function LegalPanel({ page, onBack }) {
  const doc = LEGAL_DOCUMENTS[page];
  return (
    <section className="panel" style={{textAlign:"left",lineHeight:1.85,overflowWrap:"anywhere"}}>
      <div className="section-heading">
        <div><span className="eyebrow">SITE INFORMATION</span><h2>{doc.title}</h2></div>
        <button type="button" className="text-button" onClick={onBack}>戻る</button>
      </div>
      {doc.blocks.map((block, i) => {
        if (block.kind === "heading") return <h3 key={i} className="subheading" style={{textAlign:"left",marginTop:24}}>{block.text}</h3>;
        if (block.kind === "list") return (
          <ul key={i} style={{paddingLeft:22,margin:"8px 0 16px"}}>
            {block.items.map((item,j) => <li key={j} style={{marginBottom:6}}>{item.url ? <a href={item.url} target="_blank" rel="noopener noreferrer" style={{color:"inherit",textDecoration:"underline"}}>{item.text}（公式情報）</a> : item.text}</li>)}
          </ul>
        );
        return <p key={i} style={{margin:"8px 0 12px"}}>{block.text === "メール：" + SUPPORT_EMAIL
          ? <>メール：<a href={"mailto:" + SUPPORT_EMAIL} style={{color:"inherit",textDecoration:"underline"}}>{SUPPORT_EMAIL}</a></>
          : block.text === "X（DM）：" + SUPPORT_X
          ? <>X（DM）：<a href={SUPPORT_X_URL} target="_blank" rel="noopener noreferrer" style={{color:"inherit",textDecoration:"underline"}}>{SUPPORT_X}</a></>
          : block.text}</p>;
      })}
      <button type="button" className="secondary-button" onClick={onBack}>元の画面へ戻る</button>
    </section>
  );
}

function ContactPanel({ onBack }) {
  const [copyMessage, setCopyMessage] = useState("");
  async function copyEmail() {
    try {
      await navigator.clipboard.writeText(SUPPORT_EMAIL);
      setCopyMessage("メールアドレスをコピーしました。");
    } catch {
      setCopyMessage("コピーできませんでした。メールアドレスを選択してコピーしてください。");
    }
  }
  return (
    <section className="panel" style={{textAlign:"left",overflowWrap:"anywhere"}}>
      <div className="section-heading">
        <h2>お問い合わせ</h2>
        <button type="button" className="text-button" onClick={onBack}>戻る</button>
      </div>
      <p>不具合の報告・機能改善のご要望など、お好きな方法でご連絡ください。</p>
      <div className="result-card" style={{textAlign:"left",marginTop:16}}>
        <h3 className="subheading" style={{textAlign:"left",marginTop:0}}>メール</h3>
        <p style={{userSelect:"all",fontWeight:600,margin:"8px 0 12px"}}>{SUPPORT_EMAIL}</p>
        <div style={{display:"flex",flexWrap:"wrap",gap:8}}>
          <a className="secondary-button" href={"mailto:" + SUPPORT_EMAIL} style={{display:"inline-block",textDecoration:"none",textAlign:"center",color:"inherit"}}>メールで送る</a>
          <button type="button" className="secondary-button" onClick={copyEmail}>アドレスをコピー</button>
        </div>
        {copyMessage && <p role="status" className="helper">{copyMessage}</p>}
      </div>
      <div className="result-card" style={{textAlign:"left",marginTop:12}}>
        <h3 className="subheading" style={{textAlign:"left",marginTop:0}}>X（DM）</h3>
        <p style={{fontWeight:600,margin:"8px 0 12px"}}>{SUPPORT_X}</p>
        <a className="secondary-button" href={SUPPORT_X_URL} target="_blank" rel="noopener noreferrer" style={{display:"inline-block",textDecoration:"none",textAlign:"center",color:"inherit"}}>Xのプロフィールを開く ↗</a>
        <p className="helper" style={{textAlign:"left"}}>プロフィールからダイレクトメッセージを送信してください。</p>
      </div>
      <div className="admin-note" style={{marginTop:16,lineHeight:1.7}}>
        <p>{SUPPORT_NOTE}</p>
        <p>パスワードや認証コードは送らないでください。</p>
      </div>
    </section>
  );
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
  const [signingOut, setSigningOut] = useState(false);
  const [tab, setTab] = useState("calculator");
  const [legalReturn, setLegalReturn] = useState("calculator");
  const [points, setPoints] = useState(() => readStorage(INPUT_KEY, {})?.points ?? "");
  const [rank, setRank] = useState(() => readStorage(INPUT_KEY, {})?.rank ?? "none");
  const [target, setTarget] = useState(() => readStorage(INPUT_KEY, {})?.target ?? "500");
  const [ownedSeeds, setOwnedSeeds] = useState(() => readStorage(INPUT_KEY, {})?.ownedSeeds ?? "");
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
    try { localStorage.setItem(INPUT_KEY, JSON.stringify({ points, rank, target, ownedSeeds })); } catch { /* unavailable */ }
  }, [points, rank, target, ownedSeeds]);

  const calculation = useMemo(() => {
    const p = Number(points);
    if (!settings || points === "" || !isInt(p, 0, MAX_POINTS)) return null;
    const base = pointSeeds(p, settings);
    const bonus = getBonus(selectedRank, p, settings);
    return { points: p, base, bonus, total: base + bonus };
  }, [points, selectedRank, settings]);

  const shortfall = getShortfall(target, ownedSeeds);
  const reverseResults = useMemo(() => {
    if (!settings || shortfall === null || shortfall === 0) return [];
    const scenarios = [
      { id: "none", label: "順位ボーナスなし", minPoints: 0, seeds: 0 },
      ...settings.bonuses,
    ];
    const results = scenarios.map(scenario => reverseFor(shortfall, settings, scenario));
    return sort === "points" ? results.sort((a, b) =>
      (a.points ?? Infinity) - (b.points ?? Infinity) ||
      (a.total ?? Infinity) - (b.total ?? Infinity)) : results;
  }, [shortfall, settings, sort]);

  function openLegal(page) {
    if (!["privacy", "terms", "contact"].includes(tab)) setLegalReturn(tab);
    setTab(page);
    window.scrollTo({ top: 0, behavior: "instant" });
  }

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

  function saveCalculation() {
    if (!calculation) return;
    const entry = {
      id: crypto.randomUUID(),
      date: new Date().toLocaleString("ja-JP"),
      points: calculation.points,
      rank: selectedRank === "none" ? "順位ボーナスなし" :
        settings.bonuses.find(b => b.id === selectedRank)?.label || "順位ボーナスなし",
      base: calculation.base,
      bonus: calculation.bonus,
      total: calculation.total,
    };
    try {
      saveHistory(entry);
      setNotice("計算結果をこのブラウザに保存しました。");
    } catch {
      setNotice("履歴を保存できませんでした。ブラウザの保存設定・空き容量・履歴データを確認してください。");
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
        {isAdmin && <button className="text-button" onClick={() => setTab("account")}>管理者</button>}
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
          <button className="primary-button" disabled={!calculation}
            onClick={saveCalculation}>この計算を保存</button>
        </section>
      )}

      {tab === "reverse" && settings && !loading && !loadError && (
        <section className="panel">
          <div className="section-heading"><div><span className="eyebrow">REVERSE CALCULATOR</span><h2>欲しいシードから逆算</h2></div><button className="text-button" onClick={() => { setTarget(""); setOwnedSeeds(""); }}>入力をリセット ↺</button></div>
          <label className="field-label" htmlFor="target">欲しいシード数</label>
          <div className="input-wrap"><input id="target" inputMode="numeric" type="number" min="1" max={MAX_SEEDS} step="1" placeholder="例：500" value={target} onChange={(e) => setTarget(e.target.value)} /><span>シード</span></div>
          {target !== "" && !isInt(Number(target), 1, MAX_SEEDS) && <p role="alert">欲しいシード数は1以上の整数を入力してください。</p>}
          <label className="field-label" htmlFor="owned-seeds">現在持っているシード数</label>
          <div className="input-wrap"><input id="owned-seeds" inputMode="numeric" type="number" min="0" max={MAX_SEEDS} step="1" placeholder="例：200（未入力は0）" value={ownedSeeds} onChange={e => setOwnedSeeds(e.target.value)} /><span>シード</span></div>
          {ownedSeeds !== "" && !isInt(Number(ownedSeeds), 0, MAX_SEEDS) && <p role="alert">所持シード数は0以上の整数を入力してください。</p>}
          <div className="result-card" style={{marginTop:16}} aria-live="polite">
            <div className="result-label">不足シード数</div>
            <div className="result-number">{shortfall === null ? "—" : formatNumber(shortfall)}<small> SEED</small></div>
            {shortfall === 0 && <p className="helper">目標達成済みです！ 必要ポイントは0です。</p>}
          </div>
          {shortfall !== null && shortfall > 0 && <>
          <p className="helper">不足分を獲得するための最小必要ポイントを、順位別に比較します。</p>
          <label className="field-label" htmlFor="sort">表示順</label>
          <select id="sort" value={sort} onChange={e => setSort(e.target.value)}>
            <option value="points">必要ポイントが少ない順</option>
            <option value="rank">順位区分順</option>
          </select>
          <div className="reverse-list">
            {reverseResults.map((item) => (
              <article className="reverse-card" key={item.id}>
                <div className="reverse-card-head"><strong>{item.label}</strong><span>{item.points === null ? "達成不可" : "+" + formatNumber(item.total) + " シード"}</span></div>
                {item.points === null ? <p className="helper">現在の設定・上限内では達成できません。</p> : <>
                <div className="reverse-points">{formatNumber(item.points)}<small> ポイント</small></div>
                <div className="mini-breakdown"><span>ポイント分 {formatNumber(item.base)}</span><span>ボーナス ＋{formatNumber(item.bonus)}</span></div>
                <p className="helper">獲得後の所持数：{formatNumber(Number(ownedSeeds) + item.total)} シード</p>
                {item.total > shortfall && <p className="helper">付与単位・ボーナス条件により、目標を超えます。</p>}
                </>}
              </article>
            ))}
          </div>
          </>}
        </section>
      )}

      {tab === "history" && <HistoryPanel />}

      {tab === "account" && (
        !authReady ? <section className="panel">ログイン状態を確認しています…</section> :
        !userId ? <Login /> :
        membership?.id !== userId ? <section className="panel">管理者権限を確認しています…</section> :
        !isAdmin ? <section className="panel">
          <h2>管理者専用</h2>
          <p>{authError || "このアカウントには管理者権限がありません。計算や履歴保存はログイン不要です。"}</p>
          <button className="secondary-button" disabled={signingOut} onClick={signOut}>ログアウト</button>
        </section> :
        recovering ? <PasswordSetup onDone={() => setRecovering(false)} onCancel={signOut} /> :
        <section className="panel">
          <div className="section-heading"><h2>管理者アカウント</h2></div>
          <div className="admin-note" style={{overflowWrap:"anywhere"}}>
            <strong>{session.user.email}</strong>
            <p>管理者</p>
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

      {(tab === "privacy" || tab === "terms") && (
        <LegalPanel page={tab} onBack={() => setTab(legalReturn)} />
      )}

      {tab === "contact" && <ContactPanel onBack={() => setTab(legalReturn)} />}

      <footer className="footer" style={{flexWrap:"wrap",gap:12}}>
        <span>AVVY SEED CUP · FAN-MADE TOOL</span>
        <div style={{display:"flex",flexWrap:"wrap",alignItems:"center",gap:8}}>
          <button type="button" className="text-button" onClick={() => openLegal("terms")}>利用規約</button>
          <button type="button" className="text-button" onClick={() => openLegal("privacy")}>プライバシーポリシー</button>
          <button type="button" className="text-button" onClick={() => openLegal("contact")}>お問い合わせ</button>
          <button type="button" className="text-button" onClick={() => setTab(isAdmin && !recovering ? "manage" : "account")}>{isAdmin && !recovering ? "管理画面" : "管理者ログイン"}</button>
        </div>
      </footer>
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
  return "メールを送信できませんでした。時間をおいて再試行してください。";
}

function Login() {
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [message, setMessage] = useState("");

  async function submit(event) {
    event.preventDefault();
    if (busy) return;
    setBusy(true); setError(""); setMessage("");
    try {
      const { error } = await supabase.auth.signInWithPassword({email: email.trim(), password});
      if (error) throw error;
    } catch (error) { setError(authMessage(error, "login")); }
    finally { setBusy(false); setPassword(""); }
  }

  async function resetPassword() {
    if (busy) return;
    if (!email.trim()) { setError("管理者のメールアドレスを入力してください。"); return; }
    setBusy(true); setError(""); setMessage("");
    try {
      const { error } = await supabase.auth.resetPasswordForEmail(email.trim(), {
        redirectTo: window.location.origin + "/",
      });
      if (error) throw error;
      setMessage("再設定メールが届いた場合は、リンクを開いてください。");
    } catch (error) { setError(authMessage(error, "email")); }
    finally { setBusy(false); }
  }

  return <section className="panel">
    <div className="section-heading"><h2>管理者ログイン</h2></div>
    <p className="helper">計算や履歴の保存・閲覧にはログイン不要です。この画面は管理者専用です。</p>
    <form onSubmit={submit}>
      <label className="field-label" htmlFor="account-email">メールアドレス</label>
      <div className="input-wrap"><input id="account-email" type="email" value={email} required autoComplete="username" onChange={e => setEmail(e.target.value)} /></div>
      <label className="field-label" htmlFor="account-password">パスワード</label>
      <div className="input-wrap"><input id="account-password" type="password" value={password} required autoComplete="current-password" onChange={e => setPassword(e.target.value)} /></div>
      {error && <p role="alert">{error}</p>}
      {message && <p role="status">{message}</p>}
      <button className="primary-button" type="submit" style={{marginTop:18}} disabled={busy}>{busy ? "確認中…" : "管理者ログイン"}</button>
    </form>
    <button className="text-button" style={{marginTop:12}} disabled={busy} onClick={resetPassword}>パスワード設定・再設定</button>
  </section>;
}

function HistoryPanel() {
  const PAGE_SIZE = 20;
  const [page, setPage] = useState(0);
  const [snapshot, setSnapshot] = useState(() => {
    try { return { rows: readHistory(), error: "" }; }
    catch { return { rows: [], error: "履歴を読み込めませんでした。ブラウザの保存設定や履歴データを確認してください。" }; }
  });
  const [message, setMessage] = useState("");
  const pageCount = Math.max(1, Math.ceil(snapshot.rows.length / PAGE_SIZE));
  const shownPage = Math.min(page, pageCount - 1);
  const rows = snapshot.rows.slice(shownPage * PAGE_SIZE, (shownPage + 1) * PAGE_SIZE);

  function refresh() {
    try { setSnapshot({ rows: readHistory(), error: "" }); }
    catch { setSnapshot({ rows: [], error: "履歴を読み込めませんでした。ブラウザの保存設定や履歴データを確認してください。" }); }
  }

  useEffect(() => {
    const onStorage = event => { if (event.key === HISTORY_KEY || event.key === null) refresh(); };
    window.addEventListener("storage", onStorage);
    return () => window.removeEventListener("storage", onStorage);
  }, []);

  function remove(id = null) {
    if (!window.confirm(id === null
      ? "このブラウザに保存した計算履歴をすべて削除しますか？ 復元できません。"
      : "この計算履歴を削除しますか？")) return;
    try {
      removeHistory(id);
      setMessage("履歴を削除しました。");
      setPage(0);
      refresh();
    } catch {
      setMessage("削除できませんでした。ブラウザの保存設定を確認してください。");
    }
  }

  return <section className="panel">
    <div className="section-heading">
      <div><span className="eyebrow">SAVED RECORDS</span><h2>計算履歴</h2></div>
      <button className="text-button" onClick={refresh}>再読み込み</button>
    </div>
    <p className="helper">履歴はこのブラウザに保存されます。ログイン不要です。端末間の同期はなく、サイトデータを削除すると消えます。</p>
    {message && <p role="status">{message}</p>}
    {snapshot.error ? <p role="alert">{snapshot.error}</p> :
      rows.length === 0 ? <div className="empty-state">保存された計算はまだありません。</div> :
      <div className="history-list">{rows.map(item => (
        <article className="history-item" key={item.id}>
          <div><span className="history-date">{item.date}</span><strong>{formatNumber(item.points)} pt · {item.rank}</strong></div>
          <div className="history-total">{formatNumber(item.total)} <small>SEED</small></div>
          <div className="history-detail">ポイント分 {formatNumber(item.base)} ＋ ボーナス {formatNumber(item.bonus)}</div>
          <button className="text-button danger-text" style={{gridColumn:"1 / -1",justifySelf:"end"}} onClick={() => remove(item.id)}>削除</button>
        </article>
      ))}</div>}
    {pageCount > 1 && <div style={{display:"flex",alignItems:"center",justifyContent:"space-between",gap:8,marginTop:16}}>
      <button className="text-button" disabled={shownPage === 0} onClick={() => setPage(shownPage-1)}>前へ</button>
      <span className="helper">{shownPage+1} / {pageCount}ページ</span>
      <button className="text-button" disabled={shownPage+1 >= pageCount} onClick={() => setPage(shownPage+1)}>次へ</button>
    </div>}
    <p className="helper">保存時点の計算結果です。このブラウザ内の履歴を表示しています。</p>
    {(snapshot.rows.length > 0 || snapshot.error) && <button className="text-button danger-text" style={{marginTop:12}} onClick={() => remove()}>履歴を全削除</button>}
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
