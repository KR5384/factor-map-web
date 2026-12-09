import { describe, expect, it, vi } from "vitest";
import { createQuestionsView, type QuestionDef, type QuestionsInterlude } from "@/views/questionsView";
import { createDiagnosisStore } from "@/store/diagnosisStore";
import type { QuestionId } from "@/models/types";

const questions: QuestionDef[] = Array.from({ length: 20 }, (_, i) => ({
  id: `q${i + 1}` as QuestionId,
  text: `質問${i + 1}`,
  choices: ["1", "2", "3", "4", "5"],
}));

function setup(interlude?: QuestionsInterlude) {
  const container = document.createElement("div");
  const store = createDiagnosisStore({ sessionId: "s" });
  const onNavigateToResult = vi.fn();
  const view = createQuestionsView({ container, store, questions, onNavigateToResult, interlude });
  view.render();
  const answer = () => container.querySelector<HTMLButtonElement>('.questions-view__choice[data-value="2"]')!.click();
  const answerAndNext = () => {
    answer();
    container.querySelector<HTMLButtonElement>(".questions-view__next")!.click();
  };
  const answerAndDiagnose = () => {
    answer();
    container.querySelector<HTMLButtonElement>(".questions-view__diagnose")!.click();
  };
  return { container, store, onNavigateToResult, answerAndNext, answerAndDiagnose };
}

describe("途中にはさむ画面 (interlude)", () => {
  it("afterIndex 問目の「次へ」で show を呼び、done で次の質問へ進む", () => {
    let done: (() => void) | undefined;
    const show = vi.fn((c: HTMLElement, d: () => void) => {
      c.replaceChildren(Object.assign(document.createElement("p"), { className: "tips", textContent: "tips" }));
      done = d;
    });
    const { container, store, answerAndNext } = setup({ afterIndex: 10, shouldShow: () => true, show });

    for (let i = 1; i <= 9; i++) answerAndNext();
    expect(store.currentIndex()).toBe(10);
    expect(show).not.toHaveBeenCalled();

    answerAndNext(); // 10問目の「次へ」
    expect(show).toHaveBeenCalledOnce();
    expect(store.currentIndex()).toBe(10); // まだ進まない
    expect(container.querySelector(".tips")).not.toBeNull();

    done!();
    expect(store.currentIndex()).toBe(11);
    expect(container.querySelector(".questions-view__heading")?.textContent).toContain("質問11");
  });

  it("shouldShow が false なら (1 回見せたあと) はさまない", () => {
    const show = vi.fn();
    const { store, answerAndNext } = setup({ afterIndex: 10, shouldShow: () => false, show });
    for (let i = 1; i <= 10; i++) answerAndNext();
    expect(show).not.toHaveBeenCalled();
    expect(store.currentIndex()).toBe(11);
  });

  it("最後の問題なら、「診断する」のあと・診断結果の前に show を呼び、done で結果へ進む", () => {
    let done: (() => void) | undefined;
    const show = vi.fn((c: HTMLElement, d: () => void) => {
      c.replaceChildren(Object.assign(document.createElement("p"), { className: "tips", textContent: "tips" }));
      done = d;
    });
    const { container, onNavigateToResult, answerAndNext, answerAndDiagnose } = setup({
      afterIndex: 20,
      shouldShow: () => true,
      show,
    });

    for (let i = 1; i <= 19; i++) answerAndNext();
    expect(show).not.toHaveBeenCalled();

    answerAndDiagnose(); // 20問目の「診断する」
    expect(show).toHaveBeenCalledOnce();
    expect(onNavigateToResult).not.toHaveBeenCalled(); // まだ結果へ進まない
    expect(container.querySelector(".tips")).not.toBeNull();

    done!();
    expect(onNavigateToResult).toHaveBeenCalledOnce();
  });

  it("最後の問題でも shouldShow が false なら、そのまま結果へ進む", () => {
    const show = vi.fn();
    const { onNavigateToResult, answerAndNext, answerAndDiagnose } = setup({
      afterIndex: 20,
      shouldShow: () => false,
      show,
    });
    for (let i = 1; i <= 19; i++) answerAndNext();
    answerAndDiagnose();
    expect(show).not.toHaveBeenCalled();
    expect(onNavigateToResult).toHaveBeenCalledOnce();
  });
});
