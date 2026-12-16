import type { PairedBlock, PairedGroup } from "./adminApi";
import { availableItems, effectLabel, fmtDelta } from "./prePost";

describe("prePost の表示", () => {
  it("API が返した項目だけを表示する (next_step を返さない古い API でも落ちない)", () => {
    const detail = (keys: string[]) => {
      const block = { n: 1, items: Object.fromEntries(keys.map((k) => [k, {}])), by_age: [] } as unknown as PairedBlock;
      return { all: block, A: block, B: block } as Record<PairedGroup, PairedBlock>;
    };
    expect(availableItems(detail(["explain", "relation", "next_step"])).map((i) => i.key)).toEqual([
      "explain",
      "relation",
      "next_step",
    ]);
    expect(availableItems(detail(["explain", "relation"])).map((i) => i.key)).toEqual(["explain", "relation"]);
  });

  it("変化の符号を付ける", () => {
    expect(fmtDelta(1.6)).toBe("+1.60");
    expect(fmtDelta(-0.25)).toBe("−0.25");
    expect(fmtDelta(0)).toBe("±0.00");
    expect(fmtDelta(null)).toBe("—");
  });

  it("効果量の目安", () => {
    expect(effectLabel(0.1)).toBe("ごく小さい");
    expect(effectLabel(0.3)).toBe("小さい");
    expect(effectLabel(0.6)).toBe("中くらい");
    expect(effectLabel(0.9)).toBe("大きい");
    expect(effectLabel(-0.6)).toBe("中くらい（下がる方向）");
    expect(effectLabel(null)).toBe("—");
  });
});
