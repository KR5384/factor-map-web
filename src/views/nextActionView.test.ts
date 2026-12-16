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
    min_people: 5,
    available,
    // API は 5 枚とも出た人が足りたときだけ、5 枚まとめて rate を返す
    cards: [9, 10, 6, 4, 17].map((card_id, i) => ({
      card_id, shown: 50, count: 0, rate: available ? [34, 27, 18, 12, 9][i] : null,
    })),
  };
}

const flush = () => new Promise((r) => setTimeout(r, 0));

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
  await flush();
  const q = <T extends Element = HTMLElement>(sel: string) => container.querySelector<T>(sel);
  const texts = (selector: string) => [...container.querySelectorAll(selector)].map((e) => e.textContent);
  /** 山札を順に振り分ける ("k" = 気になる, "p" = パス) */
  const sort = async (pattern: string) => {
    for (const c of pattern) {
      q<HTMLButtonElement>(c === "k" ? ".next-deck__keep" : ".next-deck__pass")!.click();
      await flush();
    }
  };
  const choices = () => [...container.querySelectorAll<HTMLButtonElement>(".next-deck__choice")];
  return { container, calls, q, texts, sort, choices, getChoice: () => choice };
}

describe("次の一歩カード画面 (1 枚ずつめくって残す)", () => {
  it("最初は 1 枚目だけを大きく出す。見出しに（任意）は付けない", async () => {
    const { container, q } = await render({ ok: true, data: stats(true) });
    expect(q("h1")?.textContent).toBe("次の一歩を選んでみましょう");
    expect(q(".next-action__type")?.textContent).toBe("画面を見すぎるひと思案 のあなたへ");
    expect(q(".next-deck__count")?.textContent).toBe("1 / 5 枚目");
    expect(q(".next-deck__name")?.textContent).toBe("頭の外に書き出す");
    expect(q(".next-deck__prompt")).not.toBeNull();
    // 選ぶ前から、このカードが出た人のうち選んだ人の割合を出す
    expect(q(".next-deck__rate-text")?.textContent).toBe("このカードが出た人の 34% が選んでいます");
    expect(container.querySelectorAll(".next-deck__under")).toHaveLength(3);
    expect(q(".next-deck__undo")).toBeNull();
  });

  it("パス / 気になる で次のカードへ。ひとつ戻れる", async () => {
    const { q, sort } = await render({ ok: true, data: stats(true) });
    await sort("kp");
    expect(q(".next-deck__count")?.textContent).toBe("3 / 5 枚目");
    expect(q(".next-deck__kept-count")?.textContent).toBe("気になる 1枚");
    expect(q(".next-deck__name")?.textContent).toBe("半分だけ話してみる");
    q<HTMLButtonElement>(".next-deck__undo")!.click();
    expect(q(".next-deck__name")?.textContent).toBe("強まる場面を観察する");
  });

  it("めくり終えたら、気になるに残したカードだけから選ぶ。割合と時刻も残す", async () => {
    const { q, sort, choices, getChoice, texts } = await render({ ok: true, data: stats(true) });
    await sort("kpkpp");
    expect(q(".next-deck__lead")?.textContent).toBe("気になった 2 枚から、1 枚に決めましょう。");
    expect(texts(".next-deck__choice-name")).toEqual(["頭の外に書き出す", "半分だけ話してみる"]);
    expect(texts(".next-deck__rate-text")).toEqual(["このカードが出た人の 34% が選んでいます", "このカードが出た人の 18% が選んでいます"]);
    choices()[1].click();
    expect(getChoice()).toEqual({ cardId: 6, snapshotAt: "2026-12-16T03:00:00Z" });
    expect(choices()[1].getAttribute("aria-pressed")).toBe("true");
    expect(q("[aria-live]")?.textContent).toBe("「半分だけ話してみる」を選びました。");
    choices()[0].click();
    expect(getChoice()?.cardId).toBe(9);
    expect(q("[aria-live]")?.textContent).toBe("「頭の外に書き出す」を選び直しました。");
  });

  it("全部パスしたら、それを答えにしてそのまま進める", async () => {
    const { q, sort, choices, getChoice, calls } = await render({ ok: true, data: stats(true) });
    await sort("pppp");
    expect(q<HTMLButtonElement>(".result-view__next")!.disabled).toBe(true);
    await sort("p");
    expect(q(".next-deck__allpass")?.textContent).toBe("ピンとくるカードはありませんでした。");
    expect(choices()).toHaveLength(0);
    expect(getChoice()).toEqual({ cardId: null });
    const toPost = q<HTMLButtonElement>(".result-view__next")!;
    expect(toPost.disabled).toBe(false);
    toPost.click();
    expect(calls).toEqual(["post"]);
  });

  it("戻ってきたとき全部パスだったら、全部パスの画面から", async () => {
    const { q } = await render({ ok: true, data: stats(true) }, { cardId: null });
    expect(q(".next-deck__allpass")).not.toBeNull();
    expect(q<HTMLButtonElement>(".result-view__next")!.disabled).toBe(false);
  });

  it("最初からめくり直すと、前の答えは消える", async () => {
    const { q, sort, getChoice } = await render({ ok: true, data: stats(true) });
    await sort("ppppp");
    q<HTMLButtonElement>(".next-deck__undo")!.click();
    expect(q(".next-deck__count")?.textContent).toBe("1 / 5 枚目");
    expect(getChoice()).toBeUndefined();
    expect(q<HTMLButtonElement>(".result-view__next")!.disabled).toBe(true);
  });

  it("人数が少ない間・割合を読めないときは、割合を出さず時刻も残さない", async () => {
    for (const res of [{ ok: true, data: stats(false) }, { ok: false, error: { code: "NETWORK", message: "" } }] as const) {
      const { container, sort, choices, getChoice } = await render(res as ApiResponse<NextCardStatsResponse>);
      await sort("pkppp");
      expect(container.querySelector(".next-deck__rate")).toBeNull();
      expect(container.querySelector(".next-action__summary")).toBeNull();
      choices()[0].click();
      expect(getChoice()).toEqual({ cardId: 10, snapshotAt: undefined });
    }
  });

  it("戻ってきたときは決める画面から。選んだカードに印が付いている", async () => {
    const { q, choices } = await render({ ok: true, data: stats(true) }, { cardId: 4 });
    expect(choices()).toHaveLength(5);
    expect(choices()[3].getAttribute("aria-pressed")).toBe("true");
    expect(q<HTMLButtonElement>(".result-view__next")!.disabled).toBe(false);
  });

  it("結果にもどる・事後アンケートへ進む", async () => {
    const { q, calls } = await render({ ok: true, data: stats(true) }, { cardId: 9 });
    q<HTMLButtonElement>(".next-action__back")!.click();
    q<HTMLButtonElement>(".result-view__next")!.click();
    expect(calls).toEqual(["result", "post"]);
  });

  it("カードを 1 枚選ぶまで事後アンケートへ進めない (必須)", async () => {
    const { q, calls, sort, choices } = await render({ ok: true, data: stats(true) });
    const toPost = q<HTMLButtonElement>(".result-view__next")!;
    const hint = q<HTMLElement>(".next-action__hint")!;
    expect(toPost.disabled).toBe(true);
    expect(hint.hidden).toBe(false);
    expect(toPost.getAttribute("aria-describedby")).toBe(hint.id);
    toPost.click();
    // めくり終えただけでは進めない
    await sort("kkppp");
    expect(toPost.disabled).toBe(true);
    expect(calls).toEqual([]);
    choices()[0].click();
    expect(toPost.disabled).toBe(false);
    expect(hint.hidden).toBe(true);
    toPost.click();
    expect(calls).toEqual(["post"]);
  });
});
