/**
 * 管理画面のグラフ部品 (依存ライブラリなし・DOM / SVG で描く)。
 *
 * - 横棒 (barList)        : 件数・平均の比較。値は棒の右に常に表示する
 * - 100% 積み上げ (stackedBars): 5段階などの回答分布。順序のある青の濃淡、凡例つき
 * - 折れ線 (lineChart)    : 日別の件数。カーソル位置の日の値を縦線＋ツールチップで出す。表でも見られる
 *
 * 色は admin.css のトークン (--series-* / --seq-*) を使う。文字の色は系列色にしない。
 */

const SVG_NS = "http://www.w3.org/2000/svg";

export function el<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  className?: string,
  text?: string,
): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}

function svg<K extends keyof SVGElementTagNameMap>(
  tag: K,
  attrs: Record<string, string | number> = {},
): SVGElementTagNameMap[K] {
  const node = document.createElementNS(SVG_NS, tag);
  for (const [k, v] of Object.entries(attrs)) node.setAttribute(k, String(v));
  return node;
}

export const fmtInt = (n: number): string => n.toLocaleString("ja-JP");
export const fmtPct = (part: number, whole: number): string =>
  whole > 0 ? `${Math.round((part / whole) * 1000) / 10}%` : "—";

// ============================================================
// ツールチップ (ページに 1 つ)
// ============================================================

export class Tooltip {
  readonly node: HTMLDivElement;

  constructor(parent: HTMLElement = document.body) {
    this.node = el("div", "tooltip");
    this.node.setAttribute("role", "tooltip");
    this.node.hidden = true;
    parent.appendChild(this.node);
  }

  show(clientX: number, clientY: number, title: string, lines: [string, string, string?][]): void {
    this.node.replaceChildren(el("div", "tooltip__title", title));
    for (const [label, value, swatch] of lines) {
      const row = el("div", "tooltip__row");
      if (swatch) {
        const dot = el("span", "tooltip__swatch");
        dot.style.background = swatch;
        row.appendChild(dot);
      }
      row.append(el("span", "tooltip__label", label), el("span", "tooltip__value", value));
      this.node.appendChild(row);
    }
    this.node.hidden = false;
    const { offsetWidth: w, offsetHeight: h } = this.node;
    const x = Math.min(clientX + 14, window.innerWidth - w - 8);
    const y = clientY + 14 + h > window.innerHeight ? clientY - h - 10 : clientY + 14;
    this.node.style.transform = `translate(${Math.max(8, x)}px, ${Math.max(8, y)}px)`;
  }

  hide(): void {
    this.node.hidden = true;
  }

  /** 要素にホバーしたら出す */
  attach(target: HTMLElement | SVGElement, content: () => [string, [string, string, string?][]]): void {
    target.addEventListener("pointermove", (e) => {
      const [title, lines] = content();
      this.show((e as PointerEvent).clientX, (e as PointerEvent).clientY, title, lines);
    });
    target.addEventListener("pointerleave", () => this.hide());
  }
}

// ============================================================
// 横棒
// ============================================================

export interface BarItem {
  label: string;
  value: number | null;
  /** 棒の右に出す文字 (省略時は値) */
  display?: string;
  /** ツールチップに足す行 */
  extra?: [string, string][];
  /** 棒の色 (省略時は --bar) */
  color?: string;
}

export function barList(
  items: BarItem[],
  tooltip: Tooltip,
  opts: { max?: number; highlightTop?: boolean } = {},
): HTMLElement {
  const max = opts.max ?? Math.max(1, ...items.map((i) => i.value ?? 0));
  const top = Math.max(...items.map((i) => i.value ?? 0));
  const list = el("div", "bars");
  for (const item of items) {
    const row = el("div", "bars__row");
    const track = el("div", "bars__track");
    const fill = el("div", "bars__fill");
    const v = item.value ?? 0;
    fill.style.width = `${(v / max) * 100}%`;
    if (opts.highlightTop && v > 0 && v === top) fill.classList.add("bars__fill--top");
    if (item.color) fill.style.background = item.color;
    if (v === 0) fill.hidden = true; // 0 は棒を出さない (数字だけ)
    track.appendChild(fill);
    const display = item.display ?? (item.value === null ? "—" : fmtInt(item.value));
    row.append(el("div", "bars__label", item.label), track, el("div", "bars__value", display));
    tooltip.attach(row, () => [item.label, [["値", display], ...(item.extra ?? [])]]);
    list.appendChild(row);
  }
  return list;
}

// ============================================================
// 100% 積み上げ (回答分布)
// ============================================================

export interface Level {
  label: string;
  /** CSS の色 (var(--seq-3) など) */
  color: string;
  /** 帯の中の文字色 */
  ink: string;
}

export interface StackRow {
  label: string;
  /** levels と同じ順の件数 */
  counts: number[];
}

export function stackedBars(rows: StackRow[], levels: Level[], tooltip: Tooltip): HTMLElement {
  const wrap = el("div", "stack");
  const legend = el("ul", "legend");
  for (const lv of levels) {
    const li = el("li", "legend__item");
    const sw = el("span", "legend__swatch");
    sw.style.background = lv.color;
    li.append(sw, document.createTextNode(lv.label));
    legend.appendChild(li);
  }
  wrap.appendChild(legend);

  for (const row of rows) {
    const total = row.counts.reduce((a, b) => a + b, 0);
    const line = el("div", "stack__row");
    const bar = el("div", "stack__bar");
    if (total === 0) bar.appendChild(el("span", "stack__empty", "回答なし"));
    row.counts.forEach((n, i) => {
      if (n === 0) return;
      const seg = el("div", "stack__seg");
      seg.style.flexGrow = String(n);
      seg.style.background = levels[i].color;
      seg.style.color = levels[i].ink;
      if (n / total >= 0.1) seg.textContent = fmtPct(n, total);
      tooltip.attach(seg, () => [
        row.label,
        [[levels[i].label, `${fmtInt(n)}件 (${fmtPct(n, total)})`, levels[i].color]],
      ]);
      bar.appendChild(seg);
    });
    line.append(el("div", "stack__label", row.label), bar, el("div", "stack__n", `n=${fmtInt(total)}`));
    wrap.appendChild(line);
  }
  return wrap;
}

// ============================================================
// クロス表 (ヒートマップ)
// ============================================================

/**
 * 行 × 列の人数を色の濃さで表す。セルには人数を必ず書く (色だけに頼らない)。
 * diagonal を true にすると、行と列が同じ値のセル (変わらなかった人) を枠で示す。
 */
export function heatmap(
  rowLabels: string[],
  colLabels: string[],
  matrix: number[][],
  tooltip: Tooltip,
  opts: { rowTitle: string; colTitle: string; diagonal?: boolean },
): HTMLElement {
  const max = Math.max(1, ...matrix.flat());
  const total = matrix.flat().reduce((a, b) => a + b, 0);
  const wrap = el("div", "heat-scroll");
  const table = el("table", "heat");
  const head = el("thead");
  const titleRow = el("tr");
  titleRow.append(el("th", "heat__corner"), Object.assign(el("th", "heat__axis", opts.colTitle), { colSpan: colLabels.length }));
  const colRow = el("tr");
  colRow.appendChild(el("th", "heat__axis heat__axis--row", opts.rowTitle));
  for (const c of colLabels) colRow.appendChild(Object.assign(el("th", "heat__col", c), { scope: "col" }));
  head.append(titleRow, colRow);
  table.appendChild(head);

  const body = el("tbody");
  matrix.forEach((cells, i) => {
    const tr = el("tr");
    tr.appendChild(Object.assign(el("th", "heat__row", rowLabels[i]), { scope: "row" }));
    cells.forEach((n, j) => {
      const td = el("td", "heat__cell", n === 0 ? "" : fmtInt(n));
      if (n > 0) {
        const step = Math.min(5, Math.max(1, Math.ceil((n / max) * 5)));
        td.style.background = `var(--seq-${step})`;
        td.style.color = `var(--seq-ink-${step})`;
      }
      if (opts.diagonal && i === j) td.classList.add("heat__cell--diag");
      tooltip.attach(td, () => [
        `${opts.rowTitle}「${rowLabels[i]}」→ ${opts.colTitle}「${colLabels[j]}」`,
        [["人数", `${fmtInt(n)}人 (${fmtPct(n, total)})`]],
      ]);
      tr.appendChild(td);
    });
    body.appendChild(tr);
  });
  table.appendChild(body);
  wrap.appendChild(table);
  return wrap;
}

// ============================================================
// 折れ線 (日別)
// ============================================================

export interface LineSeries<T> {
  label: string;
  color: string;
  value: (d: T) => number;
}

const Y_TICKS = 4;

/** 目盛り 4 本が整数のきりのよい値 (1, 2, 5 × 10^n) になる上限 */
export function niceMax(v: number): number {
  const raw = Math.max(1, v / Y_TICKS);
  const pow = 10 ** Math.floor(Math.log10(raw));
  const step = [1, 2, 5, 10].map((m) => m * pow).find((s) => s >= raw) ?? 10 * pow;
  return step * Y_TICKS;
}

/**
 * width は描く幅 (px)。拡大縮小すると文字の大きさが変わるので、表示する幅で描く
 * (画面幅が変わったら呼び出し側で描き直す)。
 */
export function lineChart<T>(
  data: T[],
  xLabel: (d: T) => string,
  series: LineSeries<T>[],
  tooltip: Tooltip,
  caption: string,
  width: number,
): HTMLElement {
  const W = Math.max(280, Math.round(width)), H = W < 500 ? 200 : 240, L = 36, R = 12, T = 12, B = 28;
  const pw = W - L - R, ph = H - T - B;
  const labelEvery = W < 500 ? 14 : 7;
  const yMax = niceMax(Math.max(0, ...data.flatMap((d) => series.map((s) => s.value(d)))));
  const x = (i: number) => L + (data.length <= 1 ? pw / 2 : (i / (data.length - 1)) * pw);
  const y = (v: number) => T + ph - (v / yMax) * ph;

  const wrap = el("div", "line");
  const legend = el("ul", "legend");
  for (const s of series) {
    const li = el("li", "legend__item");
    const sw = el("span", "legend__swatch legend__swatch--line");
    sw.style.background = s.color;
    li.append(sw, document.createTextNode(s.label));
    legend.appendChild(li);
  }

  const root = svg("svg", {
    viewBox: `0 0 ${W} ${H}`,
    width: W,
    height: H,
    class: "line__svg",
    role: "img",
    "aria-label": caption,
  });
  for (let k = 0; k <= Y_TICKS; k++) {
    const v = (yMax / Y_TICKS) * k;
    root.append(
      svg("line", { x1: L, x2: W - R, y1: y(v), y2: y(v), class: k === 0 ? "axis" : "grid" }),
      Object.assign(svg("text", { x: L - 6, y: y(v) + 4, class: "tick", "text-anchor": "end" }), {
        textContent: fmtInt(v),
      }),
    );
  }
  data.forEach((d, i) => {
    if ((data.length - 1 - i) % labelEvery !== 0) return; // 最新の日から一定の間隔で
    root.appendChild(
      Object.assign(svg("text", { x: x(i), y: H - 8, class: "tick", "text-anchor": "middle" }), {
        textContent: xLabel(d),
      }),
    );
  });
  for (const s of series) {
    const points = data.map((d, i) => `${x(i).toFixed(1)},${y(s.value(d)).toFixed(1)}`).join(" ");
    root.appendChild(svg("polyline", { points, fill: "none", stroke: s.color, class: "line__path" }));
  }

  const cross = svg("line", { y1: T, y2: T + ph, class: "crosshair", visibility: "hidden" });
  const dots = series.map((s) => svg("circle", { r: 4, fill: s.color, class: "line__dot", visibility: "hidden" }));
  const hit = svg("rect", { x: L, y: T, width: pw, height: ph, fill: "transparent" });
  root.append(cross, ...dots, hit);

  hit.addEventListener("pointermove", (e) => {
    const box = root.getBoundingClientRect();
    const px = ((e.clientX - box.left) / box.width) * W;
    const i = Math.max(0, Math.min(data.length - 1, Math.round(((px - L) / pw) * (data.length - 1))));
    const d = data[i];
    cross.setAttribute("x1", String(x(i)));
    cross.setAttribute("x2", String(x(i)));
    cross.setAttribute("visibility", "visible");
    series.forEach((s, k) => {
      dots[k].setAttribute("cx", String(x(i)));
      dots[k].setAttribute("cy", String(y(s.value(d))));
      dots[k].setAttribute("visibility", "visible");
    });
    tooltip.show(e.clientX, e.clientY, xLabel(d), series.map((s) => [s.label, `${fmtInt(s.value(d))}件`, s.color]));
  });
  hit.addEventListener("pointerleave", () => {
    cross.setAttribute("visibility", "hidden");
    dots.forEach((dot) => dot.setAttribute("visibility", "hidden"));
    tooltip.hide();
  });

  // 表で見る (色が見分けにくい場合・読み上げ用)
  const details = el("details", "table-view");
  details.appendChild(el("summary", undefined, "表で見る"));
  const table = el("table", "data-table");
  const head = el("tr");
  head.appendChild(el("th", undefined, "日付"));
  for (const s of series) head.appendChild(el("th", undefined, s.label));
  table.appendChild(el("thead")).appendChild(head);
  const body = el("tbody");
  for (const d of [...data].reverse()) {
    const tr = el("tr");
    tr.appendChild(el("th", undefined, xLabel(d)));
    for (const s of series) tr.appendChild(el("td", undefined, fmtInt(s.value(d))));
    body.appendChild(tr);
  }
  table.appendChild(body);
  details.appendChild(table);

  wrap.append(legend, root, details);
  return wrap;
}
