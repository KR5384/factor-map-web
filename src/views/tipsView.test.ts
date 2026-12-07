import { readFileSync } from "node:fs";
import { describe, expect, it, vi } from "vitest";
import {
  buildHiddenMapSvg,
  chooseTipsMessage,
  formatJstHour,
  niceDomain,
  placeLabels,
  radiusOf,
  renderTipsView,
  TIPS_AFTER_QUESTION,
  type MessagePart,
} from "@/views/tipsView";
import type { HiddenMapCategory, HiddenMapResponse } from "@/api/apiClient";
import type { FactorMeta } from "@/engine/diagnose";

const factorMeta = (
  JSON.parse(readFileSync("public/questions.json", "utf-8")) as { factorMeta: FactorMeta[] }
).factorMeta;
const labelOf = (id: number) => factorMeta[id - 1].label;

/** 根拠②のスライドから読み取った値 (x = 事前に選んだ割合, y = 隠れ率, n = いちばん強く出た人数) */
const SLIDE: [number, number, number, number][] = [
  [1, 52, 26, 13],
  [2, 32, 61, 15],
  [3, 44, 26, 14],
  [4, 32, 35, 8],
  [5, 16, 58, 5],
  [6, 42, 36, 12],
  [7, 37, 36, 13],
  [8, 34, 50, 12],
  [9, 40, 42, 10],
  [10, 24, 59, 28],
];

function slideMap(): HiddenMapResponse {
  const meanX = SLIDE.reduce((s, r) => s + r[1], 0) / SLIDE.length;
  const meanY = SLIDE.reduce((s, r) => s + r[2], 0) / SLIDE.length;
  const categories: HiddenMapCategory[] = SLIDE.map(([id, x, y, n]) => ({
    category_id: id,
    pre_count: Math.round((x * 130) / 100),
    pre_rate: x,
    shown_count: 40,
    hidden_count: Math.round((y * 40) / 100),
    hidden_rate: y,
    main_count: n,
    zone: x < meanX && y >= meanY ? "hidden" : x >= meanX && y < meanY ? "aware" : null,
  }));
  return {
    generated_at: "2026-12-07T03:00:00Z",
    people: 130,
    min_people: 30,
    available: true,
    mean_pre_rate: meanX,
    mean_hidden_rate: meanY,
    categories,
  };
}

const text = (parts: MessagePart[]) => parts.map((p) => (typeof p === "string" ? p : p.strong)).join("");

describe("chooseTipsMessage", () => {
  it("集計が無い・人数不足なら no_data", () => {
    expect(chooseTipsMessage(null, [1], labelOf).variant).toBe("no_data");
    const few = { ...slideMap(), available: false, categories: [] };
    expect(chooseTipsMessage(few, [1], labelOf).variant).toBe("no_data");
  });

  it("分類を選んでいない (98・99) なら generic", () => {
    expect(chooseTipsMessage(slideMap(), [98], labelOf).variant).toBe("generic");
    expect(chooseTipsMessage(slideMap(), [99], labelOf).variant).toBe("generic");
  });

  it("選んだ分類がすべて自覚型なら aware。隠れ型でいちばん強く出た分類を紹介する", () => {
    const m = chooseTipsMessage(slideMap(), [1, 3, 6], labelOf);
    expect(m.variant).toBe("aware");
    expect(text(m.parts)).toContain("自覚しやすい");
    expect(text(m.parts)).toContain(`「${labelOf(10)}」`);
  });

  it("隠れ型を 1 つでも選んでいれば hidden。選んだ隠れ型の名前を出す", () => {
    const m = chooseTipsMessage(slideMap(), [1, 10], labelOf);
    expect(m.variant).toBe("hidden");
    expect(text(m.parts)).toBe(
      `あなたは「${labelOf(10)}」を選んでいます。多くの人が気づきにくい、隠れやすいもやもやに、すでに気づいているようです。`,
    );
    const two = chooseTipsMessage(slideMap(), [5, 10], labelOf);
    expect(text(two.parts)).toContain(`「${labelOf(5)}」「${labelOf(10)}」`);
  });

  it("どちらにも当たらない分類が混ざると other", () => {
    // 分類4 (他者比較) は平均より選ばれにくく、隠れ率も低い → どちらでもない
    const m = chooseTipsMessage(slideMap(), [1, 4], labelOf);
    expect(m.variant).toBe("other");
    expect(text(m.parts)).toContain(`「${labelOf(10)}」`);
  });

  it("隠れ型が 1 つも無ければ、分類名を出さない", () => {
    const map = slideMap();
    map.categories.forEach((c) => (c.zone = c.zone === "hidden" ? null : c.zone));
    expect(text(chooseTipsMessage(map, [1], labelOf).parts)).not.toContain("左上");
    expect(chooseTipsMessage(map, [4], labelOf).parts).toEqual([
      "自分では選ばなかったもやもやが、診断で見つかることがあります。",
    ]);
  });
});

describe("図の計算", () => {
  it("niceDomain は 10% 刻みで余白を取り、最低 20% 幅にする", () => {
    expect(niceDomain([16, 52])).toEqual({ min: 10, max: 60 });
    expect(niceDomain([50, 52])).toEqual({ min: 40, max: 60 });
    expect(niceDomain([99])).toEqual({ min: 80, max: 100 });
    expect(niceDomain([])).toEqual({ min: 0, max: 100 });
  });

  it("radiusOf は面積が人数に比例する", () => {
    expect(radiusOf(28, 28)).toBe(20);
    expect(radiusOf(0, 28)).toBe(5);
    expect(radiusOf(7, 28)).toBeCloseTo(12.5);
    expect(radiusOf(3, 0)).toBe(5);
  });

  it("placeLabels はまず円の下に置き、ほかの円にかかるなら別の場所に置く", () => {
    const bounds = { x1: 0, y1: 0, x2: 300, y2: 300 };
    const [alone] = placeLabels([{ id: 1, cx: 100, cy: 100, r: 10, text: "あいう", fontSize: 10 }], bounds);
    expect(alone).toEqual({ id: 1, x: 100, y: 123, anchor: "middle" });

    // 真下に別の円があると、1 つめのラベルは上へ。2 つめは下
    const [a, b] = placeLabels(
      [
        { id: 1, cx: 100, cy: 100, r: 10, text: "あいう", fontSize: 10 },
        { id: 2, cx: 100, cy: 130, r: 10, text: "かきく", fontSize: 10 },
      ],
      bounds,
    );
    expect(a.y).toBeLessThan(100);
    expect(b.y).toBeGreaterThan(140);
  });

  it("placeLabels は図の外にはみ出す場所を避ける", () => {
    const [p] = placeLabels([{ id: 1, cx: 50, cy: 290, r: 10, text: "あいう", fontSize: 10 }], { x1: 0, y1: 0, x2: 300, y2: 300 });
    expect(p.y).toBeLessThan(290);
  });
});

describe("buildHiddenMapSvg", () => {
  it("10 分類の円を描き、選んだ分類だけ色を付ける", () => {
    const svg = buildHiddenMapSvg(slideMap(), new Set([1, 3]), labelOf);
    expect(svg.querySelectorAll("circle")).toHaveLength(10);
    const mine = [...svg.querySelectorAll("circle.tips-map__bubble--mine")].map((c) => c.getAttribute("data-category-id"));
    expect(mine.sort()).toEqual(["1", "3"]);
    expect(svg.querySelector(".tips-map__zone--hidden")).not.toBeNull();
    expect(svg.getAttribute("role")).toBe("img");
  });

  it("結果に一度も出ていない分類 (隠れ率なし) は描かない", () => {
    const map = slideMap();
    map.categories[4].hidden_rate = null;
    expect(buildHiddenMapSvg(map, new Set(), labelOf).querySelectorAll("circle")).toHaveLength(9);
  });
});

describe("renderTipsView", () => {
  it("図・メッセージ・表・進むボタンを出し、見せたものを返す", () => {
    const container = document.createElement("div");
    document.body.appendChild(container);
    const onNext = vi.fn();
    const record = renderTipsView(container, { map: slideMap(), selectedCauses: [1, 3, 6], labelOf, onNext });

    expect(record).toEqual({ variant: "aware", snapshotAt: "2026-12-07T03:00:00Z" });
    expect(container.querySelector("h1")?.textContent).toBe("みんなの「隠れもやもや」マップ");
    expect(document.activeElement).toBe(container.querySelector("h1"));
    expect(container.querySelector("svg.tips-map")).not.toBeNull();
    expect(container.querySelectorAll(".tips-view__table tbody tr")).toHaveLength(10);
    expect(container.querySelector(".tips-view__message strong")?.textContent).toBe(labelOf(10));

    const button = container.querySelector<HTMLButtonElement>(".tips-view__next")!;
    expect(button.textContent).toBe(`${TIPS_AFTER_QUESTION + 1}問目へ進む`);
    button.click();
    expect(onNext).toHaveBeenCalledOnce();
    container.remove();
  });

  it("集計が取れなければ図を出さず、no_data を返す", () => {
    const container = document.createElement("div");
    const record = renderTipsView(container, { map: null, selectedCauses: [1], labelOf, onNext: () => {} });
    expect(record).toEqual({ variant: "no_data", snapshotAt: undefined });
    expect(container.querySelector("svg")).toBeNull();
    expect(container.querySelector(".tips-view__message")?.textContent).toContain("自分では選ばなかった");
  });
});

it("formatJstHour は日本時間の何時かを出す", () => {
  expect(formatJstHour("2026-12-07T03:00:00Z")).toBe("2026/12/7 12時");
  expect(formatJstHour("2026-12-06T16:30:00Z")).toBe("2026/12/7 1時");
});
