/**
 * NextActionView (次の一歩カード画面)
 *
 * 診断結果のあとに出し、タイプごとの 5 枚のカードから「次にやってみること」を 1 枚選んでもらう (任意)。
 * 仕様 (2026-12-16 決定。モック: moyamoyan_nextaction_mock.html):
 *   - カードは横スクロールのカルーセル。各カードに系統・カード名・問いかけを最初から出す
 *   - 各カードの「このカードを選ぶ」で選ぶ。選び直しもできる。選ばずに事後アンケートへ進んでもよい
 *   - 同じタイプでほかの人がそのカードを選んだ割合を、選ぶ前から出す (人数が少ない間は「—」)
 *   - 選んだカードは API-03 (事後アンケート) で一緒に送る。ここでは保持するだけ
 */

import type { ApiClient, NextCardChoice, NextCardStatsResponse } from "@/api/apiClient";
import type { NextCard } from "@/engine/nextCards";

export interface NextActionViewOptions {
  apiClient: ApiClient;
  /** タイプID ("03-05-09" など) */
  typeId: string;
  /** タイプ名 (見出しの上に添える)。無ければ出さない */
  typeName?: string;
  /** このタイプに出す 5 枚 (表示順) */
  cards: readonly NextCard[];
  /** 選んであるカード (戻ってきたとき用) */
  getChoice: () => NextCardChoice | undefined;
  /** 選んだとき・選び直したときに呼ぶ */
  setChoice: (choice: NextCardChoice) => void;
  navigateToResult: () => void;
  navigateToPostSurvey: () => void;
}

type StatsState = { kind: "loading" } | { kind: "failed" } | { kind: "loaded"; data: NextCardStatsResponse };

export function renderNextActionView(container: HTMLElement, options: NextActionViewOptions): void {
  const { apiClient, typeId, typeName, cards, getChoice, setChoice } = options;
  let stats: StatsState = { kind: "loading" };
  let current = 0;

  container.replaceChildren();
  const section = el("section", "view view--next-action");
  section.setAttribute("aria-labelledby", "next-action-title");

  const back = el("button", "next-action__back", "‹ 診断結果にもどる") as HTMLButtonElement;
  back.type = "button";
  back.addEventListener("click", () => options.navigateToResult());
  section.appendChild(back);

  if (typeName) section.appendChild(el("p", "next-action__type", `${typeName} のあなたへ`));

  const title = el("h1", "view__title next-action__title", "次の一歩を選んでみましょう");
  title.id = "next-action-title";
  title.appendChild(el("span", "next-action__optional", "（任意）"));
  section.appendChild(title);

  section.appendChild(
    el(
      "p",
      "view__lead next-action__lead",
      `横にスクロールして ${cards.length} 枚のカードを見比べ、やってみたいものを 1 つ選んでください。カードの下には、同じタイプのほかの人がどれを選んだかが出ています。あとから選び直せます。`
    )
  );

  // カルーセル: 横スクロール＋スナップ。次のカードの端を少し見せて、横に続くことが分かるようにする
  const carousel = el("div", "next-action__carousel");
  carousel.setAttribute("role", "region");
  carousel.setAttribute("aria-roledescription", "カルーセル");
  carousel.setAttribute("aria-label", "次の一歩カード");
  const track = el("ul", "next-action__track");
  const nav = el("div", "next-action__nav");
  const prev = arrowButton("‹", "前のカード");
  const next = arrowButton("›", "次のカード");
  const dots = el("div", "next-action__dots");
  nav.append(prev, dots, next);
  carousel.append(track, nav);
  section.appendChild(carousel);

  const summary = el("p", "next-action__summary");
  summary.setAttribute("role", "status");
  section.appendChild(summary);
  const live = el("p", "visually-hidden");
  live.setAttribute("aria-live", "polite");
  section.appendChild(live);

  const actions = el("div", "result-view__actions");
  actions.appendChild(el("p", "result-view__actions-note", "最後に、事後アンケート（約1分）にご協力ください。"));
  const toPost = el("button", "result-view__next", "事後アンケートへ進む") as HTMLButtonElement;
  toPost.type = "button";
  toPost.addEventListener("click", () => options.navigateToPostSurvey());
  actions.appendChild(toPost);
  section.appendChild(actions);

  container.appendChild(section);

  // ---------------------------------------------------------------- 描画
  const rateOf = (cardId: number): number | undefined =>
    stats.kind === "loaded" && stats.data.available
      ? stats.data.cards.find((c) => c.card_id === cardId)?.rate
      : undefined;

  function renderCards(): void {
    const keep = track.scrollLeft;
    const chosenId = getChoice()?.cardId;
    track.replaceChildren();
    dots.replaceChildren();

    cards.forEach((card, i) => {
      const chosen = chosenId === card.id;
      const slide = el("li", "next-action__slide");
      const box = el("div", "next-card");
      box.setAttribute("role", "group");
      box.setAttribute("aria-roledescription", "カード");
      box.setAttribute("aria-label", `${i + 1} / ${cards.length}`);
      box.dataset.cardId = String(card.id);
      box.dataset.chosen = String(chosen);

      const top = el("div", "next-card__top");
      const num = el("span", "next-card__num", `${i + 1} / ${cards.length}`);
      num.setAttribute("aria-hidden", "true");
      top.append(num, el("span", "next-card__family", card.family));
      box.append(top, el("h2", "next-card__name", card.name), el("p", "next-card__prompt", card.prompt));

      const foot = el("div", "next-card__foot");
      if (stats.kind === "loaded") foot.appendChild(rateRow(rateOf(card.id)));
      const choose = el(
        "button",
        "next-card__choose",
        chosen ? "✓ 選択中" : chosenId === undefined ? "このカードを選ぶ" : "このカードに選び直す"
      ) as HTMLButtonElement;
      choose.type = "button";
      choose.setAttribute("aria-pressed", String(chosen));
      choose.setAttribute("aria-label", chosen ? `「${card.name}」を選択中` : `「${card.name}」を選ぶ`);
      choose.addEventListener("click", () => {
        if (chosen) return;
        // 端だけ見えているカードは、読まずに選ばないよう、まずそのカードまで送る
        if (!isFullyVisible(slide)) return goTo(i);
        select(card, i);
      });
      foot.appendChild(choose);
      box.appendChild(foot);

      if (chosen) {
        const tag = el("span", "next-card__chosen-tag", "選択中");
        tag.setAttribute("aria-hidden", "true");
        box.appendChild(tag);
      }
      slide.appendChild(box);
      track.appendChild(slide);

      const dot = el("button", "next-action__dot") as HTMLButtonElement;
      dot.type = "button";
      dot.dataset.chosen = String(chosen);
      dot.setAttribute("aria-label", `${i + 1}枚目「${card.name}」へ${chosen ? "（選択中）" : ""}`);
      dot.addEventListener("click", () => goTo(i));
      dots.appendChild(dot);
    });

    track.scrollLeft = keep;
    summary.textContent = summaryText();
    updateNav();
  }

  function rateRow(rate: number | undefined): HTMLElement {
    const row = el("p", "next-card__rate");
    const bar = el("span", "next-card__rate-bar");
    bar.setAttribute("aria-hidden", "true");
    const fill = el("span", "next-card__rate-fill");
    fill.style.width = `${rate ?? 0}%`;
    bar.appendChild(fill);
    row.append(el("span", "next-card__rate-label", "選んだ人"), bar, el("span", "next-card__rate-num", rate === undefined ? "—" : `${Math.round(rate)}%`));
    if (rate === undefined) row.setAttribute("aria-label", "選んだ人の割合は集計中");
    return row;
  }

  function summaryText(): string {
    if (stats.kind === "loading") return "ほかの人の選んだ割合を読み込んでいます…";
    if (stats.kind === "failed") return "ほかの人の選んだ割合を読み込めませんでした。カードはそのまま選べます。";
    if (!stats.data.available) return "選んだ人がまだ少ないため、割合は集計中です。";
    return `割合は、同じタイプでこれまでに選んだ ${stats.data.people}人の内訳です（1時間ごとに更新）。`;
  }

  function select(card: NextCard, index: number): void {
    const changed = getChoice() !== undefined;
    const snapshotAt = stats.kind === "loaded" && stats.data.available ? stats.data.generated_at : undefined;
    setChoice({ cardId: card.id, snapshotAt });
    renderCards();
    live.textContent = `「${card.name}」を${changed ? "選び直しました" : "選びました"}。`;
    // 作り直したので、押したボタンにフォーカスを戻す
    track.querySelectorAll<HTMLButtonElement>(".next-card__choose")[index]?.focus({ preventScroll: true });
  }

  // ---------------------------------------------------------------- スクロール
  const slideLeft = (i: number): number => {
    const first = track.children[0] as HTMLElement | undefined;
    const slide = track.children[i] as HTMLElement | undefined;
    return slide && first ? slide.offsetLeft - first.offsetLeft : 0;
  };

  function goTo(i: number): void {
    const reduce = window.matchMedia?.("(prefers-reduced-motion: reduce)").matches ?? false;
    track.scrollTo?.({ left: slideLeft(i), behavior: reduce ? "auto" : "smooth" });
  }

  /** スクロール位置から、いま左端にあるカードを求めて、前後ボタンと点を合わせる。 */
  function updateNav(): void {
    const lefts = cards.map((_, i) => slideLeft(i));
    let idx = 0;
    lefts.forEach((l, i) => {
      if (Math.abs(l - track.scrollLeft) < Math.abs(lefts[idx] - track.scrollLeft)) idx = i;
    });
    current = idx;
    prev.disabled = track.scrollLeft <= 4;
    next.disabled = track.scrollLeft + track.clientWidth >= track.scrollWidth - 4;
    Array.from(dots.children).forEach((d, i) => d.setAttribute("aria-current", String(i === idx)));
  }

  let frame = 0;
  track.addEventListener(
    "scroll",
    () => {
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(updateNav);
    },
    { passive: true }
  );
  prev.addEventListener("click", () => goTo(Math.max(0, current - 1)));
  next.addEventListener("click", () => goTo(Math.min(cards.length - 1, current + 1)));
  track.addEventListener("keydown", (e) => {
    if (e.key === "ArrowRight") {
      e.preventDefault();
      goTo(Math.min(cards.length - 1, current + 1));
    } else if (e.key === "ArrowLeft") {
      e.preventDefault();
      goTo(Math.max(0, current - 1));
    }
  });
  // Tab でカードの中のボタンに移ったとき、そのカードが見切れていれば見えるところまで送る
  track.addEventListener("focusin", (e) => {
    const slide = (e.target as HTMLElement).closest(".next-action__slide");
    if (slide && !isFullyVisible(slide)) goTo(Array.from(track.children).indexOf(slide));
  });

  function isFullyVisible(slide: Element): boolean {
    const s = slide.getBoundingClientRect();
    const t = track.getBoundingClientRect();
    if (t.width === 0) return true; // 描画前 (テスト環境など) は見えているものとして扱う
    return s.left >= t.left - 2 && s.right <= t.right + 2;
  }

  renderCards();
  // 選んであるカードがあれば、そのカードを見せておく
  const chosenIndex = cards.findIndex((c) => c.id === getChoice()?.cardId);
  if (chosenIndex > 0) requestAnimationFrame(() => (track.scrollLeft = slideLeft(chosenIndex)));

  void apiClient.getNextCardStats(typeId).then((res) => {
    if (!section.isConnected) return;
    stats = res.ok ? { kind: "loaded", data: res.data } : { kind: "failed" };
    renderCards();
  });
}

function arrowButton(text: string, label: string): HTMLButtonElement {
  const b = el("button", "next-action__arrow", text) as HTMLButtonElement;
  b.type = "button";
  b.setAttribute("aria-label", label);
  return b;
}

function el(tag: string, className?: string, text?: string): HTMLElement {
  const e = document.createElement(tag);
  if (className) e.className = className;
  if (text !== undefined) e.textContent = text;
  return e;
}
