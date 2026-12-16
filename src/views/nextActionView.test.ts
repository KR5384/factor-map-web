import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { renderNextActionView } from "@/views/nextActionView";
import { parseNextCards } from "@/engine/nextCards";
import type { ApiClient } from "@/api/apiClient";
import type { ApiResponse } from "@/models/types";
import type { NextCardChoice, NextCardStatsResponse } from "@/api/apiClient";

const catalog = parseNextCards(JSON.parse(readFileSync("public/next-cards.json", "utf-8")));
const TYPE = "03-05-09";
const cards = catalog.cardsFor(TYPE); // 9, 10, 6, 4, 17

function stats(available: boolean): NextCardStatsResponse {
  return {
    generated_at: "2026-12-16T03:00:00Z",
    type_id: TYPE,
    people: available ? 128 : 12,
    min_people: 30,
    available,
    cards: available
      ? [9, 10, 6, 4, 17].map((card_id, i) => ({ card_id, count: 0, rate: [34, 27, 18, 12, 9][i] }))
      : [],
  };
}

/** 画面を描き、割合の応答が届くまで待つ。 */
async function render(res: ApiResponse<NextCardStatsResponse>, initial?: NextCardChoice) {
  const container = document.createElement("div");
  document.body.replaceChildren(container);
  let choice = initial;
  const calls: string[] = [];
  const apiClient = { getNextCardStats: async () => res } as unknown as ApiClient;
  renderNextActionView(container, {
    apiClient,
    typeId: TYPE,
    typeName: "画面を見すぎるひと思案",
    cards,
    getChoice: () => choice,
    setChoice: (c) => (choice = c),
    navigateToResult: () => calls.push("result"),
    navigateToPostSurvey: () => calls.push("post"),
  });
  await new Promise((r) => setTimeout(r, 0));
  const texts = (selector: string) => [...container.querySelectorAll(selector)].map((e) => e.textContent);
  const chooseButtons = () => [...container.querySelectorAll<HTMLButtonElement>(".next-card__choose")];
  return { container, calls, texts, chooseButtons, getChoice: () => choice };
}

describe("次の一歩カード画面", () => {
  it("5 枚に系統・カード名・問いかけを最初から出し、割合も選ぶ前から出す", async () => {
    const { container, texts } = await render({ ok: true, data: stats(true) });
    expect(container.querySelector("h1")?.textContent).toBe("次の一歩を選んでみましょう（任意）");
    expect(container.querySelector(".next-action__type")?.textContent).toBe("画面を見すぎるひと思案 のあなたへ");
    expect(texts(".next-card__name")).toEqual(["頭の外に書き出す", "強まる場面を観察する", "半分だけ話してみる", "終わりの線を引く", "入ってくる量を絞る"]);
    expect(texts(".next-card__family")[0]).toBe("眺める");
    expect(texts(".next-card__prompt")[2]).toBe("全部じゃなくていい。話せそうな半分は何？");
    expect(texts(".next-card__rate-num")).toEqual(["34%", "27%", "18%", "12%", "9%"]);
    expect(texts(".next-card__choose")).toEqual(Array(5).fill("このカードを選ぶ"));
    expect(container.querySelector(".next-action__summary")?.textContent).toContain("128人");
    expect(container.querySelectorAll(".next-action__dot")).toHaveLength(5);
  });

  it("選ぶと選択中になり、ほかは「選び直す」。割合を見せた時刻も残す", async () => {
    const { container, chooseButtons, getChoice, texts } = await render({ ok: true, data: stats(true) });
    chooseButtons()[2].click();
    expect(getChoice()).toEqual({ cardId: 6, snapshotAt: "2026-12-16T03:00:00Z" });
    expect(chooseButtons()[2].getAttribute("aria-pressed")).toBe("true");
    expect(texts(".next-card__choose")).toEqual([
      "このカードに選び直す", "このカードに選び直す", "✓ 選択中", "このカードに選び直す", "このカードに選び直す",
    ]);
    expect(container.querySelector('[data-card-id="6"]')?.getAttribute("data-chosen")).toBe("true");
    expect(container.querySelector("[aria-live]")?.textContent).toBe("「半分だけ話してみる」を選びました。");
    // 押したボタンにフォーカスが戻る
    expect(document.activeElement).toBe(chooseButtons()[2]);

    chooseButtons()[0].click();
    expect(getChoice()?.cardId).toBe(9);
    expect(container.querySelector("[aria-live]")?.textContent).toBe("「頭の外に書き出す」を選び直しました。");
  });

  it("人数が少ない間は割合を「—」にし、時刻は残さない", async () => {
    const { container, chooseButtons, getChoice, texts } = await render({ ok: true, data: stats(false) });
    expect(texts(".next-card__rate-num")).toEqual(Array(5).fill("—"));
    expect(container.querySelector(".next-action__summary")?.textContent).toBe("選んだ人がまだ少ないため、割合は集計中です。");
    chooseButtons()[1].click();
    expect(getChoice()).toEqual({ cardId: 10, snapshotAt: undefined });
  });

  it("割合を読めなくてもカードは選べる", async () => {
    const { container, chooseButtons, getChoice } = await render({ ok: false, error: { code: "NETWORK", message: "" } });
    expect(container.querySelector(".next-card__rate")).toBeNull();
    expect(container.querySelector(".next-action__summary")?.textContent).toContain("読み込めませんでした");
    chooseButtons()[4].click();
    expect(getChoice()?.cardId).toBe(17);
  });

  it("戻ってきたときは選んだカードが選択中のまま", async () => {
    const { texts } = await render({ ok: true, data: stats(true) }, { cardId: 4 });
    expect(texts(".next-card__choose")[3]).toBe("✓ 選択中");
  });

  it("結果にもどる・事後アンケートへ進む", async () => {
    const { container, calls } = await render({ ok: true, data: stats(true) });
    container.querySelector<HTMLButtonElement>(".next-action__back")!.click();
    container.querySelector<HTMLButtonElement>(".result-view__next")!.click();
    expect(calls).toEqual(["result", "post"]);
  });
});
