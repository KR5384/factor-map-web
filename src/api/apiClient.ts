/**
 * ApiClient（バックエンド連携 F-03 / F-04 / F-11 / F-14）
 *
 * factor-map-api の API仕様書 (Box: 10_アプリ開発/API仕様書.xlsx) に準拠する。
 *   API-01 POST /api/v1/surveys/pre       利用同意＋事前アンケート (診断IDが発行される)
 *   API-02 POST /api/v1/factor-analyses   20問の回答を送り、採点結果を受け取る
 *   API-03 POST /api/v1/surveys/post      事後アンケート (次の一歩カードで選んだカードも一緒に送る)
 *   GET /api/v1/stats/hidden-map / next-cards   Tips・次の一歩カードの集計
 *
 * - 画面側には共通の {@link ApiResponse} で返す (成功: data / 失敗: error)
 * - 10 秒でタイムアウトし、通信失敗・HTTP エラーは {@link ErrorHandler} へ通知する (F-20)
 * - テストモード (?test=1) のときは事前アンケートに X-Test-Mode: 1 を付ける
 */

import type { ApiResponse, AppError, DiagnosisAnswers } from "@/models/types";
import { TOTAL_QUESTIONS } from "@/models/types";
import type { ErrorHandler } from "@/api/errorHandler";
import { API_BASE_URL, CLIENT_VERSION, CONSENT_VERSION, isTestMode } from "@/config";
import type { Group } from "@/store/surveyStore";

// ============================================================
// 定数
// ============================================================

/** POST のタイムアウト (ミリ秒) */
export const DEFAULT_TIMEOUT_MS = 10_000;

export const ENDPOINTS = {
  preSurvey: "/api/v1/surveys/pre",
  diagnosis: "/api/v1/factor-analyses",
  postSurvey: "/api/v1/surveys/post",
  hiddenMap: "/api/v1/stats/hidden-map",
  nextCards: "/api/v1/stats/next-cards",
} as const;

// ============================================================
// 画面側の型 (camelCase)
// ============================================================

export interface PreSurveyRequest {
  /** P5 このアプリは初めてか (1 初めて / 0 前にも使った) */
  firstTime: number;
  frequency: number;
  explain: number;
  relation: number;
  nextStep: number;
  causes: number[];
  ageGroup?: string;
}

export interface PreSurveyResponse {
  diagnosisId: string;
  group: Group;
  /** true なら本番データではない (テストモード) */
  isTest: boolean;
}

export interface DiagnosisRequest {
  diagnosisId: string;
  /** 診断20問の回答 (q1〜q20、"0"〜"4") */
  answers: DiagnosisAnswers;
  /** 診断途中の Tips で見せたもの。Tips を出していなければ省く */
  tips?: TipsRecord;
}

/**
 * 診断途中の Tips (隠れもやもやマップ) で何を見せたか。API-02 で送り、DB に残す。
 *   aware   = 選んだ分類がすべて自覚型      hidden  = 隠れ型を1つ以上選んでいる
 *   other   = どちらにも当たらない           generic = 分類を選んでいない (98・99)
 *   no_data = 人数不足・取得失敗で図を出さず、一般的な文だけ見せた
 */
export type TipsVariant = "aware" | "hidden" | "other" | "generic" | "no_data";

export interface TipsRecord {
  variant: TipsVariant;
  /** 見せた集計の generated_at。図を出さなかったときは undefined */
  snapshotAt?: string;
}

/** 隠れもやもやマップの 1 分類分 (割合は 0〜100 の %) */
export interface HiddenMapCategory {
  category_id: number;
  pre_count: number;
  /** 事前アンケートでこの分類を選んだ人の割合 */
  pre_rate: number;
  shown_count: number;
  hidden_count: number;
  /** 結果に出た人のうち、事前に選んでいなかった人の割合。結果に一度も出ていなければ null */
  hidden_rate: number | null;
  /** いちばん強いもやもや (メインの分類) として出た人数 */
  main_count: number;
  /** 全分類の平均で区切った区分。どちらにも当たらなければ null */
  zone: "hidden" | "aware" | null;
}

/** GET /api/v1/stats/hidden-map のレスポンス (バックエンドの形のまま)。 */
export interface HiddenMapResponse {
  generated_at: string;
  /** 集計した人数 */
  people: number;
  /** 図を出すのに必要な人数 */
  min_people: number;
  /** false の間は categories が空 (人数不足) */
  available: boolean;
  mean_pre_rate: number | null;
  mean_hidden_rate: number | null;
  categories: HiddenMapCategory[];
}

/** 順位つきの分類 (rank は 1 始まり) */
export interface RankedCategory {
  rank: number;
  category_id: number;
  score: number;
}

/**
 * API-02 のレスポンス (バックエンドの形のまま。API仕様書 0.3「API-02 診断」)。
 *
 * 表示ルールはバックエンド (factor-map-api の scoring.py) が決める。画面では計算しない。
 *   - circles        : 円に出す分類。点数の高い順に最大5つ、20点未満は出さない (タイプの分類は必ず出す)
 *   - type_categories: タイプの分類。1位の85%以上かつ50点以上、最大3つ。
 *                      1位が50点未満 (low_moyamoya) は1位の1つ、全部0点なら空
 *   - links          : タイプの分類どうしの組 (2つなら1本、3つなら3本)
 */
export interface FactorAnalysisResponse {
  diagnosis_id: string;
  scoring_version: string;
  /** 10分類すべての点数 (分類ID順) */
  scores: { category_id: number; score: number }[];
  /** 円に出す分類 (順位順、0〜5件) */
  circles: RankedCategory[];
  /** タイプの分類 (順位順、0〜3件) */
  type_categories: RankedCategory[];
  /** 1位の分類。全部0点のときだけ null */
  main_category_id: number | null;
  /** タイプID。分類IDを小さい順に2桁でつないだもの ("05" / "03-09" / "03-05-09")。全部0点なら null */
  result_type_id: string | null;
  /** 1位でも50点未満。true でもタイプ (1つ) は返る */
  low_moyamoya: boolean;
  /** 線でつなぐタイプの分類の組 */
  links: { from: number; to: number }[];
}

export interface PostSurveyRequest {
  diagnosisId: string;
  explain: number;
  relation: number;
  nextStep: number;
  /** A群のみ */
  fit?: number;
  /** A群のみ */
  discovery?: number;
  comment?: string;
  /** 次の一歩カードで選んだカード (全部パスも含む)。カードを出していなければ省く */
  nextCard?: NextCardChoice;
}

/** 次の一歩カードで選んだもの。API-03 で送り、DB に残す。 */
export interface NextCardChoice {
  /** 選んだカードID。5 枚とも「パス」したときは null (2026-12-16 全部パスも答えとして認める) */
  cardId: number | null;
  /** 選んだときに見せていた割合の generated_at。割合を出せていなければ undefined */
  snapshotAt?: string;
}

/** GET /api/v1/stats/next-cards のレスポンス (バックエンドの形のまま)。 */
export interface NextCardStatsResponse {
  generated_at: string;
  type_id: string;
  /** 集計に入った人数 (事後アンケートまで終え、カードを選ぶか全部パスした人) */
  people: number;
  /** カードごとに割合を出すのに必要な、そのカードが出た人数 */
  min_people: number;
  /** 5 枚のどれかに割合があれば true */
  available: boolean;
  /** そのタイプに出す 5 枚 (表示順)。タイプをまたいでカードごとに数える (2026-12-16)。
   *  shown = そのカードが出た人数、count = 選んだ人数、rate = 0〜100 の % (出た人が少ない間は null) */
  cards: { card_id: number; shown: number; count: number; rate: number | null }[];
}

export interface PostSurveyResponse {
  diagnosisId: string;
}

// ============================================================
// 変換 (純粋関数・テスト対象)
// ============================================================

/** 画面の回答 (q1:"0"〜"4") を API の形 (q01:1〜5) に変える。欠けがあれば null */
export function toApiAnswers(answers: DiagnosisAnswers): Record<string, number> | null {
  const out: Record<string, number> = {};
  for (let i = 1; i <= TOTAL_QUESTIONS; i++) {
    const raw = answers[`q${i}`];
    const n = Number(raw);
    if (raw === undefined || !Number.isInteger(n) || n < 0 || n > 4) return null;
    out[`q${String(i).padStart(2, "0")}`] = n + 1;
  }
  return out;
}

/** API のエラー項目名 (pre_explain など) を画面の項目名 (explain など) に変える */
export function toViewField(apiField: string | undefined): string | undefined {
  if (!apiField) return undefined;
  const special: Record<string, string> = {
    pre_first_time: "firstTime",
    pre_frequency: "frequency",
    pre_next_step: "nextStep",
    post_next_step: "nextStep",
    pre_causes: "causes",
    age_group: "ageGroup",
    post_fit: "fit",
    post_discovery: "discovery",
    post_comment: "comment",
  };
  if (special[apiField]) return special[apiField];
  return apiField.replace(/^(pre|post)_/, "");
}

// ============================================================
// 注入可能な依存 (テスト容易性)
// ============================================================

export type FetchFn = typeof fetch;

export interface ApiClientOptions {
  /** 接続先 (既定: config の API_BASE_URL) */
  baseUrl?: string;
  /** エラー通知先 (F-20) */
  errorHandler: ErrorHandler;
  /** fetch 実装 (既定: グローバル fetch) */
  fetchFn?: FetchFn;
  /** タイムアウト ms (既定: 10 秒) */
  timeoutMs?: number;
  /** テストモードか (既定: config の isTestMode) */
  isTestMode?: () => boolean;
}

export interface ApiClient {
  postPreSurvey(req: PreSurveyRequest): Promise<ApiResponse<PreSurveyResponse>>;
  postDiagnosis(req: DiagnosisRequest): Promise<ApiResponse<FactorAnalysisResponse>>;
  postPostSurvey(req: PostSurveyRequest): Promise<ApiResponse<PostSurveyResponse>>;
  /**
   * 隠れもやもやマップの集計を取る (診断途中の Tips 用)。
   * 取れなくても Tips は一般的な文で続けるので、ErrorHandler には通知しない。
   */
  getHiddenMap(): Promise<ApiResponse<HiddenMapResponse>>;
  /**
   * 次の一歩カードの割合を取る (タイプごと)。
   * 取れなくてもカードは選べるので、ErrorHandler には通知しない。
   */
  getNextCardStats(typeId: string): Promise<ApiResponse<NextCardStatsResponse>>;
}

// ============================================================
// 実装
// ============================================================

function preconditionError<T>(fields: string[]): ApiResponse<T> {
  return {
    ok: false,
    error: { code: "PRECONDITION", message: "入力内容を確認してください", fields },
  };
}

function isNonEmpty(value: string | undefined | null): value is string {
  return typeof value === "string" && value.trim().length > 0;
}

class ApiClientImpl implements ApiClient {
  private readonly baseUrl: string;
  private readonly errorHandler: ErrorHandler;
  private readonly fetchFn: FetchFn;
  private readonly timeoutMs: number;
  private readonly testMode: () => boolean;

  constructor(options: ApiClientOptions) {
    this.baseUrl = (options.baseUrl ?? API_BASE_URL).replace(/\/+$/, "");
    this.errorHandler = options.errorHandler;
    this.fetchFn = options.fetchFn ?? ((...args) => fetch(...args));
    this.timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
    this.testMode = options.isTestMode ?? isTestMode;
  }

  async postPreSurvey(req: PreSurveyRequest): Promise<ApiResponse<PreSurveyResponse>> {
    const headers: Record<string, string> = {};
    if (this.testMode()) headers["X-Test-Mode"] = "1";
    const res = await this.post<{ diagnosis_id: string; group: Group; is_test: boolean }>(
      ENDPOINTS.preSurvey,
      {
        consent: true,
        consent_version: CONSENT_VERSION,
        client_version: CLIENT_VERSION,
        pre_first_time: req.firstTime,
        pre_frequency: req.frequency,
        pre_explain: req.explain,
        pre_relation: req.relation,
        pre_next_step: req.nextStep,
        pre_causes: req.causes,
        age_group: req.ageGroup ?? null,
      },
      headers
    );
    if (!res.ok) return res;
    return {
      ok: true,
      data: { diagnosisId: res.data.diagnosis_id, group: res.data.group, isTest: res.data.is_test },
    };
  }

  async postDiagnosis(req: DiagnosisRequest): Promise<ApiResponse<FactorAnalysisResponse>> {
    if (!isNonEmpty(req.diagnosisId)) return preconditionError(["diagnosisId"]);
    const answers = toApiAnswers(req.answers);
    if (answers === null) return preconditionError(["answers"]);
    const body: Record<string, unknown> = { diagnosis_id: req.diagnosisId, answers };
    if (req.tips) {
      body.tips_variant = req.tips.variant;
      if (req.tips.snapshotAt) body.tips_snapshot_at = req.tips.snapshotAt;
    }
    return this.post<FactorAnalysisResponse>(ENDPOINTS.diagnosis, body);
  }

  async getHiddenMap(): Promise<ApiResponse<HiddenMapResponse>> {
    return this.getStats<HiddenMapResponse>(ENDPOINTS.hiddenMap);
  }

  async getNextCardStats(typeId: string): Promise<ApiResponse<NextCardStatsResponse>> {
    return this.getStats<NextCardStatsResponse>(`${ENDPOINTS.nextCards}?type_id=${encodeURIComponent(typeId)}`);
  }

  /** 集計の GET。テストモードならテストデータも含めた集計を取る。失敗しても ErrorHandler には通知しない。 */
  private async getStats<T>(path: string): Promise<ApiResponse<T>> {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), this.timeoutMs);
    try {
      const headers: Record<string, string> = {};
      if (this.testMode()) headers["X-Test-Mode"] = "1";
      const res = await this.fetchFn(`${this.baseUrl}${path}`, {
        method: "GET",
        headers,
        signal: controller.signal,
      });
      if (!res.ok) return await parseError<T>(res);
      return { ok: true, data: (await res.json()) as T };
    } catch (cause) {
      return {
        ok: false,
        error: { code: isAbortError(cause) ? "TIMEOUT" : "NETWORK", message: "集計を取得できませんでした" },
      };
    } finally {
      clearTimeout(timer);
    }
  }

  async postPostSurvey(req: PostSurveyRequest): Promise<ApiResponse<PostSurveyResponse>> {
    if (!isNonEmpty(req.diagnosisId)) return preconditionError(["diagnosisId"]);
    const body: Record<string, unknown> = {
      diagnosis_id: req.diagnosisId,
      post_explain: req.explain,
      post_relation: req.relation,
      post_next_step: req.nextStep,
      post_comment: req.comment?.trim() ? req.comment.trim() : null,
    };
    if (req.fit !== undefined) body.post_fit = req.fit;
    if (req.discovery !== undefined) body.post_discovery = req.discovery;
    if (req.nextCard?.cardId === null) {
      body.next_card_all_pass = true;
    } else if (req.nextCard) {
      body.next_card_id = req.nextCard.cardId;
      if (req.nextCard.snapshotAt) body.next_card_snapshot_at = req.nextCard.snapshotAt;
    }
    const res = await this.post<{ diagnosis_id: string }>(ENDPOINTS.postSurvey, body);
    if (!res.ok) return res;
    return { ok: true, data: { diagnosisId: res.data.diagnosis_id } };
  }

  /**
   * 共通 POST。成功時はレスポンス JSON を data に入れて返す。
   * HTTP エラーはバックエンドの {"error": {code, message, field}} を ApiResponse の error に変える。
   */
  private async post<T>(
    path: string,
    body: unknown,
    extraHeaders: Record<string, string> = {}
  ): Promise<ApiResponse<T>> {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), this.timeoutMs);
    try {
      const res = await this.fetchFn(`${this.baseUrl}${path}`, {
        method: "POST",
        headers: { "Content-Type": "application/json", ...extraHeaders },
        body: JSON.stringify(body),
        signal: controller.signal,
      });

      if (!res.ok) {
        const error: AppError = { kind: "server", status: res.status, retryable: res.status >= 500 };
        this.errorHandler.notify(error);
        return await parseError<T>(res);
      }
      return { ok: true, data: (await res.json()) as T };
    } catch (cause) {
      this.errorHandler.notify({ kind: "network", retryable: true });
      return {
        ok: false,
        error: {
          code: isAbortError(cause) ? "TIMEOUT" : "NETWORK",
          message: "通信に失敗しました。再試行してください",
        },
      };
    } finally {
      clearTimeout(timer);
    }
  }
}

async function parseError<T>(res: Response): Promise<ApiResponse<T>> {
  try {
    const json = (await res.json()) as { error?: { code?: string; message?: string; field?: string } };
    if (json?.error?.code) {
      const field = toViewField(json.error.field);
      return {
        ok: false,
        error: {
          code: json.error.code,
          message: json.error.message ?? "エラーが発生しました",
          fields: field ? [field] : undefined,
        },
      };
    }
  } catch {
    // JSON でない応答はフォールバックへ
  }
  return { ok: false, error: { code: `HTTP_${res.status}`, message: "サーバエラーが発生しました" } };
}

function isAbortError(cause: unknown): boolean {
  return (
    typeof cause === "object" &&
    cause !== null &&
    "name" in cause &&
    (cause as { name?: unknown }).name === "AbortError"
  );
}

export function createApiClient(options: ApiClientOptions): ApiClient {
  return new ApiClientImpl(options);
}
