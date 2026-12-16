/**
 * 次の一歩カードの定義 (public/next-cards.json) の読み込みと引き当て。
 *
 * カードは全 20 種類。タイプ (175件) ごとに、その中から 5 枚を決まった順で出す。
 * 元データは src/data/next_cards.csv (カード) と src/data/next_card_types.csv (タイプごとの 5 枚)。
 * CSV を直したら `npm run build:next-cards` で public/next-cards.json を作り直す
 * (API 側の入力チェック用の一覧も作り直す。scripts/build-next-cards.mjs の先頭を参照)。
 */

import { allTypeIds } from "@/engine/typeCatalog";

/** 1 枚分。 */
export interface NextCard {
  /** カードID (1〜20)。API-03 で送り、DB に残す */
  id: number;
  /** カード名 (やってみること) */
  name: string;
  /** 系統 (動かす・頼る・眺める・ゆるめる・整える・見通す) */
  family: string;
  /** 具体的な対処法 (2026-12-16 までは問いかけ)。項目名は互換のため prompt のまま */
  prompt: string;
}

/** カードの定義一式。 */
export interface NextCardCatalog {
  /** タイプに出す 5 枚 (表示順)。タイプIDが無ければ空 */
  cardsFor(typeId: string): NextCard[];
}

export const CARDS_PER_TYPE = 5;

/**
 * parseNextCards: next-cards.json の中身を検証してカタログにする。
 * 175 タイプすべてに、存在するカードが重複なく 5 枚あることを確かめる。誤りがあればまとめて例外にする。
 */
export function parseNextCards(json: unknown): NextCardCatalog {
  const obj = (json ?? {}) as { cards?: unknown; types?: unknown };
  if (!Array.isArray(obj.cards) || typeof obj.types !== "object" || obj.types === null) {
    throw new Error("next-cards.json の形が正しくありません");
  }
  const errors: string[] = [];
  const byId = new Map<number, NextCard>();
  for (const raw of obj.cards as Record<string, unknown>[]) {
    const { id, name, family, prompt } = raw ?? {};
    if (!Number.isInteger(id) || typeof name !== "string" || typeof family !== "string" || typeof prompt !== "string") {
      errors.push(`カードの形が正しくありません: ${JSON.stringify(raw)}`);
      continue;
    }
    byId.set(id as number, { id: id as number, name, family, prompt });
  }

  const types = obj.types as Record<string, unknown>;
  const byType = new Map<string, NextCard[]>();
  for (const typeId of allTypeIds()) {
    const ids = types[typeId];
    if (!Array.isArray(ids) || ids.length !== CARDS_PER_TYPE || new Set(ids).size !== CARDS_PER_TYPE) {
      errors.push(`${typeId}: カードが ${CARDS_PER_TYPE} 枚そろっていません`);
      continue;
    }
    const cards = ids.map((id) => byId.get(id as number));
    if (cards.some((c) => c === undefined)) {
      errors.push(`${typeId}: 存在しないカードIDがあります`);
      continue;
    }
    byType.set(typeId, cards as NextCard[]);
  }
  if (errors.length > 0) {
    throw new Error(`next-cards.json の定義に誤りがあります (${errors.length}件)\n  ${errors.join("\n  ")}`);
  }
  return { cardsFor: (typeId) => byType.get(typeId) ?? [] };
}

/** loadNextCards: public/next-cards.json を読み込んで検証する。 */
export async function loadNextCards(fetchFn: typeof fetch = fetch): Promise<NextCardCatalog> {
  const res = await fetchFn("/next-cards.json", { cache: "no-cache" });
  if (!res.ok) {
    throw new Error(`next-cards.json の読み込みに失敗しました (status: ${res.status})`);
  }
  return parseNextCards(await res.json());
}
