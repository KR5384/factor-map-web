/**
 * TipsView (診断の Tips「みんなの隠れもやもやマップ」)
 *
 * 20問目の「診断する」のあと、診断結果画面の前に 1 回だけ出す
 * (2026-12-07 決定、2026-12-09 に 10問目のあとから移動)。
 * 「事前アンケートでは選んでいなかったのに、診断では意外と当てはまる」ことを図で伝える。
 *
 * 図 (根拠②のスライドと同じ置き方):
 *   - 横軸     : 事前アンケートでその分類を選んだ人の割合
 *   - 縦軸     : 結果に出た人のうち、事前に選んでいなかった人の割合 (隠れ率)
 *   - 円の大きさ: いちばん強いもやもや (メインの分類) として出た人数
 *   - 色       : この人が事前アンケートで選んだ分類だけに付ける。ほかは灰色
 *   - 背景     : 隠れ型 (左上) / 自覚型 (右下)。境目は全分類の平均 (バックエンドが決める)
 * 数字は GET /api/v1/stats/hidden-map (1 時間ごとに集計) から取る。
 * 人数不足 (available = false) や取得失敗のときは図を出さず、一般的な文だけにする。
 *
 * 図の下のメッセージは、選んだ分類の位置で出し分ける ({@link chooseTipsMessage})。
 * 何を見せたかは {@link TipsRecord} として返し、API-02 で DB に残す。
 */

import type { HiddenMapCategory, HiddenMapResponse, TipsRecord, TipsVariant } from "@/api/apiClient";
import { focusViewHeading } from "@/views/a11y";

/** この問題番号のあとに Tips を出す (最後の問題なので、「診断する」のあと・結果の前)。 */
export const TIPS_AFTER_QUESTION = 20;

/** 図を出せないときと、集計を待つ間の見出し。 */
const FALLBACK_TITLE = "もうすぐ診断結果です";

/** 図の中に書く短い名前 (分類ID → 名前)。正式な名前は表とメッセージに出す。 */
export const SHORT_LABELS: Readonly<Record<number, string>> = {
  1: "時間・余白不足",
  2: "回復不足",
  3: "情報過多",
  4: "他者比較",
  5: "孤独",
  6: "将来不安",
  7: "コントロール",
  8: "理想とのギャップ",
  9: "反すう",
  10: "決められない",
};

const GENERIC_MESSAGE = "自分では選ばなかったもやもやが、診断で見つかることがあります。";

// ============================================================
// メッセージの出し分け (純粋関数)
// ============================================================

/** メッセージの 1 片。strong は太字で出す (分類名)。 */
export type MessagePart = string | { strong: string };

export interface TipsMessage {
  variant: TipsVariant;
  parts: MessagePart[];
}

/**
 * 図の下に出すメッセージを決める。
 *   - 図を出さない (人数不足・取得失敗)           → no_data : 一般的な文
 *   - 分類を選んでいない (98・99)                  → generic : 一般的な文
 *   - 隠れ型を 1 つ以上選んでいる                   → hidden  : すでに気づいている
 *   - 選んだ分類がすべて自覚型                      → aware   : 左上の分類を見るよう促す
 *   - どちらにも当たらない分類が混ざっている        → other   : 左上の分類を紹介する
 * 「左上の分類」は、隠れ型のうち、いちばん強く出た人数が最も多いもの。
 */
export function chooseTipsMessage(
  map: HiddenMapResponse | null,
  selectedCauses: readonly number[],
  labelOf: (categoryId: number) => string,
): TipsMessage {
  if (!map || !map.available) return { variant: "no_data", parts: [GENERIC_MESSAGE] };

  const picked = new Set(selectedCauses.filter((c) => c >= 1 && c <= 10));
  if (picked.size === 0) return { variant: "generic", parts: [GENERIC_MESSAGE] };

  const pickedCats = map.categories.filter((c) => picked.has(c.category_id));
  const pickedHidden = pickedCats.filter((c) => c.zone === "hidden");
  if (pickedHidden.length > 0) {
    return {
      variant: "hidden",
      parts: [
        "あなたは",
        ...pickedHidden.flatMap((c, i) => [i === 0 ? "「" : "」「", { strong: labelOf(c.category_id) }]),
        "」を選んでいます。多くの人が気づきにくい、隠れやすいもやもやに、すでに気づいているようです。",
      ],
    };
  }

  const topHidden = [...map.categories]
    .filter((c) => c.zone === "hidden")
    .sort((a, b) => b.main_count - a.main_count || a.category_id - b.category_id)[0];
  const example: MessagePart[] = topHidden
    ? ["左上の「", { strong: labelOf(topHidden.category_id) }, "」のように、自分では選ばれにくいのに、診断では出やすいもやもやもあります。"]
    : ["自分では選ばなかったもやもやが、診断で見つかることもあります。"];

  if (pickedCats.length > 0 && pickedCats.every((c) => c.zone === "aware")) {
    return { variant: "aware", parts: ["あなたが選んだもやもやは、多くの人が自覚しやすいものでした。", ...example] };
  }
  return { variant: "other", parts: topHidden ? example : [GENERIC_MESSAGE] };
}

// ============================================================
// 図 (SVG)
// ============================================================

const SVG_NS = "http://www.w3.org/2000/svg";
const W = 340;
const H = 300;
const PLOT = { left: 40, right: W - 8, top: 10, bottom: H - 42 };
const LABEL_FONT = 11;
const LABEL_FONT_SELECTED = 12;

interface Domain {
  min: number;
  max: number;
}

/** 値の範囲を 10% 刻みに広げる (最低 20% 幅、0〜100 に収める)。 */
export function niceDomain(values: number[]): Domain {
  if (values.length === 0) return { min: 0, max: 100 };
  let min = Math.max(0, Math.floor((Math.min(...values) - 5) / 10) * 10);
  let max = Math.min(100, Math.ceil((Math.max(...values) + 5) / 10) * 10);
  while (max - min < 20) {
    if (max < 100) max += 10;
    else min -= 10;
  }
  return { min, max };
}

/** 円の半径。いちばん大きい分類で 20px、0 人で 5px。面積が人数に比例するよう平方根を取る。 */
export function radiusOf(count: number, maxCount: number): number {
  if (maxCount <= 0) return 5;
  return 5 + 15 * Math.sqrt(count / maxCount);
}

export interface LabelInput {
  id: number;
  cx: number;
  cy: number;
  r: number;
  text: string;
  fontSize: number;
}

export interface LabelPlacement {
  id: number;
  x: number;
  y: number;
  anchor: "start" | "middle" | "end";
}

interface Box {
  x1: number;
  y1: number;
  x2: number;
  y2: number;
}

function overlapArea(a: Box, b: Box): number {
  const w = Math.min(a.x2, b.x2) - Math.max(a.x1, b.x1);
  const h = Math.min(a.y2, b.y2) - Math.max(a.y1, b.y1);
  return w > 0 && h > 0 ? w * h : 0;
}

/**
 * ラベルの置き場所を決める。下 → 上 → 右 → 左 → 斜め 4 方向 の順に試し、
 * ほかのラベル・ほかの円・obstacles (「隠れ型」などの文字)・図の外に重ならない最初の場所を選ぶ。
 * どこも重なるなら、重なりが最も小さい場所。文字の幅は全角 1 文字 = フォントの大きさとみなす。
 */
export function placeLabels(items: LabelInput[], bounds: Box, obstacles: Box[] = []): LabelPlacement[] {
  const placed: Box[] = [...obstacles];
  const circles: (Box & { id: number })[] = items.map((it) => ({
    id: it.id,
    x1: it.cx - it.r,
    y1: it.cy - it.r,
    x2: it.cx + it.r,
    y2: it.cy + it.r,
  }));

  return items.map((it) => {
    const w = it.text.length * it.fontSize;
    const h = it.fontSize;
    const gap = 3;
    const candidates: { x: number; y: number; anchor: LabelPlacement["anchor"]; box: Box }[] = [
      { x: it.cx, y: it.cy + it.r + gap + h, anchor: "middle", box: { x1: it.cx - w / 2, y1: it.cy + it.r + gap, x2: it.cx + w / 2, y2: it.cy + it.r + gap + h } },
      { x: it.cx, y: it.cy - it.r - gap, anchor: "middle", box: { x1: it.cx - w / 2, y1: it.cy - it.r - gap - h, x2: it.cx + w / 2, y2: it.cy - it.r - gap } },
      { x: it.cx + it.r + gap, y: it.cy + h / 3, anchor: "start", box: { x1: it.cx + it.r + gap, y1: it.cy - h / 2, x2: it.cx + it.r + gap + w, y2: it.cy + h / 2 } },
      { x: it.cx - it.r - gap, y: it.cy + h / 3, anchor: "end", box: { x1: it.cx - it.r - gap - w, y1: it.cy - h / 2, x2: it.cx - it.r - gap, y2: it.cy + h / 2 } },
    ];
    // 斜め (円の 45° の位置の外側)
    const d = it.r * 0.7 + gap;
    for (const [sx, sy] of [[1, 1], [-1, 1], [1, -1], [-1, -1]] as const) {
      const x = it.cx + sx * d;
      const top = sy > 0 ? it.cy + d : it.cy - d - h;
      candidates.push({
        x,
        y: top + h,
        anchor: sx > 0 ? "start" : "end",
        box: { x1: sx > 0 ? x : x - w, y1: top, x2: sx > 0 ? x + w : x, y2: top + h },
      });
    }

    const cost = (box: Box): number => {
      let c = 0;
      for (const p of placed) c += overlapArea(box, p) * 4;
      for (const ci of circles) if (ci.id !== it.id) c += overlapArea(box, ci);
      const outside =
        Math.max(0, bounds.x1 - box.x1) + Math.max(0, box.x2 - bounds.x2) +
        Math.max(0, bounds.y1 - box.y1) + Math.max(0, box.y2 - bounds.y2);
      return c + outside * h * 4;
    };

    let best = candidates[0];
    let bestCost = Infinity;
    for (const cand of candidates) {
      const c = cost(cand.box);
      if (c === 0) {
        best = cand;
        bestCost = 0;
        break;
      }
      if (c < bestCost) {
        best = cand;
        bestCost = c;
      }
    }
    placed.push(best.box);
    return { id: it.id, x: best.x, y: best.y, anchor: best.anchor };
  });
}

function svgEl<K extends keyof SVGElementTagNameMap>(
  tag: K,
  attrs: Record<string, string | number>,
  parent?: Element,
): SVGElementTagNameMap[K] {
  const el = document.createElementNS(SVG_NS, tag);
  for (const [k, v] of Object.entries(attrs)) el.setAttribute(k, String(v));
  parent?.appendChild(el);
  return el;
}

/** 隠れもやもやマップの SVG を作る。map.available が true のときだけ呼ぶ。 */
export function buildHiddenMapSvg(
  map: HiddenMapResponse,
  selected: ReadonlySet<number>,
  labelOf: (categoryId: number) => string,
): SVGSVGElement {
  const cats = map.categories.filter((c): c is HiddenMapCategory & { hidden_rate: number } => c.hidden_rate !== null);
  const xd = niceDomain(cats.map((c) => c.pre_rate));
  const yd = niceDomain(cats.map((c) => c.hidden_rate));
  const X = (v: number) => PLOT.left + ((v - xd.min) / (xd.max - xd.min)) * (PLOT.right - PLOT.left);
  const Y = (v: number) => PLOT.bottom - ((v - yd.min) / (yd.max - yd.min)) * (PLOT.bottom - PLOT.top);
  const maxMain = Math.max(0, ...cats.map((c) => c.main_count));

  const svg = svgEl("svg", {
    viewBox: `0 0 ${W} ${H}`,
    class: "tips-map",
    role: "img",
    "aria-labelledby": "tips-map-desc",
  });
  const desc = svgEl("desc", { id: "tips-map-desc" }, svg);
  desc.textContent =
    "もやもやの分類ごとに、事前アンケートで選んだ人の割合を横軸、選んでいないのに結果に出た人の割合を縦軸にした図。" +
    "数字は図の下の表にあります。";

  // 隠れ型 (左上) / 自覚型 (右下) の背景。文字の場所にはラベルを置かない
  const zoneLabelBoxes: Box[] = [];
  if (map.mean_pre_rate !== null && map.mean_hidden_rate !== null) {
    zoneLabelBoxes.push(
      { x1: PLOT.left + 4, y1: PLOT.top + 2, x2: PLOT.left + 42, y2: PLOT.top + 18 },
      { x1: PLOT.right - 42, y1: PLOT.bottom - 20, x2: PLOT.right - 4, y2: PLOT.bottom - 4 },
    );
    const mx = Math.min(Math.max(X(map.mean_pre_rate), PLOT.left), PLOT.right);
    const my = Math.min(Math.max(Y(map.mean_hidden_rate), PLOT.top), PLOT.bottom);
    svgEl("rect", { x: PLOT.left, y: PLOT.top, width: mx - PLOT.left, height: my - PLOT.top, class: "tips-map__zone tips-map__zone--hidden" }, svg);
    svgEl("rect", { x: mx, y: my, width: PLOT.right - mx, height: PLOT.bottom - my, class: "tips-map__zone tips-map__zone--aware" }, svg);
    svgEl("text", { x: PLOT.left + 6, y: PLOT.top + 14, class: "tips-map__zone-label tips-map__zone-label--hidden" }, svg).textContent = "隠れ型";
    svgEl("text", { x: PLOT.right - 6, y: PLOT.bottom - 8, "text-anchor": "end", class: "tips-map__zone-label tips-map__zone-label--aware" }, svg).textContent = "自覚型";
  }

  // 目盛り
  for (let v = yd.min; v <= yd.max; v += 10) {
    svgEl("line", { x1: PLOT.left, x2: PLOT.right, y1: Y(v), y2: Y(v), class: "tips-map__grid" }, svg);
    svgEl("text", { x: PLOT.left - 4, y: Y(v) + 3, "text-anchor": "end", class: "tips-map__tick" }, svg).textContent = `${v}%`;
  }
  for (let v = xd.min; v <= xd.max; v += 10) {
    svgEl("text", { x: X(v), y: PLOT.bottom + 13, "text-anchor": "middle", class: "tips-map__tick" }, svg).textContent = `${v}%`;
  }
  svgEl("line", { x1: PLOT.left, x2: PLOT.right, y1: PLOT.bottom, y2: PLOT.bottom, class: "tips-map__axis" }, svg);
  svgEl("text", { x: (PLOT.left + PLOT.right) / 2, y: PLOT.bottom + 30, "text-anchor": "middle", class: "tips-map__axis-label" }, svg).textContent =
    "事前アンケートで選んだ人の割合 →";
  const cy = (PLOT.top + PLOT.bottom) / 2;
  svgEl("text", { x: 10, y: cy, "text-anchor": "middle", transform: `rotate(-90 10 ${cy})`, class: "tips-map__axis-label" }, svg).textContent =
    "選んでいないのに結果に出た割合 →";

  // 円 (大きい順に描き、小さい円を上に重ねる)
  const geo = cats.map((c) => ({ c, cx: X(c.pre_rate), cy: Y(c.hidden_rate), r: radiusOf(c.main_count, maxMain) }));
  for (const g of [...geo].sort((a, b) => b.r - a.r)) {
    const isMine = selected.has(g.c.category_id);
    const circle = svgEl("circle", {
      cx: g.cx,
      cy: g.cy,
      r: g.r,
      class: isMine ? "tips-map__bubble tips-map__bubble--mine" : "tips-map__bubble",
      "data-category-id": g.c.category_id,
    }, svg);
    svgEl("title", {}, circle).textContent =
      `${labelOf(g.c.category_id)}${isMine ? "（あなたが選んだ）" : ""}：事前に選んだ割合 ${g.c.pre_rate}%、` +
      `選んでいないのに結果に出た割合 ${g.c.hidden_rate}%、いちばん強く出た人 ${g.c.main_count}人`;
  }

  // ラベル (あなたが選んだ分類 → 大きい円 の順に場所を取る)
  const order = [...geo].sort(
    (a, b) => Number(selected.has(b.c.category_id)) - Number(selected.has(a.c.category_id)) || b.r - a.r,
  );
  const placements = placeLabels(
    order.map((g) => ({
      id: g.c.category_id,
      cx: g.cx,
      cy: g.cy,
      r: g.r,
      text: SHORT_LABELS[g.c.category_id] ?? labelOf(g.c.category_id),
      fontSize: selected.has(g.c.category_id) ? LABEL_FONT_SELECTED : LABEL_FONT,
    })),
    { x1: PLOT.left, y1: PLOT.top, x2: PLOT.right, y2: PLOT.bottom },
    zoneLabelBoxes,
  );
  for (const p of placements) {
    const isMine = selected.has(p.id);
    svgEl("text", {
      x: p.x,
      y: p.y,
      "text-anchor": p.anchor,
      class: isMine ? "tips-map__label tips-map__label--mine" : "tips-map__label",
      "aria-hidden": "true",
    }, svg).textContent = SHORT_LABELS[p.id] ?? labelOf(p.id);
  }

  return svg;
}

// ============================================================
// 画面
// ============================================================

export interface TipsViewDeps {
  /** 集計。取得に失敗したときは null。 */
  map: HiddenMapResponse | null;
  /** この人が事前アンケートで選んだ原因 (分類ID 1〜10 と 98・99)。 */
  selectedCauses: readonly number[];
  /** 分類IDの正式な名前 (questions.json の factorMeta)。 */
  labelOf: (categoryId: number) => string;
  /** 「次の問題へ」を押したとき。 */
  onNext: () => void;
}

/** "2026-12-07T03:00:00Z" → "2026/12/7 12時" (日本時間) */
export function formatJstHour(iso: string): string {
  const d = new Date(new Date(iso).getTime() + 9 * 60 * 60 * 1000);
  if (Number.isNaN(d.getTime())) return "";
  return `${d.getUTCFullYear()}/${d.getUTCMonth() + 1}/${d.getUTCDate()} ${d.getUTCHours()}時`;
}

function appendParts(el: HTMLElement, parts: MessagePart[]): void {
  for (const part of parts) {
    if (typeof part === "string") {
      el.append(part);
    } else {
      const strong = document.createElement("strong");
      strong.textContent = part.strong;
      el.append(strong);
    }
  }
}

function buildTable(map: HiddenMapResponse, selected: ReadonlySet<number>, labelOf: (id: number) => string): HTMLElement {
  const details = document.createElement("details");
  details.className = "tips-view__table";
  const summary = document.createElement("summary");
  summary.textContent = "図の数字を表で見る";
  details.appendChild(summary);

  const table = document.createElement("table");
  const head = table.createTHead().insertRow();
  for (const h of ["分類", "事前に選んだ割合", "選んでいないのに結果に出た割合", "いちばん強く出た人"]) {
    const th = document.createElement("th");
    th.scope = "col";
    th.textContent = h;
    head.appendChild(th);
  }
  const body = table.createTBody();
  for (const c of map.categories) {
    const row = body.insertRow();
    const th = document.createElement("th");
    th.scope = "row";
    th.textContent = labelOf(c.category_id) + (selected.has(c.category_id) ? "（あなたが選んだ）" : "");
    row.appendChild(th);
    row.insertCell().textContent = `${c.pre_rate}%`;
    row.insertCell().textContent = c.hidden_rate === null ? "—" : `${c.hidden_rate}%`;
    row.insertCell().textContent = `${c.main_count}人`;
  }
  details.appendChild(table);
  return details;
}

/** 画面の上段に出す「Tips」の札 (電球アイコン＋Tips＋ひとこと)。 */
function buildTipsTag(): HTMLElement {
  const tag = document.createElement("p");
  tag.className = "tips-view__tag";

  const icon = document.createElementNS(SVG_NS, "svg");
  icon.setAttribute("viewBox", "0 0 24 24");
  icon.setAttribute("class", "tips-view__tag-icon");
  icon.setAttribute("aria-hidden", "true");
  svgEl("path", { d: "M9 18h6M10 21h4M12 3a6 6 0 0 0-3.6 10.8c.6.5 1 1.2 1 2V16h5.2v-.2c0-.8.4-1.5 1-2A6 6 0 0 0 12 3z" }, icon);

  const label = document.createElement("span");
  label.className = "tips-view__tag-label";
  label.textContent = "Tips";
  const sub = document.createElement("span");
  sub.className = "tips-view__tag-sub";
  sub.textContent = "結果の前に、ちょっとひと息";

  tag.append(icon, label, sub);
  return tag;
}

/** Tips 画面を描き、何を見せたかを返す。 */
export function renderTipsView(container: HTMLElement, deps: TipsViewDeps): TipsRecord {
  const { map, selectedCauses, labelOf, onNext } = deps;
  const message = chooseTipsMessage(map, selectedCauses, labelOf);
  const showMap = map !== null && map.available;
  const selected = new Set(selectedCauses.filter((c) => c >= 1 && c <= 10));

  const root = document.createElement("section");
  root.className = "view tips-view";
  root.setAttribute("aria-labelledby", "tips-view-title");

  root.appendChild(buildTipsTag());

  const title = document.createElement("h1");
  title.id = "tips-view-title";
  title.className = "view__title tips-view__title";
  title.textContent = showMap ? "みんなの「隠れもやもや」マップ" : FALLBACK_TITLE;
  root.appendChild(title);

  if (showMap) {
    const lead = document.createElement("p");
    lead.className = "tips-view__lead";
    lead.textContent = `これまでに診断した ${map.people}人の結果です。左上ほど、自分では選ばれにくいのに、診断では出やすいもやもやです。`;
    root.appendChild(lead);

    const legend = document.createElement("ul");
    legend.className = "tips-view__legend";
    const legendItems: [string, string][] =
      selected.size > 0
        ? [["tips-view__swatch--mine", "あなたが事前アンケートで選んだもやもや"], ["", "ほかのもやもや"]]
        : [["", "もやもやの分類"]];
    for (const [cls, text] of legendItems) {
      const li = document.createElement("li");
      const sw = document.createElement("span");
      sw.className = `tips-view__swatch ${cls}`.trim();
      sw.setAttribute("aria-hidden", "true");
      li.append(sw, text);
      legend.appendChild(li);
    }
    root.appendChild(legend);

    root.appendChild(buildHiddenMapSvg(map, selected, labelOf));
  }

  const msg = document.createElement("p");
  msg.className = "tips-view__message";
  appendParts(msg, message.parts);
  root.appendChild(msg);

  if (showMap) {
    const note = document.createElement("p");
    note.className = "tips-view__note";
    note.textContent = `円の大きさ＝いちばん強いもやもやとして出た人数。${formatJstHour(map.generated_at)}時点の集計です。`;
    root.appendChild(note);
    root.appendChild(buildTable(map, selected, labelOf));
  }

  const cta = document.createElement("div");
  cta.className = "tips-view__cta";
  const hint = document.createElement("p");
  hint.textContent = "あなたの結果には、どんなもやもやが出ているでしょうか。";
  const next = document.createElement("button");
  next.type = "button";
  next.className = "button tips-view__next";
  next.textContent = "診断結果を見る";
  next.addEventListener("click", () => onNext());
  cta.append(hint, next);
  root.appendChild(cta);

  container.replaceChildren(root);
  focusViewHeading(container);

  return { variant: message.variant, snapshotAt: showMap ? map.generated_at : undefined };
}

/** 集計を待つ間に出す画面。 */
export function renderTipsLoading(container: HTMLElement): void {
  const root = document.createElement("section");
  root.className = "view tips-view";
  root.setAttribute("aria-busy", "true");
  const title = document.createElement("h1");
  title.className = "view__title tips-view__title";
  title.textContent = FALLBACK_TITLE;
  const p = document.createElement("p");
  p.className = "tips-view__lead";
  p.setAttribute("role", "status");
  p.textContent = "みんなの結果を読み込んでいます…";
  root.append(buildTipsTag(), title, p);
  container.replaceChildren(root);
  focusViewHeading(container);
}
