/**
 * SPA エントリポイント: 全コンポーネントの統合と起動フロー (タスク 12.1)
 *
 * design.md「Components and Interfaces」「Example Usage（主要フロー）」に準拠し、
 * Router / DiagnosisStore / SurveyStore / DiagnosisEngine / ApiClient /
 * ErrorHandler / MapRenderer を生成して各 View へ結線する。
 *
 * 起動時:
 *   1. questions.json を fetch し、表示用の質問定義・診断用の重み定義 (QuestionWeight[])・
 *      要因メタ (FactorMeta[]) を得る。
 *   2. sessionId を生成 (crypto.randomUUID())。
 *   3. 全ストア/エンジン/ApiClient/ErrorHandler/MapRenderer を構築する。
 *   4. 同意状態 (consented / sessionId / consentAt) をアプリレベルで保持し、
 *      Router のゲート判定コンテキストへ供給する。
 *   5. Router.onNavigate で各 ViewName に対応する View を #app へ描画する。
 *
 * 画面遷移フロー:
 *   Top → About → Consent → PreSurvey → Questions → Result → NextAction → PostSurvey → Complete
 *   (NextAction はタイプがあるときだけ。全部0点でタイプが無いときは Result から PostSurvey へ。
 *    カードを選ぶのは必須で、選ばずに PostSurvey を開くと NextAction へ戻す)
 *
 * フレームワーク非依存の Vanilla TS で実装する。
 */

import "@/styles/global.css";
import { createRouter, type Router, type ViewName } from "@/router/router";
import { createDiagnosisStore } from "@/store/diagnosisStore";
import type { Group } from "@/store/surveyStore";
import type { FactorMeta } from "@/engine/diagnose";
import { createErrorHandler } from "@/api/errorHandler";
import {
  createApiClient,
  type HiddenMapResponse,
  type NextCardChoice,
  type TipsRecord,
  type TipsVariant,
} from "@/api/apiClient";
import { loadNextCards, type NextCardCatalog } from "@/engine/nextCards";
import { renderNextActionView } from "@/views/nextActionView";
import { renderTipsLoading, renderTipsView, TIPS_AFTER_QUESTION } from "@/views/tipsView";
import { isFactorOrderValid } from "@/api/resultMapping";
import { loadTypeCatalog, type TypeCatalog } from "@/engine/typeCatalog";
import { initTestModeFromUrl, isTestMode } from "@/config";
import { createMapRenderer } from "@/views/mapRenderer";
import { renderTopView } from "@/views/topView";
import { renderAboutView } from "@/views/aboutView";
import { renderConsentView } from "@/views/consentView";
import { createPreSurveyView } from "@/views/preSurveyView";
import { createQuestionsView, type QuestionDef } from "@/views/questionsView";
import { createResultView } from "@/views/resultView";
import { renderPostSurveyView } from "@/views/postSurveyView";
import { renderCompleteView } from "@/views/completeView";
import type { QuestionId } from "@/models/types";
import { focusViewHeading } from "@/views/a11y";

// ============================================================
// 画面ごとのページタイトルとステップ表示
// ============================================================

const APP_NAME = "もやもや～ん";

/** 画面ごとのページタイトル (タブ名・読み上げで今いる画面が分かるように)。 */
const PAGE_TITLES: Record<ViewName, string> = {
  top: APP_NAME,
  about: "アプリの説明",
  consent: "利用同意",
  preSurvey: "事前アンケート",
  questions: "質問に答える",
  result: "診断結果",
  nextAction: "次の一歩",
  postSurvey: "事後アンケート",
  complete: "診断が完了しました",
};

/** ステップ表示に出す画面の並び (トップと完了画面には出さない)。 */
const FLOW_STEPS: readonly ViewName[] = [
  "about",
  "consent",
  "preSurvey",
  "questions",
  "result",
  "nextAction",
  "postSurvey",
];

/**
 * renderFlowStep: 「STEP 3 / 6　事前アンケート」と進み具合のバーを出す。
 * 対象外の画面では隠す。バーは文字と同じ内容なので読み上げない。
 */
function renderFlowStep(view: ViewName): void {
  const el = document.getElementById("flow-step");
  if (!el) return;
  const index = FLOW_STEPS.indexOf(view);
  if (index === -1) {
    el.hidden = true;
    el.replaceChildren();
    return;
  }

  const text = document.createElement("p");
  text.className = "flow-step__text";
  const count = document.createElement("span");
  count.className = "flow-step__count";
  count.textContent = `STEP ${index + 1} / ${FLOW_STEPS.length}`;
  const name = document.createElement("span");
  name.className = "flow-step__name";
  name.textContent = PAGE_TITLES[view];
  text.append(count, name);

  const bar = document.createElement("ol");
  bar.className = "flow-step__bar";
  bar.setAttribute("aria-hidden", "true");
  FLOW_STEPS.forEach((_, i) => {
    const seg = document.createElement("li");
    seg.className =
      i < index ? "flow-step__seg is-done" : i === index ? "flow-step__seg is-current" : "flow-step__seg";
    bar.appendChild(seg);
  });

  el.replaceChildren(text, bar);
  el.hidden = false;
}

// ============================================================
// questions.json のスキーマ
// ============================================================

/**
 * questions.json の 1 問分のレコード。
 * 表示用 (text / choices) と診断用 (weights) を併せ持つ。
 */
interface QuestionRecord {
  id: QuestionId;
  text: string;
  choices: [string, string, string, string, string];
  weights: Record<string, number>;
}

/** questions.json 全体のスキーマ。 */
interface QuestionsFile {
  version: number;
  factorMeta: FactorMeta[];
  questions: QuestionRecord[];
}

/**
 * loadQuestions: public/questions.json を読み込み、
 * 表示用 QuestionDef[] と要因メタ FactorMeta[] に分解する。
 * (採点はバックエンドで行う。weights はバックエンドの scoring.py と同じ値を置いている)
 */
async function loadQuestions(): Promise<{
  questions: QuestionDef[];
  factorMeta: FactorMeta[];
}> {
  const res = await fetch("/questions.json", { cache: "no-cache" });
  if (!res.ok) {
    throw new Error(`questions.json の読み込みに失敗しました (status: ${res.status})`);
  }
  const file = (await res.json()) as QuestionsFile;

  const questions: QuestionDef[] = file.questions.map((q) => ({
    id: q.id,
    text: q.text,
    choices: q.choices,
  }));

  return { questions, factorMeta: file.factorMeta };
}

// ============================================================
// アプリ状態 (同意・セッション)
// ============================================================

/** アプリレベルで保持する同意・セッション状態 (F-03 / Req 3)。 */
interface AppState {
  /** 利用同意が「同意あり」として記録されているか (Req 3.2)。 */
  consented: boolean;
  /** クライアント生成の sessionId (Req 3.3 / 3.6)。 */
  sessionId: string;
  /** ISO8601 形式の同意日時 (Req 3.3)。未同意なら undefined。 */
  consentAt?: string;
  /** 事前アンケート送信 (API-01) で発行された診断ID・群・テストモードか */
  diagnosis?: DiagnosisInfo;
}

interface DiagnosisInfo {
  diagnosisId: string;
  group: Group;
  isTest: boolean;
  /** 事前アンケートで選んだ原因 (分類ID 1〜10 と 98・99)。診断途中の Tips で使う */
  preCauses: number[];
  /** 診断途中の Tips で見せたもの。まだ出していなければ undefined (1 回だけ出す) */
  tips?: TipsRecord;
  /** 診断結果のタイプID。全部0点なら null、まだ結果を出していなければ undefined */
  typeId?: string | null;
  /** 次の一歩カードで選んだもの (事後アンケートで一緒に送る) */
  nextCard?: NextCardChoice;
}

function parseNextCard(value: unknown): NextCardChoice | undefined {
  if (typeof value !== "object" || value === null) return undefined;
  const { cardId, snapshotAt } = value as { cardId?: unknown; snapshotAt?: unknown };
  if (cardId === null) return { cardId: null }; // 全部パス
  if (!Number.isInteger(cardId)) return undefined;
  return { cardId: cardId as number, snapshotAt: typeof snapshotAt === "string" ? snapshotAt : undefined };
}

const TIPS_VARIANTS: readonly TipsVariant[] = ["aware", "hidden", "other", "generic", "no_data"];

function parseTips(value: unknown): TipsRecord | undefined {
  if (typeof value !== "object" || value === null) return undefined;
  const { variant, snapshotAt } = value as { variant?: unknown; snapshotAt?: unknown };
  if (!TIPS_VARIANTS.includes(variant as TipsVariant)) return undefined;
  return { variant: variant as TipsVariant, snapshotAt: typeof snapshotAt === "string" ? snapshotAt : undefined };
}

/** 診断IDなどをタブを閉じるまで保持する (再読み込みしても続きから送れるように) */
const DIAGNOSIS_KEY = "moyamoya.diagnosis.v1";

function saveDiagnosisInfo(info: DiagnosisInfo): void {
  try {
    sessionStorage.setItem(DIAGNOSIS_KEY, JSON.stringify(info));
  } catch {
    // 保存できなくても画面は続ける
  }
}

function loadDiagnosisInfo(): DiagnosisInfo | undefined {
  try {
    const parsed = JSON.parse(sessionStorage.getItem(DIAGNOSIS_KEY) ?? "null");
    if (parsed && typeof parsed.diagnosisId === "string" && (parsed.group === "A" || parsed.group === "B")) {
      const preCauses = Array.isArray(parsed.preCauses)
        ? parsed.preCauses.filter((c: unknown): c is number => Number.isInteger(c))
        : [];
      return {
        diagnosisId: parsed.diagnosisId,
        group: parsed.group,
        isTest: parsed.isTest === true,
        preCauses,
        tips: parseTips(parsed.tips),
        typeId: typeof parsed.typeId === "string" || parsed.typeId === null ? parsed.typeId : undefined,
        nextCard: parseNextCard(parsed.nextCard),
      };
    }
  } catch {
    // 壊れていれば無かったことにする
  }
  return undefined;
}

/** テストモードの間、画面の上に帯を出す (本番の切り替え漏れに気づけるように) */
function renderTestModeBanner(): void {
  if (document.getElementById("test-mode-banner")) return;
  const banner = document.createElement("div");
  banner.id = "test-mode-banner";
  banner.className = "test-mode-banner";
  banner.setAttribute("role", "note");
  banner.textContent = "テストモード：この回答はテストデータとして保存され、分析には使われません";
  document.body.prepend(banner);
}

// ============================================================
// 起動
// ============================================================

async function bootstrap(): Promise<void> {
  const app = document.getElementById("app");
  if (!app) {
    throw new Error("#app が見つかりません");
  }

  // URL に ?test=1 があればテストモードにする (そのタブの間有効)
  initTestModeFromUrl();
  if (isTestMode()) renderTestModeBanner();

  // ---- 1. 質問定義の読み込み (診断エンジンへ渡す) ----
  let loaded: Awaited<ReturnType<typeof loadQuestions>>;
  try {
    loaded = await loadQuestions();
  } catch (error) {
    renderFatal(app, "質問の読み込みに失敗しました。ページを再読み込みしてください。");
    console.error(error);
    return;
  }
  const { questions, factorMeta } = loaded;
  if (!isFactorOrderValid(factorMeta)) {
    renderFatal(app, "質問データの形式が正しくありません。管理者に連絡してください。");
    console.error("questions.json の factorMeta が分類ID (1〜10) の順になっていません");
    return;
  }

  // タイプ定義 (175件) を読み込み、すべてのタイプIDがそろっているか確かめる。
  // API の circles / type_categories から作ったIDが必ず見つかるようにするため。
  let typeCatalog: TypeCatalog;
  try {
    typeCatalog = await loadTypeCatalog();
  } catch (error) {
    renderFatal(app, "診断結果の表示に使うデータの読み込みに失敗しました。管理者に連絡してください。");
    console.error(error);
    return;
  }

  // 次の一歩カードの定義。カードを選ぶのは必須 (2026-12-16) なので、読めなければタイプ定義と同じく先へ進めない
  // (読めないまま次の一歩を飛ばすと、カード無しで事後アンケートを送ることになり、API に断られる)。
  let nextCards: NextCardCatalog;
  try {
    nextCards = await loadNextCards();
  } catch (error) {
    renderFatal(app, "診断結果の表示に使うデータの読み込みに失敗しました。ページを再読み込みしてください。");
    console.error(error);
    return;
  }
  const cardsFor = (typeId: string | null | undefined) => (typeId ? nextCards.cardsFor(typeId) : []);

  // ---- 2. sessionId を生成 (起動時に一意発行) ----
  const appState: AppState = {
    consented: false,
    sessionId: crypto.randomUUID(),
    diagnosis: loadDiagnosisInfo(),
  };
  if (appState.diagnosis?.isTest) renderTestModeBanner();

  // ---- 3. ストア/エンジン/ApiClient/ErrorHandler/MapRenderer を構築 ----
  const diagnosisStore = createDiagnosisStore({ sessionId: appState.sessionId });

  // 中断・再開 (F-24): 保存済み状態が妥当なら復元し、アプリ状態へ反映する。
  // 不在/破損/範囲外の場合は restore() が false を返し、新規開始状態のまま進む。
  if (diagnosisStore.restore()) {
    appState.sessionId = diagnosisStore.getSessionId();
    appState.consented = diagnosisStore.isConsented();
  }
  const errorHandler = createErrorHandler();
  const apiClient = createApiClient({ errorHandler });
  const mapRenderer = createMapRenderer();
  /** 診断途中の Tips 用の集計 (1 回だけ取りに行く)。null は取得失敗 */
  let hiddenMapRequest: Promise<HiddenMapResponse | null> | undefined;

  // ---- 4. Router を構築 (同意ゲート・必須チェックのコンテキストをアプリ状態に結線) ----
  // onNavigate は後で代入するため、クロージャ経由で router を参照できるようにする。
  let router: Router;

  /**
   * 画面を描き、ページタイトル・ステップ表示を合わせる。
   * 画面を切り替えたとき (初回表示以外) は先頭に戻し、見出しへフォーカスを移して
   * 新しい画面の先頭から読み上げられるようにする。
   * 診断結果画面は結果を受け取ってから見出しを描くので、フォーカスは画面側で移す。
   */
  const showView = (view: ViewName, isFirst = false): void => {
    document.title = view === "top" ? APP_NAME : `${PAGE_TITLES[view]}｜${APP_NAME}`;
    renderFlowStep(view);
    renderView(view);
    if (!isFirst) {
      window.scrollTo({ top: 0 });
      focusViewHeading(app);
    }
  };

  const renderView = (view: ViewName): void => {
    switch (view) {
      case "top":
        renderTopView(app, {
          navigate: (v) => router.navigate(v),
        });
        break;

      case "about":
        renderAboutView(app, {
          navigate: (v) => router.navigate(v),
        });
        break;

      case "consent":
        renderConsentView(app, {
          navigate: (v) => router.navigate(v),
          getSessionId: () => appState.sessionId,
          generateSessionId: () => crypto.randomUUID(),
          // Req 3.2 / 3.3: 同意ありを記録し sessionId・同意日時を関連付ける。
          onConsent: (sessionId, consentAt) => {
            appState.sessionId = sessionId;
            appState.consentAt = consentAt;
            appState.consented = true;
            // 中断・再開 (F-24): 保存される PersistedState へ反映する。
            diagnosisStore.setConsented(true);
          },
          // Req 3.4: 非同意時は同意状態を記録しない。
          onDecline: () => {
            appState.consented = false;
            appState.consentAt = undefined;
            diagnosisStore.setConsented(false);
          },
        });
        break;

      case "preSurvey": {
        const preView = createPreSurveyView(app, {
          apiClient,
          // 保存成功 → 診断IDなどを保持して質問画面へ遷移する。
          onSuccess: (res, causes) => {
            appState.diagnosis = {
              diagnosisId: res.diagnosisId,
              group: res.group,
              isTest: res.isTest,
              preCauses: causes,
            };
            saveDiagnosisInfo(appState.diagnosis);
            if (res.isTest) renderTestModeBanner();
            router.navigate("questions");
          },
        });
        preView.render();
        break;
      }

      case "questions": {
        // Tips (20問目のあと・結果の前): まだ出していなければ、質問画面に入った時点で集計を
        // 取りに行っておく (20問目に着くころには届いている)。取れなかったときは一般的な文だけを出す。
        const needsTips = (): boolean => appState.diagnosis !== undefined && appState.diagnosis.tips === undefined;
        if (needsTips() && hiddenMapRequest === undefined) {
          hiddenMapRequest = apiClient.getHiddenMap().then((res) => (res.ok ? res.data : null));
        }
        const questionsView = createQuestionsView({
          container: app,
          store: diagnosisStore,
          questions,
          // 必須チェックを満たしたときに診断結果画面へ遷移する (Req 8.6)。
          onNavigateToResult: () => router.navigate("result"),
          interlude: {
            afterIndex: TIPS_AFTER_QUESTION,
            shouldShow: needsTips,
            show: (container, done) => {
              renderTipsLoading(container);
              window.scrollTo({ top: 0 });
              const request = hiddenMapRequest ?? apiClient.getHiddenMap().then((res) => (res.ok ? res.data : null));
              void request.then((map) => {
                const info = appState.diagnosis;
                if (!info) return done();
                info.tips = renderTipsView(container, {
                  map,
                  selectedCauses: info.preCauses,
                  labelOf: (id) => factorMeta[id - 1]?.label ?? "",
                  onNext: () => {
                    window.scrollTo({ top: 0 });
                    done();
                  },
                });
                saveDiagnosisInfo(info);
                window.scrollTo({ top: 0 });
              });
            },
          },
        });
        questionsView.render();
        break;
      }

      case "result": {
        const resultView = createResultView(app, {
          store: diagnosisStore,
          factorMeta,
          typeCatalog,
          apiClient,
          mapRenderer,
          getDiagnosisId: () => appState.diagnosis?.diagnosisId,
          getTips: () => appState.diagnosis?.tips,
          navigateToPostSurvey: () => router.navigate("postSurvey"),
          canShowNextAction: (typeId) => cardsFor(typeId).length > 0,
          navigateToNextAction: () => router.navigate("nextAction"),
          onTypeDecided: (typeId) => {
            const info = appState.diagnosis;
            if (!info || info.typeId === typeId) return;
            info.typeId = typeId;
            info.nextCard = undefined; // タイプが変われば、前に選んだカードは使えない
            saveDiagnosisInfo(info);
          },
          navigateToTop: () => router.navigate("top"),
        });
        // enter は API-02 で採点→描画を行う非同期処理。
        void resultView.enter();
        break;
      }

      case "nextAction": {
        const info = appState.diagnosis;
        const typeId = info?.typeId;
        const cards = cardsFor(typeId);
        if (!info || !typeId || cards.length === 0) {
          // 出せるカードが無い (全部0点でタイプが無い) ときは事後アンケートへ
          router.navigate("postSurvey");
          break;
        }
        renderNextActionView(app, {
          apiClient,
          typeId,
          typeName: typeCatalog.get(typeId)?.name,
          cards,
          getChoice: () => info.nextCard,
          setChoice: (choice) => {
            info.nextCard = choice;
            saveDiagnosisInfo(info);
          },
          navigateToResult: () => router.navigate("result"),
          navigateToPostSurvey: () => router.navigate("postSurvey"),
        });
        break;
      }

      case "postSurvey": {
        // カードを出すタイプ (A群) なのにまだ選んでいなければ、次の一歩の画面へ戻す (選ぶのは必須)
        const info = appState.diagnosis;
        if (info && info.group === "A" && cardsFor(info.typeId).length > 0 && info.nextCard === undefined) {
          router.navigate("nextAction");
          break;
        }
        renderPostSurveyView(app, {
          apiClient,
          getDiagnosisId: () => appState.diagnosis?.diagnosisId,
          getGroup: () => appState.diagnosis?.group ?? "A",
          getNextCard: () => appState.diagnosis?.nextCard,
          // Req 12.7 / 13.1: 保存成功後に完了画面へ遷移する。
          navigateToComplete: () => router.navigate("complete"),
        });
        break;
      }

      case "complete":
        renderCompleteView(app, { diagnosisId: appState.diagnosis?.diagnosisId });
        break;
    }
  };

  router = createRouter({
    context: {
      // Req 3.5: 同意前は preSurvey 以降への遷移を禁止する。
      isConsented: () => appState.consented,
      // Req 8.5 / 8.6: 全20問が回答済み (未回答一覧が空) のときのみ result 許可。
      isRequiredSatisfied: () => diagnosisStore.validateRequired().length === 0,
    },
    initial: "top",
    onNavigate: (view) => {
      showView(view);
    },
  });

  // ---- 5. 初期画面を描画して起動フローを開始する (Top) ----
  showView(router.current(), true);
}

/** 致命的エラー時のフォールバック表示。 */
function renderFatal(app: HTMLElement, message: string): void {
  app.replaceChildren();
  const section = document.createElement("section");
  section.className = "view view--error";
  section.setAttribute("role", "alert");
  const p = document.createElement("p");
  p.textContent = message;
  section.appendChild(p);
  app.appendChild(section);
}

// ブラウザ起動。
void bootstrap();
