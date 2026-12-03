import { effectLabel, fmtDelta } from "./prePost";

describe("prePost の表示", () => {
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
