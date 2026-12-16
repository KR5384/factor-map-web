/**
 * NextActionView (次の一歩カード画面)
 *
 * 診断結果のあとに出し、タイプごとの 5 枚のカードから「次にやってみること」を 1 枚選んでもらう (必須)。
 * 仕様 (2026-12-16。試作「1 枚ずつめくって残す」版):
 *   - 山札から 1 枚ずつ出し、「パス」か「気になる」で振り分ける (左右のスワイプでも振り分けられる)。ひとつ戻れる
 *   - 5 枚めくり終えたら、「気になる」に残したカードだけを並べ、その中から 1 枚に決める
 *   - 全部パスしたら、それも答えとしてそのまま進める (2026-12-16 森さん。API には next_card_all_pass で送る)
 *   - 1 枚決めるか全部パスするまで「事後アンケートへ進む」は押せない (2026-12-16 森さんの指示で任意 → 必須)
 *   - 「このカードが出た人のうち選んだ人の割合」を、選ぶ前から (めくるカードと決める画面に) 出す
 *     タイプをまたいでカードごとに数え、出た人が少ない間 (API の min_people 未満) は出さない (2026-12-16)
 *   - 選んだカードは API-03 (事後アンケート) で一緒に送る。ここでは保持するだけ (振り分けの結果は送らない)
 * 前の版 (横スクロールのカルーセル) は git の 3c5cfea を参照。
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
  /** 選んだとき・選び直したとき・全部パスしたときに呼ぶ。めくり直すときは undefined で消す */
  setChoice: (choice: NextCardChoice | undefined) => void;
  navigateToResult: () => void;
  navigateToPostSurvey: () => void;
}

type StatsState = { kind: "loading" } | { kind: "failed" } | { kind: "loaded"; data: NextCardStatsResponse };
type Verdict = "keep" | "pass";

/** 系統ごとの色 (カードの帯)。知らない系統は既定の色 */
const FAMILY_TONE: Record<string, string> = {
  動かす: "move",
  頼る: "lean",
  眺める: "look",
  ゆるめる: "loosen",
  整える: "tune",
  見通す: "ahead",
};

/** スワイプで振り分けたことにする距離 (px) */
const SWIPE_DISTANCE = 80;
/** カードが飛んでいく動きの長さ (ms) */
const FLY_MS = 220;

export function renderNextActionView(container: HTMLElement, options: NextActionViewOptions): void {
  const { apiClient, typeId, typeName, cards, getChoice, setChoice } = options;
  let stats: StatsState = { kind: "loading" };
  /** 振り分けの結果 (めくった順)。cards.length に達したら決める画面 */
  let verdicts: Verdict[] = [];
  /** 戻ってきたとき (もう選んである) は、決める画面から始める */
  let returning = getChoice() !== undefined;
  let busy = false;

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
  section.appendChild(title);

  const body = el("div", "next-deck");
  section.appendChild(body);

  const live = el("p", "visually-hidden");
  live.setAttribute("aria-live", "polite");
  section.appendChild(live);

  const actions = el("div", "result-view__actions");
  actions.appendChild(el("p", "result-view__actions-note", "最後に、事後アンケート（約1分）にご協力ください。"));
  const toPost = el("button", "result-view__next", "事後アンケートへ進む") as HTMLButtonElement;
  toPost.type = "button";
  toPost.addEventListener("click", () => {
    if (getChoice() !== undefined) options.navigateToPostSurvey();
  });
  actions.appendChild(toPost);
  // 押せない理由を添える (無効なボタンだけでは分からないため。質問画面と同じ)
  const hint = el("p", "next-action__hint", "カードを 1 枚選ぶと「事後アンケートへ進む」を押せます。");
  hint.id = "next-action-hint";
  actions.appendChild(hint);
  section.appendChild(actions);

  container.appendChild(section);

  // ---------------------------------------------------------------- 描画
  const rateOf = (cardId: number): number | undefined =>
    stats.kind === "loaded" ? stats.data.cards.find((c) => c.card_id === cardId)?.rate ?? undefined : undefined;
  const tone = (card: NextCard): string => FAMILY_TONE[card.family] ?? "other";
  const kept = (): NextCard[] => cards.filter((_, i) => verdicts[i] === "keep");

  function render(): void {
    if (returning || verdicts.length >= cards.length) renderChoose();
    else renderDeck();
    const ready = getChoice() !== undefined;
    toPost.disabled = !ready;
    hint.hidden = ready;
    if (ready) toPost.removeAttribute("aria-describedby");
    else toPost.setAttribute("aria-describedby", hint.id);
  }

  /** めくる画面: 山札のいちばん上の 1 枚と、パス / 気になる */
  function renderDeck(): void {
    const i = verdicts.length;
    const card = cards[i];
    body.replaceChildren();
    body.dataset.phase = "deck";

    body.appendChild(el("p", "next-deck__lead", "1枚ずつめくって、気になるカードを残しましょう。"));

    const progress = el("p", "next-deck__progress");
    progress.append(el("span", "next-deck__count", `${i + 1} / ${cards.length} 枚目`));
    const keptNow = kept();
    if (keptNow.length > 0) progress.append(el("span", "next-deck__kept-count", `気になる ${keptNow.length}枚`));
    body.appendChild(progress);

    // 山札: 残りの枚数ぶん、うしろに重ねて見せる
    const pile = el("div", "next-deck__pile");
    const rest = cards.length - i - 1;
    for (let k = Math.min(rest, 3); k >= 1; k--) {
      const under = el("div", "next-deck__under");
      under.style.setProperty("--k", String(k));
      under.setAttribute("aria-hidden", "true");
      pile.appendChild(under);
    }
    const face = el("article", "next-deck__card");
    face.dataset.tone = tone(card);
    face.dataset.cardId = String(card.id);
    face.setAttribute("aria-label", `${i + 1}枚目「${card.name}」`);
    const head = el("div", "next-deck__card-head");
    head.append(el("span", "next-deck__family", card.family));
    const stampKeep = el("span", "next-deck__stamp next-deck__stamp--keep", "気になる");
    const stampPass = el("span", "next-deck__stamp next-deck__stamp--pass", "パス");
    stampKeep.setAttribute("aria-hidden", "true");
    stampPass.setAttribute("aria-hidden", "true");
    face.append(head, el("h2", "next-deck__name", card.name), el("p", "next-deck__prompt", card.prompt), stampKeep, stampPass);
    const rate = rateOf(card.id);
    if (rate !== undefined) face.appendChild(rateRow(rate));
    pile.appendChild(face);
    body.appendChild(pile);
    enableSwipe(face);

    const buttons = el("div", "next-deck__buttons");
    const pass = el("button", "next-deck__pass", "パス") as HTMLButtonElement;
    pass.type = "button";
    pass.addEventListener("click", () => decide("pass", face));
    const keep = el("button", "next-deck__keep", "気になる") as HTMLButtonElement;
    keep.type = "button";
    keep.addEventListener("click", () => decide("keep", face));
    buttons.append(pass, keep);
    body.appendChild(buttons);

    const foot = el("div", "next-deck__foot");
    if (i > 0) {
      const undo = el("button", "next-deck__undo", "‹ ひとつ戻る") as HTMLButtonElement;
      undo.type = "button";
      undo.addEventListener("click", () => {
        verdicts = verdicts.slice(0, -1);
        render();
        live.textContent = `${verdicts.length + 1}枚目にもどりました。`;
      });
      foot.appendChild(undo);
    }
    foot.appendChild(el("span", "next-deck__swipe-hint", "左右にスワイプしても振り分けられます"));
    body.appendChild(foot);
  }

  /** 決める画面: 残したカードから 1 枚 */
  function renderChoose(): void {
    body.replaceChildren();
    body.dataset.phase = "choose";
    const chosenId = getChoice()?.cardId;
    let pool: readonly NextCard[];
    let lead: string;
    if (getChoice()?.cardId === null) {
      // 全部パス: それも答え。カードは並べず、そのまま進めるようにする
      body.appendChild(el("p", "next-deck__allpass", "ピンとくるカードはありませんでした。"));
      body.appendChild(el("p", "next-deck__lead", "それも大事な答えです。このまま事後アンケートへ進んでください。"));
      appendRestart();
      return;
    } else if (returning) {
      pool = cards;
      lead = "選んだカードを変えるときは、ほかのカードを押してください。";
    } else {
      pool = kept();
      lead = pool.length === 1 ? "気になったのは 1 枚でした。これでよければ選んでください。" : `気になった ${pool.length} 枚から、1 枚に決めましょう。`;
    }
    body.appendChild(el("p", "next-deck__lead", lead));

    const list = el("ul", "next-deck__choices");
    list.setAttribute("aria-label", "選ぶカード");
    pool.forEach((card) => {
      const li = el("li");
      const b = el("button", "next-deck__choice") as HTMLButtonElement;
      b.type = "button";
      b.dataset.tone = tone(card);
      b.dataset.cardId = String(card.id);
      const chosen = card.id === chosenId;
      b.setAttribute("aria-pressed", String(chosen));
      const text = el("span", "next-deck__choice-text");
      text.append(el("span", "next-deck__choice-name", card.name), el("span", "next-deck__choice-prompt", card.prompt));
      const rate = rateOf(card.id);
      if (rate !== undefined) text.append(rateRow(rate));
      const mark = el("span", "next-deck__choice-mark", chosen ? "✓" : "");
      mark.setAttribute("aria-hidden", "true");
      b.append(mark, text);
      b.addEventListener("click", () => {
        if (!chosen) select(card);
      });
      li.appendChild(b);
      list.appendChild(li);
    });
    body.appendChild(list);

    if (stats.kind === "loaded" && stats.data.available) {
      body.appendChild(el("p", "next-action__summary", "割合は、これまでに答えた人の集計です（1時間ごとに更新）。"));
    }

    appendRestart();
  }

  function appendRestart(): void {
    const again = el("button", "next-deck__undo", "↺ 最初からめくり直す") as HTMLButtonElement;
    again.type = "button";
    again.addEventListener("click", () => {
      verdicts = [];
      returning = false;
      setChoice(undefined); // めくり直すので、前の答えは消す
      render();
      live.textContent = "1枚目からめくり直します。";
    });
    const foot = el("div", "next-deck__foot");
    foot.appendChild(again);
    body.appendChild(foot);
  }

  // ---------------------------------------------------------------- 操作
  function decide(verdict: Verdict, face: HTMLElement): void {
    if (busy) return;
    const card = cards[verdicts.length];
    busy = true;
    face.classList.add(verdict === "keep" ? "is-out-right" : "is-out-left");
    window.setTimeout(
      () => {
        busy = false;
        verdicts = [...verdicts, verdict];
        // 5 枚とも「パス」なら、全部パスを答えにする
        if (verdicts.length === cards.length && kept().length === 0) setChoice({ cardId: null });
        render();
        live.textContent =
          getChoice()?.cardId === null && verdicts.length === cards.length
            ? "5枚ともパスしました。このまま事後アンケートへ進めます。"
            : `「${card.name}」を${verdict === "keep" ? "気になるに残しました" : "パスしました"}。`;
        body.querySelector<HTMLButtonElement>(".next-deck__keep, .next-deck__choice")?.focus({ preventScroll: true });
      },
      reducedMotion() ? 0 : FLY_MS
    );
  }

  function select(card: NextCard): void {
    const changed = getChoice() !== undefined;
    const snapshotAt = stats.kind === "loaded" && stats.data.available ? stats.data.generated_at : undefined;
    setChoice({ cardId: card.id, snapshotAt });
    render();
    live.textContent = `「${card.name}」を${changed ? "選び直しました" : "選びました"}。`;
    body.querySelector<HTMLButtonElement>(`.next-deck__choice[data-card-id="${card.id}"]`)?.focus({ preventScroll: true });
  }

  /** 指でカードを左右に動かし、一定の距離を超えたら振り分ける */
  function enableSwipe(face: HTMLElement): void {
    let startX: number | undefined;
    let dx = 0;
    face.addEventListener("pointerdown", (e) => {
      startX = e.clientX;
      dx = 0;
      face.setPointerCapture?.(e.pointerId);
      face.classList.add("is-dragging");
    });
    face.addEventListener("pointermove", (e) => {
      if (startX === undefined) return;
      dx = e.clientX - startX;
      face.style.setProperty("--dx", `${dx}px`);
      face.style.setProperty("--rot", `${dx / 18}deg`);
      face.style.setProperty("--keep", String(Math.max(0, Math.min(1, dx / SWIPE_DISTANCE))));
      face.style.setProperty("--pass", String(Math.max(0, Math.min(1, -dx / SWIPE_DISTANCE))));
    });
    const end = (): void => {
      if (startX === undefined) return;
      startX = undefined;
      face.classList.remove("is-dragging");
      if (Math.abs(dx) >= SWIPE_DISTANCE) return decide(dx > 0 ? "keep" : "pass", face);
      face.style.removeProperty("--dx");
      face.style.removeProperty("--rot");
      face.style.removeProperty("--keep");
      face.style.removeProperty("--pass");
    };
    face.addEventListener("pointerup", end);
    face.addEventListener("pointercancel", end);
  }

  render();

  void apiClient.getNextCardStats(typeId).then((res) => {
    if (!section.isConnected) return;
    stats = res.ok ? { kind: "loaded", data: res.data } : { kind: "failed" };
    if (!busy) render(); // めくっている途中 (飛んでいく動きの間) でなければ、割合を出し直す
  });
}

/** 「このカードが出た人の ○% が選んでいます」と、割合のバー */
function rateRow(rate: number): HTMLElement {
  const row = el("span", "next-deck__rate");
  const bar = el("span", "next-deck__rate-bar");
  bar.setAttribute("aria-hidden", "true");
  const fill = el("span", "next-deck__rate-fill");
  fill.style.width = `${Math.max(0, Math.min(100, rate))}%`;
  bar.appendChild(fill);
  row.append(el("span", "next-deck__rate-text", `このカードが出た人の ${Math.round(rate)}% が選んでいます`), bar);
  return row;
}

function reducedMotion(): boolean {
  return typeof window.matchMedia !== "function" || window.matchMedia("(prefers-reduced-motion: reduce)").matches;
}

function el(tag: string, className?: string, text?: string): HTMLElement {
  const e = document.createElement(tag);
  if (className) e.className = className;
  if (text !== undefined) e.textContent = text;
  return e;
}
