import { readFileSync } from "node:fs";
import { beforeEach, describe, expect, it } from "vitest";
import {
  LOW_MOYAMOYA_MESSAGE,
  NO_MOYAMOYA_MESSAGE,
  createResultView,
} from "@/views/resultView";
import { createMapRenderer } from "@/views/mapRenderer";
import { parseTypeCatalog } from "@/engine/typeCatalog";
import type { ApiClient, FactorAnalysisResponse, RankedCategory } from "@/api/apiClient";
import type { DiagnosisStore } from "@/store/diagnosisStore";
import type { FactorMeta } from "@/engine/diagnose";

const factorMeta = (
  JSON.parse(readFileSync("public/questions.json", "utf-8")) as { factorMeta: FactorMeta[] }
).factorMeta;
const typeCatalog = parseTypeCatalog(JSON.parse(readFileSync("public/types.json", "utf-8")));

const ranked = (items: [number, number][]): RankedCategory[] =>
  items.map(([category_id, score], i) => ({ rank: i + 1, category_id, score }));

function response(scores: number[], extra: Partial<FactorAnalysisResponse>): FactorAnalysisResponse {
  return {
    diagnosis_id: "d-1",
    scoring_version: "2026-11-20-v2",
    scores: scores.map((score, i) => ({ category_id: i + 1, score })),
    circles: [],
    type_categories: [],
    main_category_id: null,
    result_type_id: null,
    low_moyamoya: false,
    links: [],
    ...extra,
  };
}

/** API-02 が data を返す前提で結果画面を描く。 */
async function render(
  data: FactorAnalysisResponse,
  extra: Partial<Parameters<typeof createResultView>[1]> = {}
): Promise<HTMLElement> {
  const container = document.createElement("div");
  const store = { snapshot: () => ({}), getSessionId: () => "s-1" } as unknown as DiagnosisStore;
  const apiClient = {
    postDiagnosis: async () => ({ ok: true, data }),
  } as unknown as ApiClient;
  const view = createResultView(container, {
    store,
    factorMeta,
    typeCatalog,
    apiClient,
    mapRenderer: createMapRenderer(),
    getDiagnosisId: () => "d-1",
    navigateToPostSurvey: () => {},
    navigateToTop: () => {},
    ...extra,
  });
  await view.enter();
  return container;
}

const text = (root: HTMLElement, selector: string) => root.querySelector(selector)?.textContent ?? null;

beforeEach(() => localStorage.clear());

describe("結果画面", () => {
  it("円5つ・タイプの円だけ色を変える・タイプどうしに線1本・タイプ名とひとこと解説", async () => {
    const root = await render(
      response([45, 30, 82, 20, 10, 66, 15, 25, 74, 68], {
        circles: ranked([[3, 82], [9, 74], [10, 68], [6, 66], [1, 45]]),
        type_categories: ranked([[3, 82], [9, 74]]),
        main_category_id: 3,
        result_type_id: "03-09",
        links: [{ from: 3, to: 9 }],
      })
    );

    expect(root.querySelectorAll(".bubble")).toHaveLength(5);
    expect(
      [...root.querySelectorAll(".bubble--type")].map((g) => (g as SVGGElement).dataset.factorId)
    ).toEqual(["info_overload", "rumination"]);
    expect(root.querySelectorAll(".map-link")).toHaveLength(1);

    const entry = typeCatalog.get("03-09")!;
    expect(text(root, ".result-view__headline-lead")).toBe("2つの組み合わせ");
    expect(text(root, ".result-view__headline-name")).toBe(entry.name);
    expect(text(root, ".result-view__headline-desc")).toBe(entry.description);
    // 円には「/」より前の短いラベルと点数を出す。
    const top = root.querySelector('.bubble[data-factor-id="info_overload"]')!;
    expect(top.querySelector(".bubble__label")?.textContent).toBe("情報過多");
    expect(top.querySelector(".bubble__score")?.textContent).toBe("82");
    expect(root.querySelectorAll(".factor-details > li")).toHaveLength(5);
    // 画面の主見出しは h1。タイプの要因には文字の印も付ける (色だけに頼らない)。
    expect(text(root, "h1")).toBe("診断結果");
    expect(root.querySelectorAll(".factor__type-tag")).toHaveLength(2);
    // 説明は最初は全部閉じておき、見出しのボタンで開く (2026-12-16 決定)。
    const bodies = [...root.querySelectorAll<HTMLElement>(".factor__body")];
    expect(bodies).toHaveLength(5);
    expect(bodies.every((b) => b.hidden)).toBe(true);
    const toggles = root.querySelectorAll<HTMLButtonElement>(".factor__label > .factor__toggle");
    expect(toggles).toHaveLength(5);
    const toggle = toggles[0]!;
    const body = root.querySelector<HTMLElement>(`#${toggle.getAttribute("aria-controls")}`)!;
    expect(toggle.getAttribute("aria-expanded")).toBe("false");
    toggle.click();
    expect(body.hidden).toBe(false);
    expect(toggle.getAttribute("aria-expanded")).toBe("true");
    // 閉じていても、印とスコアは見えている
    expect(root.querySelector('.factor[data-factor-id="rumination"] .factor__meta .factor__type-tag')).not.toBeNull();
    // すべて開く → 全部開いたら「すべて閉じる」
    const all = root.querySelector<HTMLButtonElement>(".factor-tools__all")!;
    expect(all.textContent).toBe("すべて開く");
    all.click();
    expect(bodies.every((b) => !b.hidden)).toBe(true);
    expect(all.textContent).toBe("すべて閉じる");
    all.click();
    expect(bodies.every((b) => b.hidden)).toBe(true);
    expect(root.querySelector(".moyamoya-map")?.getAttribute("aria-label")).toContain(
      "タイプを決めた要因は 情報過多/認知負荷、反すう/考え続ける状態。"
    );
    // 要因詳細の見出しは表示名、その下に単独タイプ名を添える。
    const heading = root.querySelector('.factor[data-factor-id="info_overload"] .factor__name')!;
    expect(heading.firstChild?.textContent).toBe("情報過多/認知負荷");
    expect(heading.querySelector(".factor__sub")?.textContent).toBe(typeCatalog.get("03")!.name);
    expect(root.querySelector(".result-view__low")).toBeNull();
  });

  it("3つのタイプは線3本、「3つの組み合わせ」とタイプ名", async () => {
    const root = await render(
      response([10, 10, 80, 10, 75, 10, 10, 10, 72, 10], {
        circles: ranked([[3, 80], [5, 75], [9, 72]]),
        type_categories: ranked([[3, 80], [5, 75], [9, 72]]),
        main_category_id: 3,
        result_type_id: "03-05-09",
        links: [
          { from: 3, to: 5 },
          { from: 3, to: 9 },
          { from: 5, to: 9 },
        ],
      })
    );
    expect(root.querySelectorAll(".map-link")).toHaveLength(3);
    expect(text(root, ".result-view__headline-lead")).toBe("3つの組み合わせ");
    expect(text(root, ".result-view__headline-name")).toBe(typeCatalog.get("03-05-09")!.name);
  });

  it("もやもやが少ない人は「もやもやは少なめです」とタイプ1つ、線なし", async () => {
    const root = await render(
      response([10, 40, 0, 0, 0, 0, 0, 0, 0, 0], {
        circles: ranked([[2, 40]]),
        type_categories: ranked([[2, 40]]),
        main_category_id: 2,
        result_type_id: "02",
        low_moyamoya: true,
      })
    );
    expect(text(root, ".result-view__low")).toBe(LOW_MOYAMOYA_MESSAGE);
    expect(text(root, ".result-view__headline-name")).toBe(typeCatalog.get("02")!.name);
    expect(root.querySelectorAll(".map-link")).toHaveLength(0);
  });

  it("全部0点は、タイプも円も出さず、その旨の文と事後アンケートへの導線だけ", async () => {
    const root = await render(response(Array(10).fill(0), { low_moyamoya: true }));
    expect(text(root, ".result-view__none")).toBe(NO_MOYAMOYA_MESSAGE);
    expect(root.querySelector(".result-view__headline")).toBeNull();
    expect(root.querySelector(".bubble")).toBeNull();
    expect(root.querySelector(".factor-details")).toBeNull();
    expect(root.querySelector(".result-view__next")).not.toBeNull();
  });
});

describe("結果画面の下のボタン", () => {
  const typed = response([10, 10, 80, 10, 75, 10, 10, 10, 72, 10], {
    circles: ranked([[3, 80], [5, 75], [9, 72]]),
    type_categories: ranked([[3, 80], [5, 75], [9, 72]]),
    main_category_id: 3,
    result_type_id: "03-05-09",
  });

  it("カードを出せるタイプなら「次へ進む」で次の一歩の画面へ。タイプも知らせる", async () => {
    const calls: string[] = [];
    const root = await render(typed, {
      canShowNextAction: () => true,
      navigateToNextAction: (t) => calls.push(`next:${t}`),
      navigateToPostSurvey: () => calls.push("post"),
      onTypeDecided: (t) => calls.push(`type:${t}`),
    });
    const button = root.querySelector<HTMLButtonElement>(".result-view__next")!;
    expect(button.textContent).toBe("次へ進む");
    button.click();
    expect(calls).toEqual(["type:03-05-09", "next:03-05-09"]);
  });

  it("カードを出せないときは、これまでどおり事後アンケートへ", async () => {
    const calls: string[] = [];
    const root = await render(typed, {
      canShowNextAction: () => false,
      navigateToPostSurvey: () => calls.push("post"),
    });
    const button = root.querySelector<HTMLButtonElement>(".result-view__next")!;
    expect(button.textContent).toBe("事後アンケートへ進む");
    button.click();
    expect(calls).toEqual(["post"]);
  });

  it("全部0点はタイプ null を知らせ、事後アンケートへ", async () => {
    const types: (string | null)[] = [];
    const root = await render(response(Array(10).fill(0), { low_moyamoya: true }), {
      canShowNextAction: () => true,
      onTypeDecided: (t) => types.push(t),
    });
    expect(types).toEqual([null]);
    expect(root.querySelector(".result-view__next")?.textContent).toBe("事後アンケートへ進む");
  });
});