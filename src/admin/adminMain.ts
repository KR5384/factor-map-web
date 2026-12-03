/**
 * 管理画面 (/admin) のエントリポイント。
 *
 * factor-map-db (D1) にたまった回答を集計して表示する。データは factor-map-api の
 * GET /api/v1/admin/summary から取り、自動更新が ON の間は 60 秒ごとに取り直す
 * (タブが裏にある間は止め、表に戻ったらすぐ取り直す)。
 *
 * 診断画面 (index.html) とは別のエントリで、診断の画面遷移には関わらない。
 */

import "./admin.css";
import {
  AdminApiError,
  fetchSummary,
  loadToken,
  saveToken,
  type AdminSummary,
  type PrePost,
} from "./adminApi";
import { barList, el, fmtInt, fmtPct, lineChart, stackedBars, Tooltip, type Level } from "./charts";
import {
  AGE_OPTIONS,
  AGREE_OPTIONS,
  CAUSE_OPTIONS,
  EXPLAIN_OPTIONS,
  FREQUENCY_OPTIONS,
  UNDERSTAND_OPTIONS,
  type Option,
} from "@/store/surveyStore";

const REFRESH_MS = 60_000;
const PREF_KEY = "moyamoya.adminPrefs";

interface Prefs {
  includeTest: boolean;
  auto: boolean;
}

interface Labels {
  categories: Map<number, string>;
  types: Record<string, { name: string }>;
}

const app = document.getElementById("admin") as HTMLElement;
const tooltip = new Tooltip();
let labels: Labels = { categories: new Map(), types: {} };
let prefs: Prefs = loadPrefs();
let token: string | null = loadToken();
let timer: number | undefined;
let loading = false;
let last: AdminSummary | null = null;

// ============================================================
// 起動
// ============================================================

void (async () => {
  labels = await loadLabels();
  if (token) showDashboard();
  else showLogin();
})();

document.addEventListener("visibilitychange", () => {
  if (!document.hidden && token && prefs.auto) void refresh();
});

async function loadLabels(): Promise<Labels> {
  const result: Labels = { categories: new Map(), types: {} };
  try {
    const q = (await (await fetch("/questions.json")).json()) as { factorMeta: { label: string }[] };
    q.factorMeta.forEach((f, i) => result.categories.set(i + 1, f.label)); // 分類ID = 並び順 (1〜10)
  } catch {
    // 読めなければ「分類5」のように番号で出す
  }
  try {
    result.types = (await (await fetch("/types.json")).json()) as Labels["types"];
  } catch {
    // 読めなければタイプIDだけ出す
  }
  return result;
}

function loadPrefs(): Prefs {
  try {
    return { includeTest: false, auto: true, ...JSON.parse(localStorage.getItem(PREF_KEY) ?? "{}") };
  } catch {
    return { includeTest: false, auto: true };
  }
}

function savePrefs(): void {
  try {
    localStorage.setItem(PREF_KEY, JSON.stringify(prefs));
  } catch {
    // 保存できなくても、このページを開いている間は効く
  }
}

// ============================================================
// ログイン
// ============================================================

function showLogin(message?: string): void {
  stopTimer();
  last = null;
  const form = el("form", "login");
  form.appendChild(el("h1", "login__title", "もやもや～ん 管理画面"));
  form.appendChild(el("p", "login__lead", "factor-map-api に設定した合言葉 (ADMIN_TOKEN) を入れてください。"));
  const label = el("label", "login__label", "合言葉");
  const input = el("input", "login__input");
  input.type = "password";
  input.required = true;
  input.autocomplete = "current-password";
  input.id = "admin-token";
  label.htmlFor = input.id;
  const error = el("p", "login__error");
  error.id = "admin-token-error";
  error.setAttribute("role", "alert");
  if (message) {
    error.textContent = message;
    input.setAttribute("aria-describedby", error.id);
    input.setAttribute("aria-invalid", "true");
  }
  const button = el("button", "btn btn--primary", "表示する");
  button.type = "submit";
  form.append(label, input, error, button);
  form.addEventListener("submit", (e) => {
    e.preventDefault();
    token = input.value.trim();
    saveToken(token);
    showDashboard();
  });
  app.replaceChildren(form);
  input.focus();
}

// ============================================================
// ダッシュボード
// ============================================================

let statusText: HTMLElement;
let errorBanner: HTMLElement;
let content: HTMLElement;

function showDashboard(): void {
  const bar = el("header", "topbar");
  const titles = el("div", "topbar__titles");
  titles.append(el("h1", "topbar__title", "もやもや～ん 回答状況"), (statusText = el("p", "topbar__status", "読み込み中…")));

  const controls = el("div", "topbar__controls");
  controls.append(
    checkbox("テストデータを含める", prefs.includeTest, (v) => {
      prefs.includeTest = v;
      savePrefs();
      void refresh();
    }),
    checkbox("自動更新 (60秒)", prefs.auto, (v) => {
      prefs.auto = v;
      savePrefs();
      if (v) void refresh();
      else stopTimer();
    }),
  );
  const reload = el("button", "btn", "今すぐ更新");
  reload.type = "button";
  reload.addEventListener("click", () => void refresh());
  const logout = el("button", "btn btn--ghost", "ログアウト");
  logout.type = "button";
  logout.addEventListener("click", () => {
    token = null;
    saveToken(null);
    showLogin();
  });
  controls.append(reload, logout);
  bar.append(titles, controls);

  errorBanner = el("div", "banner");
  errorBanner.setAttribute("role", "alert");
  errorBanner.hidden = true;
  content = el("div", "dashboard");
  app.replaceChildren(bar, errorBanner, content);
  void refresh();
}

function checkbox(text: string, checked: boolean, onChange: (v: boolean) => void): HTMLLabelElement {
  const label = el("label", "toggle");
  const input = el("input");
  input.type = "checkbox";
  input.checked = checked;
  input.addEventListener("change", () => onChange(input.checked));
  label.append(input, document.createTextNode(text));
  return label;
}

function stopTimer(): void {
  if (timer !== undefined) window.clearTimeout(timer);
  timer = undefined;
}

function scheduleNext(): void {
  stopTimer();
  if (prefs.auto && token) timer = window.setTimeout(() => void refresh(), REFRESH_MS);
}

async function refresh(): Promise<void> {
  if (!token || loading) return;
  if (document.hidden) {
    stopTimer(); // 裏にある間は取りに行かない (表に戻ったら visibilitychange で取り直す)
    return;
  }
  loading = true;
  statusText.textContent = last ? `${statusLine(last)}（更新中…）` : "読み込み中…";
  try {
    last = await fetchSummary(token, prefs.includeTest);
    errorBanner.hidden = true;
    render(last);
    statusText.textContent = statusLine(last);
  } catch (e) {
    const err = e instanceof AdminApiError ? e : new AdminApiError(0, "UNKNOWN", String(e));
    if (err.status === 401) {
      token = null;
      saveToken(null);
      showLogin("合言葉が違います。もう一度入れてください。");
      return;
    }
    errorBanner.textContent =
      err.status === 503
        ? "管理 API が無効です。factor-map-api に ADMIN_TOKEN を設定してください。"
        : `更新できませんでした: ${err.message}${last ? "（前回のデータを表示しています）" : ""}`;
    errorBanner.hidden = false;
    statusText.textContent = last ? statusLine(last) : "データを取得できませんでした";
  } finally {
    loading = false;
    scheduleNext();
  }
}

function statusLine(s: AdminSummary): string {
  const parts = [`最終更新 ${fmtTime(s.generated_at, true)}`];
  parts.push(s.last_activity_at ? `最新の回答 ${fmtTime(s.last_activity_at)}` : "回答はまだありません");
  parts.push(s.include_test ? "テストデータを含む" : "本番データのみ");
  return parts.join("　｜　");
}

function fmtTime(iso: string, withSeconds = false): string {
  return new Date(iso).toLocaleString("ja-JP", {
    timeZone: "Asia/Tokyo",
    month: "numeric",
    day: "numeric",
    hour: "2-digit",
    minute: "2-digit",
    ...(withSeconds ? { second: "2-digit" } : {}),
  });
}

const categoryName = (id: number | null): string =>
  id === null ? "—" : labels.categories.get(id) ?? `分類${id}`;

const typeName = (id: string): string => labels.types[id]?.name ?? "";

// ============================================================
// 描画
// ============================================================

function render(s: AdminSummary): void {
  // 開いている「表で見る」を、再描画しても開いたままにする
  const open = new Set(
    [...content.querySelectorAll<HTMLDetailsElement>("details[data-key]")].filter((d) => d.open).map((d) => d.dataset.key),
  );

  content.replaceChildren(
    kpis(s),
    card("日別の件数（日本時間・直近30日）", "各段階に進んだ日で数えています。", daily(s), "wide"),
    card("メインの分類（診断の1位）", `診断まで進んだ ${fmtInt(s.totals.answered)} 人。うち「もやもや低め」${fmtInt(s.low_moyamoya)} 人。`, mainCategories(s)),
    card("分類ごとの平均スコア（0〜100）", "診断まで進んだ人の平均。", avgScores(s)),
    card("事前 → 事後の変化（平均・5段階）", "事後アンケートまで答えた人だけで比べています。", prePost(s.pre_post), "wide"),
    card("回答の分布", "左ほど否定的・少ない、右ほど肯定的・多い。", distributions(s), "wide"),
    card("事前：もやもやの原因（複数選択）", `事前アンケートに答えた ${fmtInt(s.totals.started)} 人。`, causes(s)),
    card("年代", undefined, ages(s)),
    card("よく出るタイプ（上位10）", undefined, types(s), "wide"),
    card(`感想（新しい順・最大50件）`, "自由記述です。個人が特定できる内容が含まれていないか注意して扱ってください。", comments(s), "wide"),
  );

  content.querySelectorAll<HTMLDetailsElement>("details[data-key]").forEach((d) => {
    if (open.has(d.dataset.key)) d.open = true;
  });
}

function card(title: string, note: string | undefined, body: HTMLElement, size?: "wide"): HTMLElement {
  const section = el("section", `card${size ? ` card--${size}` : ""}`);
  section.appendChild(el("h2", "card__title", title));
  if (note) section.appendChild(el("p", "card__note", note));
  section.appendChild(body);
  return section;
}

function kpis(s: AdminSummary): HTMLElement {
  const t = s.totals;
  const hasB = s.by_group.B.started > 0;
  const split = (k: keyof typeof t) => (hasB ? `A群 ${fmtInt(s.by_group.A[k])} ／ B群 ${fmtInt(s.by_group.B[k])}` : "");
  const row = el("div", "kpis");
  const tile = (label: string, value: string, sub: string) => {
    const box = el("div", "kpi");
    box.append(el("div", "kpi__label", label), el("div", "kpi__value", value), el("div", "kpi__sub", sub));
    row.appendChild(box);
  };
  tile("事前アンケート（開始）", fmtInt(t.started), split("started"));
  tile("診断まで", fmtInt(t.answered), [`開始の ${fmtPct(t.answered, t.started)}`, split("answered")].filter(Boolean).join("　"));
  tile("事後アンケートまで（完了）", fmtInt(t.completed), [`開始の ${fmtPct(t.completed, t.started)}`, split("completed")].filter(Boolean).join("　"));
  tile("今日の開始", fmtInt(s.daily.at(-1)?.started ?? 0), `完了 ${fmtInt(s.daily.at(-1)?.completed ?? 0)}`);
  return row;
}

/** 幅いっぱいのカードの中身の幅 (カードの左右の余白と枠 = 38px を引く) */
function chartWidth(): number {
  return content.clientWidth - 38;
}

// 画面幅が変わったら折れ線を描き直す (文字の大きさを保つため、拡大縮小はしない)
let lastWidth = 0;
let resizeTimer: number | undefined;
window.addEventListener("resize", () => {
  window.clearTimeout(resizeTimer);
  resizeTimer = window.setTimeout(() => {
    if (last && content?.isConnected && content.clientWidth !== lastWidth) {
      lastWidth = content.clientWidth;
      render(last);
    }
  }, 150);
});

function daily(s: AdminSummary): HTMLElement {
  const chart = lineChart(
    s.daily,
    (d) => `${Number(d.date.slice(5, 7))}/${Number(d.date.slice(8, 10))}`,
    [
      { label: "開始", color: "var(--series-1)", value: (d) => d.started },
      { label: "診断まで", color: "var(--series-2)", value: (d) => d.answered },
      { label: "完了", color: "var(--series-3)", value: (d) => d.completed },
    ],
    tooltip,
    "日別の件数の折れ線グラフ",
    chartWidth(),
  );
  chart.querySelector("details")?.setAttribute("data-key", "daily");
  return chart;
}

function mainCategories(s: AdminSummary): HTMLElement {
  const total = s.totals.answered;
  return barList(
    s.main_categories.map((m) => ({
      label: categoryName(m.category_id),
      value: m.count,
      display: `${fmtInt(m.count)}（${fmtPct(m.count, total)}）`,
    })),
    tooltip,
    { highlightTop: true },
  );
}

function avgScores(s: AdminSummary): HTMLElement {
  return barList(
    s.avg_scores.map((a) => ({
      label: categoryName(a.category_id),
      value: a.avg,
      display: a.avg === null ? "—" : a.avg.toFixed(1),
    })),
    tooltip,
    { max: 100 },
  );
}

function prePost(rows: PrePost[]): HTMLElement {
  if (rows.length === 0) return el("p", "empty", "事後アンケートまで答えた人はまだいません。");
  const table = el("table", "data-table data-table--prepost");
  const head = el("tr");
  for (const h of ["群", "人数", "項目", "事前", "事後", "差"]) head.appendChild(el("th", undefined, h));
  table.appendChild(el("thead")).appendChild(head);
  const body = el("tbody");
  for (const r of rows) {
    const items: [string, number | null, number | null][] = [
      ["説明できる", r.pre_explain, r.post_explain],
      ["つながりが分かる", r.pre_relation, r.post_relation],
    ];
    items.forEach(([name, pre, post], i) => {
      const tr = el("tr");
      if (i === 0) {
        const g = el("th", undefined, `${r.group}群`);
        g.rowSpan = items.length;
        const n = el("td", "num", fmtInt(r.n));
        n.rowSpan = items.length;
        tr.append(g, n);
      }
      const diff = pre !== null && post !== null ? post - pre : null;
      const diffCell = el("td", "num", diff === null ? "—" : `${diff > 0 ? "▲ +" : diff < 0 ? "▼ " : "± "}${diff.toFixed(2)}`);
      if (diff !== null && diff !== 0) diffCell.classList.add(diff > 0 ? "delta--up" : "delta--down");
      tr.append(
        el("td", undefined, name),
        el("td", "num", pre?.toFixed(2) ?? "—"),
        el("td", "num", post?.toFixed(2) ?? "—"),
        diffCell,
      );
      body.appendChild(tr);
    });
  }
  table.appendChild(body);
  const wrap = el("div", "table-scroll");
  wrap.appendChild(table);
  return wrap;
}

/** 選択肢 → 色。options は「左 (薄い) → 右 (濃い)」の順に渡す */
function levelsOf<T>(options: Option<T>[], steps: number[] = [1, 2, 3, 4, 5]): Level[] {
  return options.map((o, i) => ({
    label: o.label,
    color: `var(--seq-${steps[i]})`,
    ink: `var(--seq-ink-${steps[i]})`,
  }));
}

const ascending = <T>(options: Option<T>[]) => [...options].sort((a, b) => Number(a.value) - Number(b.value));

function distributions(s: AdminSummary): HTMLElement {
  const d = s.distributions;
  const counts = <T>(col: string, options: Option<T>[]) => options.map((o) => d[col]?.[String(o.value)] ?? 0);
  const group = (title: string, options: Option<number>[], rows: [string, string][], steps?: number[]) => {
    const box = el("div", "dist");
    box.appendChild(el("h3", "dist__title", title));
    box.appendChild(
      stackedBars(
        rows.map(([label, col]) => ({ label, counts: counts(col, options) })),
        levelsOf(options, steps),
        tooltip,
      ),
    );
    return box;
  };
  const wrap = el("div", "dists");
  wrap.append(
    group("もやもやの頻度（事前）", [...FREQUENCY_OPTIONS].reverse(), [["事前", "pre_frequency"]], [1, 2, 4, 5]),
    group("もやもやを説明できる", ascending(EXPLAIN_OPTIONS), [["事前", "pre_explain"], ["事後", "post_explain"]]),
    group("要因のつながりが分かる", ascending(UNDERSTAND_OPTIONS), [["事前", "pre_relation"], ["事後", "post_relation"]]),
    group("結果の受け止め（事後・A群のみ）", ascending(AGREE_OPTIONS), [["当てはまる", "post_fit"], ["気づきがあった", "post_discovery"]]),
  );
  return wrap;
}

function causes(s: AdminSummary): HTMLElement {
  const total = s.totals.started;
  const byId = new Map(s.pre_causes.map((c) => [c.cause_id, c.count]));
  return barList(
    CAUSE_OPTIONS.map((o) => {
      const n = byId.get(o.value) ?? 0;
      return { label: o.label, value: n, display: `${fmtInt(n)}（${fmtPct(n, total)}）` };
    }),
    tooltip,
  );
}

function ages(s: AdminSummary): HTMLElement {
  const dist = s.distributions.age_group ?? {};
  const total = Object.values(dist).reduce((a, b) => a + b, 0);
  return barList(
    AGE_OPTIONS.map((o) => {
      const n = dist[o.value] ?? 0;
      return { label: o.label, value: n, display: `${fmtInt(n)}（${fmtPct(n, total)}）` };
    }),
    tooltip,
  );
}

function types(s: AdminSummary): HTMLElement {
  if (s.result_types.length === 0) return el("p", "empty", "まだ診断結果がありません。");
  return barList(
    s.result_types.map((t) => {
      const cats = t.result_type_id.split("-").map((c) => categoryName(Number(c)));
      return {
        label: `${typeName(t.result_type_id) || t.result_type_id}`,
        value: t.count,
        display: `${fmtInt(t.count)}（${fmtPct(t.count, s.totals.answered)}）`,
        extra: [["タイプID", t.result_type_id], ["分類", cats.join("・")]],
      };
    }),
    tooltip,
  );
}

function comments(s: AdminSummary): HTMLElement {
  if (s.comments.length === 0) return el("p", "empty", "感想はまだありません。");
  const list = el("ul", "comments");
  for (const c of s.comments) {
    const li = el("li", "comment");
    const meta = el("div", "comment__meta");
    const type = c.result_type_id ? typeName(c.result_type_id) || c.result_type_id : "—";
    meta.textContent = `${fmtTime(c.post_at)}　${c.group}群　タイプ: ${type}`;
    // 本文は利用者の入力なので textContent で入れる (HTML として解釈させない)
    li.append(meta, el("p", "comment__body", c.comment));
    list.appendChild(li);
  }
  return list;
}
