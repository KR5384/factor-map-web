import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { parseNextCards } from "@/engine/nextCards";
import { allTypeIds } from "@/engine/typeCatalog";

const json = JSON.parse(readFileSync("public/next-cards.json", "utf-8"));

describe("次の一歩カードの定義 (public/next-cards.json)", () => {
  it("175 タイプすべてに 5 枚あり、表示順のまま引ける", () => {
    const catalog = parseNextCards(json);
    for (const typeId of allTypeIds()) expect(catalog.cardsFor(typeId)).toHaveLength(5);
    expect(catalog.cardsFor("03-05-09").map((c) => c.id)).toEqual([9, 10, 6, 4, 17]);
    expect(catalog.cardsFor("03-05-09")[0]).toEqual({
      id: 9,
      name: "頭の外に書き出す",
      family: "眺める",
      prompt: "気になっていることを、紙に5分間、思いつくまま全部書き出す。",
    });
  });

  it("知らないタイプは空", () => {
    expect(parseNextCards(json).cardsFor("99")).toEqual([]);
  });

  it("足りない・存在しないカード・重複はまとめて例外", () => {
    const broken = structuredClone(json);
    delete broken.types["01"];
    broken.types["02"] = [1, 2, 3, 4, 99];
    broken.types["03"] = [1, 1, 2, 3, 4];
    expect(() => parseNextCards(broken)).toThrow(/3件/);
    expect(() => parseNextCards({})).toThrow();
  });
});
