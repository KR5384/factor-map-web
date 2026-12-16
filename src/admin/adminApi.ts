/**
 * 管理画面用 API (factor-map-api の GET /api/v1/admin/summary) の呼び出し。
 *
 * - 認証は合言葉 (API 側の ADMIN_TOKEN) を Authorization: Bearer で送る
 * - 合言葉はそのタブの sessionStorage にだけ置く (タブを閉じれば消える)
 */

import { API_BASE_URL } from "@/config";

export const SUMMARY_PATH = "/api/v1/admin/summary";
const TOKEN_KEY = "moyamoya.adminToken";
const TIMEOUT_MS = 10_000;

export interface Funnel {
  started: number;
  answered: number;
  completed: number;
}

export interface DailyCount extends Funnel {
  /** 日本時間の日付 (YYYY-MM-DD) */
  date: string;
}

export interface PrePost {
  group: "A" | "B";
  n: number;
  pre_explain: number | null;
  post_explain: number | null;
  pre_relation: number | null;
  post_relation: number | null;
  pre_next_step: number | null;
  post_next_step: number | null;
}

/** 1 項目分の事前・事後の比較 (事前・事後の両方に答えた同じ人どうし) */
export interface PairedItem {
  n: number;
  pre_mean: number | null;
  post_mean: number | null;
  change_mean: number | null;
  change_sd: number | null;
  /** 平均の変化の 95% 信頼区間 */
  ci_low: number | null;
  ci_high: number | null;
  /** 効果量 dz */
  effect_size: number | null;
  improved: number;
  same: number;
  worsened: number;
  /** 変化の幅 ("-4"〜"4") → 人数 */
  change_hist: Record<string, number>;
  /** matrix[事前-1][事後-1] = 人数 */
  matrix: number[][];
  pre_dist: number[];
  post_dist: number[];
}

export type PairedKey = "explain" | "relation" | "next_step";
export type PairedGroup = "all" | "A" | "B";

type PairedBrief = Pick<PairedItem, "n" | "pre_mean" | "post_mean" | "change_mean">;

export interface PairedBlock {
  n: number;
  items: Record<PairedKey, PairedItem>;
  /** age_group が null の行は、年代を選ばなかった人 */
  by_age: ({ age_group: string | null } & Record<PairedKey, PairedBrief>)[];
}

export interface AdminComment {
  post_at: string;
  group: "A" | "B";
  main_category_id: number | null;
  result_type_id: string | null;
  comment: string;
}

export interface AdminSummary {
  generated_at: string;
  include_test: boolean;
  last_activity_at: string | null;
  totals: Funnel;
  by_group: { A: Funnel; B: Funnel };
  daily: DailyCount[];
  main_categories: { category_id: number; count: number }[];
  avg_scores: { category_id: number; avg: number | null }[];
  low_moyamoya: number;
  result_types: { result_type_id: string; count: number }[];
  pre_causes: { cause_id: number; count: number }[];
  /** 項目 → (回答値 → 件数)。回答値は文字列 ("1"〜"5"、年代は "20s" など) */
  distributions: Record<string, Record<string, number>>;
  pre_post: PrePost[];
  /** API が古いと無い */
  pre_post_detail?: Record<PairedGroup, PairedBlock>;
  comments: AdminComment[];
}

export class AdminApiError extends Error {
  constructor(
    public readonly status: number,
    public readonly code: string,
    message: string,
  ) {
    super(message);
  }
}

export function summaryUrl(includeTest: boolean, base: string = API_BASE_URL): string {
  return `${base.replace(/\/$/, "")}${SUMMARY_PATH}?include_test=${includeTest}`;
}

export async function fetchSummary(
  token: string,
  includeTest: boolean,
  fetchImpl: typeof fetch = fetch,
): Promise<AdminSummary> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), TIMEOUT_MS);
  let res: Response;
  try {
    res = await fetchImpl(summaryUrl(includeTest), {
      headers: { Authorization: `Bearer ${token}` },
      signal: controller.signal,
      cache: "no-store",
    });
  } catch {
    throw new AdminApiError(0, "NETWORK_ERROR", "サーバーにつながりませんでした");
  } finally {
    clearTimeout(timer);
  }
  if (!res.ok) {
    let code = "HTTP_ERROR";
    let message = `サーバーエラー (${res.status})`;
    try {
      const body = (await res.json()) as { error?: { code?: string; message?: string } };
      code = body.error?.code ?? code;
      message = body.error?.message ?? message;
    } catch {
      // 本文が JSON でなければ既定の文言のまま
    }
    throw new AdminApiError(res.status, code, message);
  }
  return (await res.json()) as AdminSummary;
}

export function loadToken(): string | null {
  try {
    return sessionStorage.getItem(TOKEN_KEY);
  } catch {
    return null;
  }
}

export function saveToken(token: string | null): void {
  try {
    if (token) sessionStorage.setItem(TOKEN_KEY, token);
    else sessionStorage.removeItem(TOKEN_KEY);
  } catch {
    // sessionStorage が使えなければ、そのページを開いている間だけ有効
  }
}
