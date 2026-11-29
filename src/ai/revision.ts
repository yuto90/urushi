import { parse, stringify } from 'yaml';
import { z } from 'zod';
import { replaceSlideGroup } from '../slide-groups.js';
import { customLayerContent, replaceCustomText } from '../custom-text-elements.js';
import { replaceChartElement } from '../chart-elements.js';
import { findSlideElement } from '../slide-elements.js';
import { backgroundInstruction, writerSchema, type BackgroundPlan } from './background.js';
import { parseDeckYaml, transitionSchema, type Deck } from '../schema/index.js';

const elementValue = z.union([z.string().min(1).max(20_000), z.number().min(0).max(1_000_000_000)]);
const elementReply = z.strictObject({ value: elementValue });

export const targetSchema = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('deck') }),
  z.strictObject({ kind: z.literal('element'), index: z.number().int().nonnegative(),
    path: z.string().min(1).max(64), value: z.union([z.string().min(1).max(200_000), z.number().min(0).max(1_000_000_000)]) }),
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
  if (target.kind === 'element' && !findSlideElement(parsed.deck.slides[target.index], target, parsed.deck.charts)) {
    throw new Error('選択した要素と修正元の版が一致しません');
  }
  return { base: parsed.deck, target, instruction };
}

export function revisionPrompt(edit: EditRequest, yaml: string, background: BackgroundPlan = { kind: 'keep' }) {
  const { base, target, instruction } = edit;
  if (target.kind === 'element') {
    const slide = base.slides[target.index];
    const field = findSlideElement(slide, target, base.charts);
    if (field?.group) {
      const content = slide.type === 'custom' && field.path.startsWith('html.layer[')
        ? JSON.stringify(customLayerContent(slide.html, target)) : field.value;
      let format = '元のキーと型を使い、選択範囲内の内容だけを編集してください。';
      if (field.path.startsWith('html.layer[')) {
        format = 'value の html に、選択した要素自身のタグを含む修正後の HTML を入れてください。外側のタグは同じ種類の要素1個に保ち、配置や装飾はその範囲のインライン CSS で指定してください。';
      } else if (field.path.startsWith('html.card[')) {
        format = 'html.text[N] は本文、count[N] は表示数値、bar[N] はバーの割合（0〜100）、emphasis はカードの強調（true/false）です。元の本文と数値のキーを保持してください。';
      } else if (field.group === 'chart') {
        format = 'presentation はこのページの見出し、注釈、強調する項目名の配列、内訳の表示状態です。データに対応する項目名を使用してください。グラフの定義は棒（bars, unit, 任意でbreakdown）または工程（kind: flow, nodes）を使えます。';
      }
      return `Urushi のスライド編集。選択された${field.label}だけを修正してください。
元の内容（JSON）: ${content}
修正依頼: ${instruction}
出力は value キー1個の YAML マッピング。value に修正後のオブジェクト全体を入れてください。指定されていない情報を保持し、資料やスライド全体は返さないでください。${format}`;
    }
    const context = slide.type === 'custom' ? { title: slide.title, label: field?.label }
      : slide.type === 'chart' && target.path.startsWith('chart.') ? { slide, chart: base.charts?.find(c => c.id === slide.chartId) } : slide;
    return `Urushi のスライド編集。指定した要素の内容を指示に沿って修正してください。
出力は value キー1個の YAML マッピングのみ。値は元と同じ型（文字列または数値）で返してください。
参照用のスライド: ${JSON.stringify(context)}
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
    const parsed = parseDeckYaml(revision.yaml);
    const field = parsed.ok && findSlideElement(parsed.deck.slides[target.index], target, parsed.deck.charts);
    if (!field) throw new Error('選択した要素が見つかりません');
    if (field.group) {
      const { value } = z.strictObject({ value: z.record(z.string(), z.unknown()) }).parse(reply);
      const current = base.slides[target.index];
      const revised = replaceSlideGroup(current, base.charts, target, value);
      if (JSON.stringify(current) === JSON.stringify(revised)) throw new Error('対象の内容が変わっていません');
      return stringify({ ...base, slides: base.slides.map((slide, i) => i === target.index ? revised : slide) });
    }
    const { value } = elementReply.parse(reply);
    if (typeof value !== typeof field.value || (typeof value === 'string' && !value.trim())) {
      throw new Error('元の要素と同じ型の値を指定してください');
    }
    if (value === field.value) throw new Error('元の値と同じです。指定した要素を指示に沿って変更してください');
    const selected = base.slides[target.index];
    if (selected.type === 'custom' && field.path.startsWith('html.text[')) {
      if (typeof value !== 'string') throw new Error('テキストを指定してください');
      const html = replaceCustomText(selected.html, target, value);
      if (html.length > 20_000) throw new Error('自由HTMLの文字数が上限を超えています');
      base.slides = base.slides.map((slide, i) => i === target.index ? { ...selected, html } : slide);
      return stringify(base);
    }
    if (selected.type === 'chart' && field.path.startsWith('chart.')) {
      const chart = base.charts!.find(c => c.id === selected.chartId)!;
      const revised = replaceChartElement(selected, chart, target, value);
      base.slides = base.slides.map((slide, i) => i === target.index ? revised : slide);
      return stringify(base);
    }
    if (typeof value === 'string' && value.length > 110) throw new Error('選択した要素の文字数が上限を超えています');
    if (typeof value === 'number' && value > 100) throw new Error('スコアは100以下にしてください');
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
