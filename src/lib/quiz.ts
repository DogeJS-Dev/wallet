/**
 * Recovery-phrase verification quiz: the user retypes a few randomly chosen words, proving they wrote
 * the phrase down in the right order before the wallet becomes usable.
 */

import { randomInt } from './bytes.js';

export const QUIZ_QUESTIONS = 4;

/** Picks `count` distinct 0-based word positions, sorted, uniformly at random. */
export function pickQuizPositions(wordCount: number, count = QUIZ_QUESTIONS, rand: (n: number) => number = randomInt): number[] {
  if (!Number.isInteger(wordCount) || wordCount < 1) throw new RangeError('wordCount must be a positive integer');
  if (!Number.isInteger(count) || count < 1 || count > wordCount) throw new RangeError('count must be between 1 and wordCount');
  const pool = Array.from({ length: wordCount }, (_, i) => i);
  // Partial Fisher-Yates.
  for (let i = 0; i < count; i++) {
    const j = i + rand(wordCount - i);
    [pool[i], pool[j]] = [pool[j]!, pool[i]!];
  }
  return pool.slice(0, count).sort((a, b) => a - b);
}

export function normalizeWord(w: string): string {
  return (w ?? '').normalize('NFKD').trim().toLowerCase();
}

export interface QuizResult {
  ok: boolean;
  /** Positions (0-based) answered wrongly or left empty. */
  wrong: number[];
}

/** Checks answers (same order as `positions`). Case and surrounding spaces are ignored. Never echoes words. */
export function checkQuiz(words: readonly string[], positions: readonly number[], answers: readonly string[]): QuizResult {
  if (positions.length === 0 || answers.length !== positions.length) return { ok: false, wrong: [...positions] };
  const wrong: number[] = [];
  positions.forEach((pos, i) => {
    const expected = words[pos];
    if (expected === undefined || normalizeWord(answers[i] ?? '') !== normalizeWord(expected)) wrong.push(pos);
  });
  return { ok: wrong.length === 0, wrong };
}

/** Splits a typed phrase into words (any whitespace, case-insensitive). */
export function splitPhrase(text: string): string[] {
  return (text ?? '').normalize('NFKD').toLowerCase().split(/\s+/).filter((w) => w.length > 0);
}
