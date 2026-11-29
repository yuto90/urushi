import { parse, stringify } from 'yaml';
import { z } from 'zod';
import { findSlideElement } from '../slide-elements.js';
import { backgroundInstruction, writerSchema, type BackgroundPlan } from './background.js';
import { parseDeckYaml, transitionSchema, type Deck } from '../schema/index.js';

const elementValue = z.union([z.string().min(1).max(110), z.number().min(0).max(100)]);
const elementReply = z.strictObject({ value: elementValue });

export const targetSchema = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('deck') }),
  z.strictObject({ kind: z.literal('element'), index: z.number().int().nonnegative(),
    path: z.string().min(1).max(64), value: elementValue }),
  z.object({ kind: z.literal('slide'), index: z.number().int().nonnegative() }),
  z.object({ kind: z.literal('transition'), index: z.number().int().positive() }),
]);
export type Target = z.infer<typeof targetSchema>;
export interface Revision { yaml: string; target: Target }
export interface EditRequest { base: Deck; target: Target; instruction: string }

export function canReplay(deck: Deck, index: number) {
  const end = deck.slides[index];
  const start = deck.slides[index - 1];
  return start?.type === 'chart' && end?.type === 'chart' && start.chartId === end.chartId;
}

export function prepareEdit(revision: Revision, instruction: string): EditRequest {
  const parsed = parseDeckYaml(revision.yaml);
  if (!parsed.ok) throw new Error('修正元の YAML を読み込めません');
  const { target } = revision;
  if (target.kind !== 'deck' && !parsed.deck.slides[target.index]) throw new Error('対象のスライドがありません');
  if (target.kind === 'transition' && !canReplay(parsed.deck, target.index)) throw new Error('再生できる区間を指定してください');
  if (target.kind === 'element' && !findSlideElement(parsed.deck.slides[target.index], target)) {
    throw new Error('選択した要素と修正元の版が一致しません');
  }
  return { base: parsed.deck, target, instruction };
}

export function revisionPrompt(edit: EditRequest, yaml: string, background: BackgroundPlan = { kind: 'keep' }) {
  const { base, target, instruction } = edit;
  if (target.kind === 'element') {
    return `Urushi のスライド編集。指定した要素の内容を指示に沿って修正してください。
出力は value キー1個の YAML マッピングのみ。値は元と同じ型（文字列または数値）で返してください。
参照用のスライド: ${JSON.stringify(base.slides[target.index])}
対象: ${target.path}（元の値: ${JSON.stringify(target.value)}）
修正依頼: ${instruction}`;
  }
  let scope = '資料全体を指示に沿って編集し、完全な deck.yaml を返してください。棒グラフなど同一の要素の識別子と元のデータは指示がない限り保ってください。';
  if (target.kind === 'deck' && background.kind === 'ai') scope += ' 背景だけの変更ならタイトルと本文、スライドの順序を保ってください。';
  if (target.kind === 'slide') scope = `${target.index + 1}枚目のみを編集し、1枚分の YAML マッピング（type を含む）だけを返してください。`;
  if (target.kind === 'transition') {
    const from = base.slides[target.index - 1].title;
    const to = base.slides[target.index].title;
    scope = `「${from} → ${to}」の動きだけを編集し、時間（秒）の YAML マッピングだけを返してください。形式: ${JSON.stringify(z.toJSONSchema(transitionSchema))}`;
  }
  return `Urushi のスライド編集。出力は YAML 本文のみ。\n${scope}\n${backgroundInstruction(background)}\nスキーマ: ${JSON.stringify(writerSchema(background))}\n元の版:\n${yaml}\n修正依頼:\n${instruction}`;
}

// Copy the addressed ancestors so a YAML alias in another field or slide keeps its value.
function replaceValue(node: unknown, [key, ...rest]: string[], value: string | number): unknown {
  if (key === undefined) return value;
  if (Array.isArray(node)) {
    const copy = node.slice();
    copy[Number(key)] = replaceValue(node[Number(key)], rest, value);
    return copy;
  }
  const record = node as Record<string, unknown>;
  return { ...record, [key]: replaceValue(record[key], rest, value) };
}

export function applyReply(revision: Revision, text: string) {
  const { target } = revision;
  if (target.kind === 'deck') return text;
  const base = parse(revision.yaml) as Deck;
  const reply = parse(text);
  if (target.kind === 'element') {
    const field = findSlideElement(base.slides[target.index], target);
    if (!field) throw new Error('選択した要素が見つかりません');
    const { value } = elementReply.parse(reply);
    if (typeof value !== typeof field.value || (typeof value === 'string' && !value.trim())) {
      throw new Error('元の要素と同じ型の値を指定してください');
    }
    if (value === field.value) throw new Error('元の値と同じです。指定した要素を指示に沿って変更してください');
    const keys = field.path.split(/[.[\]]+/).filter(Boolean);
    const slides = base.slides.map((slide, i) => i === target.index ? replaceValue(slide, keys, value) : slide);
    return stringify({ ...base, slides });
  }
  if (target.kind === 'slide') base.slides[target.index] = reply;
  else {
    const slide = base.slides[target.index];
    if (slide.type !== 'chart') throw new Error('区間の終了状態がありません');
    slide.transition = transitionSchema.parse(reply);
  }
  return stringify(base);
}
