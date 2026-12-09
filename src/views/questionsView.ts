/**
 * QuestionsView (質問画面)
 *
 * design.md Component「QuestionsView」に相当する画面コンポーネント。
 * DiagnosisStore と連携して、回答受付・進捗表示・質問の前後移動・必須チェックを担う。
 *
 * 本ファイルではタスク 11.3 の範囲として以下を実装する:
 *   - 現在表示中の質問 (store.currentIndex()) を 5 件のリッカート選択肢とともに描画する
 *   - 選択肢の選択で store.setAnswer を呼ぶ (Requirements 5.1)
 *   - 進捗 (回答済み / 総数 / 残り) を表示する (Requirements 6.1, 6.2, 6.3)
 *   - 前へ / 次へ で store.gotoPrev / store.gotoNext を呼び再描画する (Requirements 7.1, 7.2)
 *   - 「診断する」で store.validateRequired を実行し、
 *       - 未回答一覧が非空なら result 遷移を中止し未回答箇所を強調表示する (Requirements 8.3, 8.4)
 *       - 未回答一覧が空なら navigate(result 相当) を呼ぶ
 *
 * View はフレームワーク非依存の Vanilla TS として実装し、
 * コンテナ要素と依存 (store / questions / onNavigateToResult) を注入して生成する。
 */

import type { DiagnosisStore } from "@/store/diagnosisStore";
import { CHOICE_VALUES, type ChoiceValue, type QuestionId } from "@/models/types";

// ============================================================
// 質問定義
// ============================================================

/**
 * 1 問分の質問定義。
 * - id:      質問ID ("q1"〜"q20")
 * - text:    設問文
 * - choices: リッカート尺度 5 件のラベル。index 0〜4 が ChoiceValue "0"〜"4" に対応する。
 */
export interface QuestionDef {
  id: QuestionId;
  text: string;
  choices: [string, string, string, string, string];
}

// ============================================================
// QuestionsView の契約
// ============================================================

/** QuestionsView の契約。 */
export interface QuestionsView {
  /** 現在の状態に基づいて画面を (再) 描画する。 */
  render(): void;
}

/** 再描画のあとにフォーカスを置く場所。 */
type FocusTarget = { kind: "choice"; value: ChoiceValue } | { kind: "heading" };

/** createQuestionsView の生成オプション。 */
export interface CreateQuestionsViewOptions {
  /** 描画先コンテナ要素。 */
  container: HTMLElement;
  /** 回答・進捗・前後移動・必須チェックを担うストア。 */
  store: DiagnosisStore;
  /** 20 問の質問定義 (id / text / 5 択ラベル)。 */
  questions: QuestionDef[];
  /** 必須チェックを満たしたときに診断結果画面へ遷移するコールバック。 */
  onNavigateToResult: () => void;
  /** 途中にはさむ画面 (Tips)。省略時ははさまない。 */
  interlude?: QuestionsInterlude;
}

/**
 * 質問の途中にはさむ画面。afterIndex 問目で「次へ」を押したとき、shouldShow() が true なら
 * 次の質問へ進む前に show() を呼ぶ。afterIndex が最後の問題なら、「診断する」で必須チェックを
 * 満たしたあと、診断結果画面へ進む前に show() を呼ぶ。show() は画面を container に描き、
 * 終わったら done() を呼ぶ。
 */
export interface QuestionsInterlude {
  afterIndex: number;
  shouldShow(): boolean;
  show(container: HTMLElement, done: () => void): void;
}

// ============================================================
// 実装
// ============================================================

/**
 * createQuestionsView: 質問画面コンポーネントを生成する。
 *
 * render() を呼ぶと、現在表示中の質問 (store.currentIndex()) を描画する。
 * 選択肢の選択・前後移動・診断実行はいずれも内部で store を操作し、
 * 必要に応じて再描画する (自己再帰的な render 呼び出し)。
 */
export function createQuestionsView(
  options: CreateQuestionsViewOptions,
): QuestionsView {
  const { container, store, questions, onNavigateToResult, interlude } = options;

  // 「診断する」で未回答一覧が非空だった場合に強調すべき質問IDの集合 (Req 8.4)。
  // 次に render するときに該当質問であれば強調表示に用いる。
  let missingHighlights: ReadonlySet<QuestionId> = new Set<QuestionId>();

  /** 表示中の質問番号 (1-based) に対応する質問定義を取得する。 */
  function currentQuestion(): QuestionDef | undefined {
    const index = store.currentIndex(); // 1〜20
    return questions[index - 1];
  }

  /**
   * render: 現在の状態に基づいて画面を描画する。
   *
   * - 進捗バー (回答済み / 総数 / 残り)
   * - 設問文
   * - 5 件のリッカート選択肢 (選択済みは aria-pressed)
   * - 前へ / 次へ ボタン (境界では無効化)
   * - 診断する ボタン
   * - 未回答強調時の案内メッセージ
   */
  function render(focus?: FocusTarget): void {
    // すでに質問画面が表示されていれば再描画 (選択・前へ・次へ等)。
    // 画面の表示アニメーション (フェードイン) は初回表示のときだけにし、
    // 再描画では止める。止めないと選択のたびに画面が白くちらつく。
    const isRerender = container.querySelector(":scope > .questions-view") !== null;

    container.replaceChildren();

    const question = currentQuestion();
    if (!question) {
      // 想定外: 質問定義が不足している場合は何も描画しない。
      return;
    }

    const root = document.createElement("section");
    root.className = isRerender
      ? "questions-view questions-view--rerender"
      : "questions-view";
    root.setAttribute("aria-label", "診断の質問");

    root.appendChild(createProgress());
    root.appendChild(createQuestionBlock(question));
    root.appendChild(createNavControls());

    // 未回答強調中は案内メッセージを表示する (Req 8.4 の補助)。
    if (missingHighlights.size > 0) {
      const notice = document.createElement("p");
      notice.className = "questions-view__notice";
      notice.setAttribute("role", "alert");
      notice.textContent = `未回答の質問が ${missingHighlights.size} 件あります。すべての質問に回答してください。`;
      root.appendChild(notice);
    }

    container.appendChild(root);
    restoreFocus(root, focus);
  }

  /**
   * 再描画で消えたフォーカスを戻す。
   * 画面を作り直すとフォーカスがページ先頭へ飛んでしまうため、
   * 選んだ選択肢にはそのまま、質問を移ったときは新しい設問文へフォーカスを置く。
   */
  function restoreFocus(root: HTMLElement, focus: FocusTarget | undefined): void {
    if (!focus) return;
    if (focus.kind === "choice") {
      root
        .querySelector<HTMLElement>(`.questions-view__choice[data-value="${focus.value}"]`)
        ?.focus();
      return;
    }
    const heading = root.querySelector<HTMLElement>(".questions-view__heading");
    if (heading) {
      heading.tabIndex = -1;
      heading.focus();
    }
  }

  /** 進捗表示 (F-08 / Req 6.1, 6.2, 6.3) を生成する。 */
  function createProgress(): HTMLElement {
    const progress = store.progress();
    const wrapper = document.createElement("div");
    wrapper.className = "questions-view__progress";

    const text = document.createElement("p");
    text.className = "questions-view__progress-text";
    text.dataset.answered = String(progress.answered);
    text.dataset.total = String(progress.total);
    text.dataset.remaining = String(progress.remaining);
    text.textContent = `回答済み ${progress.answered} / ${progress.total} 問（残り ${progress.remaining} 問）`;

    wrapper.appendChild(text);

    // 進捗ゲージ: 回答済み割合を塗り幅で表す。上の文字と同じ内容なので読み上げない。
    const bar = document.createElement("div");
    bar.className = "questions-view__progress-bar";
    bar.setAttribute("aria-hidden", "true");
    const fill = document.createElement("div");
    fill.className = "questions-view__progress-fill";
    const ratio = progress.total > 0 ? progress.answered / progress.total : 0;
    fill.style.width = `${Math.round(ratio * 100)}%`;
    bar.appendChild(fill);
    wrapper.appendChild(bar);

    return wrapper;
  }

  /** 設問文と 5 件の選択肢を含むブロックを生成する。 */
  function createQuestionBlock(question: QuestionDef): HTMLElement {
    const block = document.createElement("div");
    block.className = "questions-view__question";
    block.dataset.questionId = question.id;

    // 未回答強調対象なら強調クラスを付与する (Req 8.4)。
    if (missingHighlights.has(question.id)) {
      block.classList.add("questions-view__question--missing");
      block.dataset.missing = "true";
    }

    // 設問文はこの画面の主見出し (h1)。質問を移ったときはここへフォーカスを移す。
    const index = store.currentIndex();
    const headingId = `question-heading-${question.id}`;
    const heading = document.createElement("h1");
    heading.id = headingId;
    heading.className = "questions-view__heading";
    const number = document.createElement("span");
    number.className = "questions-view__number";
    number.textContent = `Q${index}`;
    heading.append(number, document.createTextNode(question.text));
    block.appendChild(heading);

    const choiceList = document.createElement("div");
    choiceList.className = "questions-view__choices";
    choiceList.setAttribute("role", "group");
    choiceList.setAttribute("aria-labelledby", headingId);

    const selected = store.getAnswer(question.id);

    // 表示は「当てはまる」側を上にする (答えやすさのため)。
    // 並べる順番だけを逆にし、各ボタンが持つ値 (ChoiceValue) は変えない。
    const buttons = question.choices.map((label, i) => {
      const value = CHOICE_VALUES[i] as ChoiceValue;
      return createChoiceButton(question.id, value, label, selected === value);
    });
    buttons.reverse().forEach((button) => choiceList.appendChild(button));

    block.appendChild(choiceList);
    return block;
  }

  /** 1 件の選択肢ボタンを生成する。選択で setAnswer を呼び再描画する。 */
  function createChoiceButton(
    questionId: QuestionId,
    value: ChoiceValue,
    label: string,
    isSelected: boolean,
  ): HTMLButtonElement {
    const button = document.createElement("button");
    button.type = "button";
    button.className = isSelected
      ? "questions-view__choice questions-view__choice--selected"
      : "questions-view__choice";
    button.dataset.value = value;
    button.setAttribute("aria-pressed", String(isSelected));
    button.textContent = label;

    button.addEventListener("click", () => {
      // 回答を保持する (Req 5.1)。選択後は強調を解除して再描画する。
      store.setAnswer(questionId, value);
      missingHighlights = new Set<QuestionId>();
      render({ kind: "choice", value });
    });

    return button;
  }

  /** 前へ / 次へ / 診断する の操作ボタン群を生成する。 */
  function createNavControls(): HTMLElement {
    const controls = document.createElement("div");
    controls.className = "questions-view__controls";

    const index = store.currentIndex();

    // 前へ (Req 7.2 / 7.4): 先頭 (1) では無効化する。
    const prevButton = document.createElement("button");
    prevButton.type = "button";
    prevButton.className = "questions-view__prev";
    prevButton.textContent = "前へ";
    prevButton.disabled = index <= 1;
    prevButton.addEventListener("click", () => {
      store.gotoPrev();
      render({ kind: "heading" });
    });
    controls.appendChild(prevButton);

    // 表示中の質問に答えるまでは「次へ」「診断する」を押せない (1問ずつ答えてもらう)。
    const question = currentQuestion();
    const answered = question !== undefined && store.getAnswer(question.id) !== undefined;
    const isLast = index >= store.progress().total;
    const hintId = "questions-view-hint";

    if (!isLast) {
      // 次へ (Req 7.1): 答えたら主ボタンとして目立たせる。
      const nextButton = document.createElement("button");
      nextButton.type = "button";
      nextButton.className = answered
        ? "questions-view__next questions-view__next--ready"
        : "questions-view__next";
      nextButton.textContent = "次へ";
      nextButton.disabled = !answered;
      if (!answered) nextButton.setAttribute("aria-describedby", hintId);
      nextButton.addEventListener("click", () => {
        if (interlude && index === interlude.afterIndex && interlude.shouldShow()) {
          interlude.show(container, () => {
            store.gotoNext();
            render({ kind: "heading" });
          });
          return;
        }
        store.gotoNext();
        render({ kind: "heading" });
      });
      controls.appendChild(nextButton);
    } else {
      // 診断する (Req 8.3 / 8.4): 最後の質問でだけ出す。必須チェックは念のため残す。
      const diagnoseButton = document.createElement("button");
      diagnoseButton.type = "button";
      diagnoseButton.className = answered
        ? "questions-view__diagnose questions-view__diagnose--ready"
        : "questions-view__diagnose";
      diagnoseButton.textContent = "診断する";
      diagnoseButton.disabled = !answered;
      if (!answered) diagnoseButton.setAttribute("aria-describedby", hintId);
      diagnoseButton.addEventListener("click", () => {
        handleDiagnose();
      });
      controls.appendChild(diagnoseButton);
    }

    // 押せない理由を添える (無効なボタンだけでは分からないため)。
    const wrapper = document.createElement("div");
    wrapper.appendChild(controls);
    if (!answered) {
      const hint = document.createElement("p");
      hint.id = hintId;
      hint.className = "questions-view__hint";
      hint.textContent = isLast
        ? "選択肢を選ぶと「診断する」を押せます。"
        : "選択肢を選ぶと「次へ」を押せます。";
      wrapper.appendChild(hint);
    }

    return wrapper;
  }

  /**
   * handleDiagnose: 「診断する」押下時の処理 (F-10 / Req 8.3, 8.4)。
   *
   * - store.validateRequired() の結果が非空なら、result への遷移を中止し、
   *   未回答の質問IDを強調対象として記録したうえで再描画する (Req 8.3, 8.4)。
   * - 空配列なら onNavigateToResult を呼び診断結果画面へ進む。
   */
  function handleDiagnose(): void {
    const missing = store.validateRequired();

    if (missing.length > 0) {
      // 未回答あり: 遷移を中止し、未回答箇所を強調表示する (Req 8.3, 8.4)。
      missingHighlights = new Set<QuestionId>(missing);
      // 最初の未回答質問へ移動して利用者に示す。
      const firstMissingIndex = indexOfQuestion(missing[0]);
      if (firstMissingIndex !== -1) {
        moveToIndex(firstMissingIndex + 1);
      }
      render({ kind: "heading" });
      return;
    }

    // 全問回答済み: 強調を解除し診断結果画面へ遷移する (Req 8 完了ケース)。
    // 最後の問題のあとにはさむ画面があれば、先にそれを出す。
    missingHighlights = new Set<QuestionId>();
    if (interlude && interlude.afterIndex === store.progress().total && interlude.shouldShow()) {
      interlude.show(container, onNavigateToResult);
      return;
    }
    onNavigateToResult();
  }

  /** 質問IDの questions 配列上のインデックス (0-based) を返す。見つからなければ -1。 */
  function indexOfQuestion(questionId: QuestionId): number {
    return questions.findIndex((q) => q.id === questionId);
  }

  /**
   * moveToIndex: 表示中質問番号を targetIndex (1-based) まで前後移動で合わせる。
   *
   * DiagnosisStore は番号を直接設定する API を持たないため、現在位置との差分だけ
   * gotoNext / gotoPrev を呼んで移動する (境界は store 側でクランプされる)。
   */
  function moveToIndex(targetIndex: number): void {
    let guard = store.progress().total; // 無限ループ防止の上限。
    while (store.currentIndex() < targetIndex && guard-- > 0) {
      store.gotoNext();
    }
    guard = store.progress().total;
    while (store.currentIndex() > targetIndex && guard-- > 0) {
      store.gotoPrev();
    }
  }

  return { render };
}
