/**
 * 管理画面「事前 ⇔ 事後の比較」。
 *
 * 事前・事後の両方に答えた同じ人どうしで、P1/A1「説明できる」、P2/A2「つながりが分かる」、
 * P4/A5「次に何をしたらいいか分かる」(2026-12 追加) を比べる。
 *   - 平均の変化 (95% 信頼区間)・効果量・上がった/変わらない/下がった人の割合
 *   - 同じ人の事前・事後の分布、変化の幅の分布、事前 × 事後のクロス表
 *   - A群 (結果を見てから答える) と B群 (見る前に答える) の比較、年代別
 */

import type { PairedBlock, PairedGroup, PairedItem, PairedKey } from "./adminApi";
import { barList, el, fmtInt, fmtPct, heatmap, stackedBars, type Level, type Tooltip } from "./charts";
import { AGE_OPTIONS, EXPLAIN_OPTIONS, UNDERSTAND_OPTIONS, type Option } from "@/store/surveyStore";

type ItemDef = { key: PairedKey; title: string; short: string; options: Option<number>[] };

const ITEMS: ItemDef[] = [
  { key: "explain", title: "もやもやを説明できる（P1 → A1）", short: "説明できる", options: EXPLAIN_OPTIONS },
  { key: "relation", title: "要因のつながりが分かる（P2 → A2）", short: "つながりが分かる", options: UNDERSTAND_OPTIONS },
  // 2026-12 追加。追加前の回答は含まれないので、人数は上の 2 項目より少なくなる
  {
    key: "next_step",
    title: "次に何をしたらいいか分かる（P4 → A5）",
    short: "次に何をしたらいいか分かる",
    options: UNDERSTAND_OPTIONS,
  },
];

/**
 * API が返した項目だけを表示する。
 * web を先にデプロイして API がまだ next_step を返さない間も、管理画面が落ちないようにするため。
 */
export function availableItems(detail: Record<PairedGroup, PairedBlock>): ItemDef[] {
  return ITEMS.filter((item) => detail.all.items[item.key] !== undefined);
}

const GROUPS: { key: PairedGroup; label: string }[] = [
  { key: "all", label: "全体" },
  { key: "A", label: "A群" },
  { key: "B", label: "B群" },
];

/** 人数がこれより少ないと、数値がぶれやすいと注意を出す */
const SMALL_N = 30;

export function fmtDelta(v: number | null): string {
  if (v === null) return "—";
  if (v === 0) return "±0.00";
  return `${v > 0 ? "+" : "−"}${Math.abs(v).toFixed(2)}`;
}

/** 効果量 dz の大きさの目安 (Cohen) */
export function effectLabel(d: number | null): string {
  if (d === null) return "—";
  const a = Math.abs(d);
  const size = a < 0.2 ? "ごく小さい" : a < 0.5 ? "小さい" : a < 0.8 ? "中くらい" : "大きい";
  return d < 0 && a >= 0.2 ? `${size}（下がる方向）` : size;
}

function deltaClass(v: number | null): string {
  return v === null || v === 0 ? "" : v > 0 ? "delta--up" : "delta--down";
}

function deltaText(v: number | null): string {
  if (v === null) return "—";
  return `${v > 0 ? "▲ " : v < 0 ? "▼ " : ""}${fmtDelta(v)}`;
}

/**
 * hasB が false (B群を使っていない) の間は、対象の切り替えを出さず全体だけを表示する。
 */
export function prePostSection(
  detail: Record<PairedGroup, PairedBlock>,
  selected: PairedGroup,
  onGroup: (g: PairedGroup) => void,
  tooltip: Tooltip,
  hasB: boolean,
): HTMLElement {
  const wrap = el("div", "pp");
  const group: PairedGroup = hasB ? selected : "all";
  const block = detail[group];
  if (hasB) wrap.appendChild(groupSwitcher(detail, group, onGroup));

  if (block.n === 0) {
    wrap.appendChild(el("p", "empty", "事後アンケートまで答えた人はまだいません。"));
    return wrap;
  }
  if (block.n < SMALL_N) {
    wrap.appendChild(
      el("p", "pp__caution", `⚠ ${fmtInt(block.n)}人と少ないため、平均や割合は大きくぶれます。信頼区間の幅も参考にしてください。`),
    );
  }

  const items = availableItems(detail);
  for (const item of items) wrap.appendChild(itemBlock(item, block.items[item.key], tooltip));

  if (hasB && detail.A.n > 0 && detail.B.n > 0) wrap.appendChild(groupComparison(detail, items));
  wrap.appendChild(byAge(block, items));
  return wrap;
}

function groupSwitcher(
  detail: Record<PairedGroup, PairedBlock>,
  group: PairedGroup,
  onGroup: (g: PairedGroup) => void,
): HTMLElement {
  const switcher = el("fieldset", "segmented");
  switcher.appendChild(el("legend", "segmented__legend", "対象"));
  for (const g of GROUPS) {
    const label = el("label", "segmented__option");
    const input = el("input");
    input.type = "radio";
    input.name = "pp-group";
    input.value = g.key;
    input.checked = g.key === group;
    input.addEventListener("change", () => input.checked && onGroup(g.key));
    label.append(input, el("span", undefined, `${g.label}（${fmtInt(detail[g.key].n)}人）`));
    switcher.appendChild(label);
  }
  return switcher;
}

// ------------------------------------------------------------ 1 項目分
function itemBlock(
  def: ItemDef,
  it: PairedItem,
  tooltip: Tooltip,
): HTMLElement {
  const box = el("section", "pp-item");
  box.appendChild(el("h3", "pp-item__title", def.title));

  // 数値のまとめ
  const stats = el("div", "pp-stats");
  const stat = (label: string, value: string, sub: string, cls = "") => {
    const s = el("div", "pp-stat");
    s.append(el("div", "pp-stat__label", label), el("div", `pp-stat__value ${cls}`, value), el("div", "pp-stat__sub", sub));
    stats.appendChild(s);
  };
  stat("平均（事前 → 事後）", `${it.pre_mean?.toFixed(2) ?? "—"} → ${it.post_mean?.toFixed(2) ?? "—"}`, `5段階・${fmtInt(it.n)}人`);
  stat(
    "平均の変化",
    deltaText(it.change_mean),
    it.ci_low === null ? "信頼区間は2人以上で計算" : `95%信頼区間 ${fmtDelta(it.ci_low)} 〜 ${fmtDelta(it.ci_high)}`,
    deltaClass(it.change_mean),
  );
  stat("効果量 dz", it.effect_size === null ? "—" : it.effect_size.toFixed(2), effectLabel(it.effect_size));
  stat(
    "上がった人",
    fmtPct(it.improved, it.n),
    `変わらない ${fmtPct(it.same, it.n)}・下がった ${fmtPct(it.worsened, it.n)}`,
  );
  box.appendChild(stats);

  const grid = el("div", "pp-grid");

  // 左: 分布と変化の幅
  const left = el("div");
  left.appendChild(el("h4", "pp-sub", "回答の分布（同じ人の事前・事後）"));
  const options = [...def.options].sort((a, b) => a.value - b.value);
  const levels: Level[] = options.map((o, i) => ({
    label: `${o.value} ${o.label}`,
    color: `var(--seq-${i + 1})`,
    ink: `var(--seq-ink-${i + 1})`,
  }));
  left.appendChild(
    stackedBars(
      [
        { label: "事前", counts: it.pre_dist },
        { label: "事後", counts: it.post_dist },
      ],
      levels,
      tooltip,
    ),
  );
  left.appendChild(el("h4", "pp-sub", "1人ごとの変化の幅"));
  const steps = [4, 3, 2, 1, 0, -1, -2, -3, -4];
  left.appendChild(
    barList(
      steps.map((k) => {
        const n = it.change_hist[String(k)] ?? 0;
        return {
          label: k === 0 ? "変わらない" : `${k > 0 ? "+" : "−"}${Math.abs(k)}段階`,
          value: n,
          display: `${fmtInt(n)}人（${fmtPct(n, it.n)}）`,
          color: k > 0 ? "var(--pos)" : k < 0 ? "var(--neg)" : "var(--zero)",
        };
      }),
      tooltip,
    ),
  );
  grid.appendChild(left);

  // 右: クロス表
  const right = el("div");
  right.appendChild(el("h4", "pp-sub", "事前 × 事後のクロス表（人数）"));
  const nums = options.map((o) => String(o.value));
  right.appendChild(heatmap(nums, nums, it.matrix, tooltip, { rowTitle: "事前", colTitle: "事後", diagonal: true }));
  right.appendChild(
    el(
      "p",
      "pp-note",
      `枠のセルは変わらなかった人、右上は上がった人、左下は下がった人。${options.map((o) => `${o.value}=${o.label}`).join("、")}`,
    ),
  );
  grid.appendChild(right);

  box.appendChild(grid);
  return box;
}

// ------------------------------------------------------------ A群 × B群
function groupComparison(detail: Record<PairedGroup, PairedBlock>, items: ItemDef[]): HTMLElement {
  const box = el("section", "pp-item");
  box.appendChild(el("h3", "pp-item__title", "A群とB群の比較"));
  box.appendChild(
    el(
      "p",
      "pp-note",
      "A群は結果を見てから、B群は結果を見る前に事後アンケートに答えます。A群の変化からB群の変化を引いた差が、結果を見たことによる変化の目安です。",
    ),
  );
  const table = el("table", "data-table");
  const head = el("tr");
  for (const h of ["項目", "A群の変化", "B群の変化", "差（A − B）"]) head.appendChild(el("th", undefined, h));
  table.appendChild(el("thead")).appendChild(head);
  const body = el("tbody");
  for (const item of items) {
    const a = detail.A.items[item.key];
    const b = detail.B.items[item.key];
    const diff = a.change_mean !== null && b.change_mean !== null ? Math.round((a.change_mean - b.change_mean) * 100) / 100 : null;
    const tr = el("tr");
    tr.append(
      el("th", undefined, item.short),
      el("td", `num ${deltaClass(a.change_mean)}`, `${deltaText(a.change_mean)}（${fmtInt(a.n)}人）`),
      el("td", `num ${deltaClass(b.change_mean)}`, `${deltaText(b.change_mean)}（${fmtInt(b.n)}人）`),
      el("td", `num ${deltaClass(diff)}`, deltaText(diff)),
    );
    body.appendChild(tr);
  }
  table.appendChild(body);
  const scroll = el("div", "table-scroll");
  scroll.appendChild(table);
  box.appendChild(scroll);
  return box;
}

// ------------------------------------------------------------ 年代別
function byAge(block: PairedBlock, items: ItemDef[]): HTMLElement {
  const box = el("section", "pp-item");
  box.appendChild(el("h3", "pp-item__title", "年代別の変化"));
  const table = el("table", "data-table");
  const head = el("tr");
  for (const h of ["年代", "人数", ...items.flatMap((item) => [`${item.short}（事前 → 事後）`, "変化"])]) {
    head.appendChild(el("th", undefined, h));
  }
  table.appendChild(el("thead")).appendChild(head);
  const body = el("tbody");
  for (const row of block.by_age) {
    const label = AGE_OPTIONS.find((o) => o.value === row.age_group)?.label ?? "未選択";
    const tr = el("tr");
    tr.append(el("th", undefined, label), el("td", "num", fmtInt(row.explain.n)));
    for (const { key } of items) {
      const r = row[key];
      tr.append(
        el("td", "num", r.n ? `${r.pre_mean?.toFixed(2)} → ${r.post_mean?.toFixed(2)}` : "—"),
        el("td", `num ${deltaClass(r.change_mean)}`, deltaText(r.change_mean)),
      );
    }
    body.appendChild(tr);
  }
  table.appendChild(body);
  const scroll = el("div", "table-scroll");
  scroll.appendChild(table);
  box.appendChild(scroll);
  return box;
}
