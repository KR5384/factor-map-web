/**
 * 次の一歩カードの CSV → public/next-cards.json（と API の入力チェック用の一覧）
 *
 * 元データ（行動カード-selected から取り込んだもの）:
 *   - src/data/next_cards.csv      カード 20 枚。列: ID, カード名, 系統, 対処法（案） (2026-12-16 に問いかけから具体的な対処法へ変更)
 *   - src/data/next_card_types.csv タイプごとの 5 枚。列: タイプID, カード1ID〜カード5ID（カード1名〜5名は照合にだけ使う）
 *
 * 使い方:
 *   npm run build:next-cards                 public/next-cards.json を作り直す（コミットする）
 *   npm run build:next-cards -- --check      public/next-cards.json が CSV と一致しているかだけ確かめる
 *   npm run build:next-cards -- --py ../factor-map-api/src/app/next_cards.py
 *                                            API 側の一覧（タイプID → カードID 5 枚）も一緒に作る
 *
 * 出力: { "cards": [{ id, name, family, prompt }, …20件], "types": { "01": [1, 2, 5, 9, 17], …175件 } }
 * 足りない・重複・存在しないカードID・カード名の食い違いがあれば失敗する。
 */

import { readFileSync, writeFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { allTypeIds, parseCsv } from "./build-types.mjs";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const CARDS_CSV = resolve(ROOT, "src/data/next_cards.csv");
const TYPES_CSV = resolve(ROOT, "src/data/next_card_types.csv");
const OUT = resolve(ROOT, "public/next-cards.json");
const CARD_COUNT = 20;
const CARDS_PER_TYPE = 5;

function table(text) {
  const rows = parseCsv(text.replace(/^﻿/, ""));
  const header = rows[0].map((h) => h.trim());
  const col = (...names) => {
    for (const n of names) {
      const i = header.indexOf(n);
      if (i >= 0) return i;
    }
    throw new Error(`CSV に「${names[0]}」の列がありません`);
  };
  return { rows: rows.slice(1), col };
}

/** 2 つの CSV の文字列 → { cards, types }。誤りがあればまとめて例外にする。 */
export function csvToNextCards(cardsText, typesText) {
  const errors = [];

  const c = table(cardsText);
  const [idCol, nameCol, familyCol, promptCol] = [c.col("ID"), c.col("カード名"), c.col("系統"), c.col("対処法（案）", "対処法", "問いかけ（案）", "問いかけ")];
  const cards = [];
  c.rows.forEach((r, i) => {
    const at = `next_cards.csv ${i + 2} 行目`;
    const id = Number(r[idCol]);
    const card = { id, name: (r[nameCol] ?? "").trim(), family: (r[familyCol] ?? "").trim(), prompt: (r[promptCol] ?? "").trim() };
    if (!Number.isInteger(id) || id < 1 || id > CARD_COUNT) errors.push(`${at}: ID は 1〜${CARD_COUNT}`);
    else if (cards.some((x) => x.id === id)) errors.push(`${at}: ID ${id} が重複しています`);
    else if (!card.name || !card.family || !card.prompt) errors.push(`${at}: 空の項目があります`);
    else cards.push(card);
  });
  cards.sort((a, b) => a.id - b.id);
  if (cards.length !== CARD_COUNT && errors.length === 0) errors.push(`カードが ${cards.length} 枚です（${CARD_COUNT} 枚のはず）`);
  const nameById = new Map(cards.map((x) => [x.id, x.name]));

  const t = table(typesText);
  const typeCol = t.col("タイプID");
  const idCols = Array.from({ length: CARDS_PER_TYPE }, (_, k) => t.col(`カード${k + 1}ID`));
  const nameCols = Array.from({ length: CARDS_PER_TYPE }, (_, k) => {
    try {
      return t.col(`カード${k + 1}名`);
    } catch {
      return -1;
    }
  });
  const types = {};
  t.rows.forEach((r, i) => {
    const at = `next_card_types.csv ${i + 2} 行目`;
    const typeId = (r[typeCol] ?? "").trim();
    const ids = idCols.map((k) => Number(r[k]));
    if (typeId in types) return errors.push(`${at}: タイプID ${typeId} が重複しています`);
    if (ids.some((id) => !nameById.has(id))) return errors.push(`${at}: 存在しないカードIDがあります（${ids.join(", ")}）`);
    if (new Set(ids).size !== ids.length) return errors.push(`${at}: カードが重複しています`);
    nameCols.forEach((k, n) => {
      const written = k >= 0 ? (r[k] ?? "").trim() : "";
      if (written && written !== nameById.get(ids[n])) {
        errors.push(`${at}: カード${n + 1}名「${written}」が ID ${ids[n]}（${nameById.get(ids[n])}）と合いません`);
      }
    });
    types[typeId] = ids;
  });

  const expected = allTypeIds();
  const missing = expected.filter((id) => !(id in types));
  const extra = Object.keys(types).filter((id) => !expected.includes(id));
  if (missing.length > 0) errors.push(`足りないタイプID (${missing.length}件): ${missing.join(", ")}`);
  if (extra.length > 0) errors.push(`不正なタイプID: ${extra.join(", ")}`);
  if (errors.length > 0) throw new Error(`次の一歩カードの定義に誤りがあります\n  ${errors.join("\n  ")}`);

  return { cards, types: expected.map((id) => [id, types[id]]) };
}

/** JSON 文字列（タイプは 1つ→2つ→3つ の順を保つ。"10" などが先頭に並び替わらないように手で組み立てる）。 */
export function nextCardsToJson({ cards, types }) {
  const cardLines = cards.map((x) => `    ${JSON.stringify(x)}`).join(",\n");
  const typeLines = types.map(([id, ids]) => `    ${JSON.stringify(id)}: ${JSON.stringify(ids)}`).join(",\n");
  return `{\n  "cards": [\n${cardLines}\n  ],\n  "types": {\n${typeLines}\n  }\n}\n`;
}

/** API 側の一覧（Python）。 */
export function nextCardsToPython({ types }) {
  const lines = types.map(([id, ids]) => `    "${id}": (${ids.join(", ")}),`).join("\n");
  return `"""次の一歩カード：タイプID → 出す 5 枚のカードID（表示順）。

factor-map-web の scripts/build-next-cards.mjs で作ったもの。手で直さない。
元データは factor-map-web/src/data/next_card_types.csv。作り直し方:
  (factor-map-web で) npm run build:next-cards -- --py ../factor-map-api/src/app/next_cards.py
"""

CARD_IDS = range(1, ${CARD_COUNT + 1})

TYPE_CARDS: dict[str, tuple[int, ...]] = {
${lines}
}
`;
}

function main(argv) {
  const check = argv.includes("--check");
  const pyAt = argv.indexOf("--py");
  const pyPath = pyAt >= 0 ? resolve(argv[pyAt + 1]) : undefined;

  const data = csvToNextCards(readFileSync(CARDS_CSV, "utf-8"), readFileSync(TYPES_CSV, "utf-8"));
  const json = nextCardsToJson(data);
  const outputs = [[OUT, json], ...(pyPath ? [[pyPath, nextCardsToPython(data)]] : [])];

  if (check) {
    const stale = outputs.filter(([path, text]) => {
      try {
        return readFileSync(path, "utf-8").replace(/\r\n/g, "\n") !== text;
      } catch {
        return true;
      }
    });
    if (stale.length > 0) {
      console.error(`CSV と一致しません: ${stale.map(([p]) => p).join(", ")}\nnpm run build:next-cards で作り直してください。`);
      process.exit(1);
    }
    console.log(`next-cards は CSV と一致しています (カード ${data.cards.length} 枚・タイプ ${data.types.length} 件)`);
    return;
  }
  for (const [path, text] of outputs) {
    writeFileSync(path, text, "utf-8");
    console.log(`→ ${path}`);
  }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    main(process.argv.slice(2));
  } catch (e) {
    console.error(e instanceof Error ? e.message : e);
    process.exit(1);
  }
}
