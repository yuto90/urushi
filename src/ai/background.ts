import { isMap, parse, parseDocument, stringify } from 'yaml';
import { z } from 'zod';
import { deckJsonSchema } from '../schema/deck.js';
import type { BackgroundChoice } from '../backgrounds.js';
import { backgroundSchema, generatedBackground, type DeckBackground } from '../schema/background.js';
import type { EditRequest } from './revision.js';

export type BackgroundPlan = { kind: 'keep'; value?: DeckBackground } | { kind: 'ai' | 'auto' };

// Auto also lets the writer interpret visual wording in the content call. Recognizable
// explicit requests get a required field so a missing background enters normal validation.
export function requestsArt(instruction: string) {
  const keep = /(?:背景|地色|backdrop|background).{0,12}(?:そのまま|維持|変えず|変えない|変更せず|unchanged|as is)|(?:keep|preserve|retain) (?:the )?(?:current |existing )?(?:background|backdrop)|(?:do not|don't) change (?:the )?background/i;
  const context = /(?:創業|創立|設立|研究|開発|事業|企画|導入|社会|時代|歴史|提案|計画|プロジェクト)の?背景(?:を|について|と)|背景(?:情報|事情|知識|説明|[」』])|背景(?:の|を).{0,10}(?:説明|経緯|解説|紹介|要約|整理|節|見出し|文章)|background (?:of|on|information|context|section)/i;
  const visual = /背景(?:が(?:暗|明る|淡|濃|薄)|の(?:波|線|色|濃淡|明るさ|模様|柄|グラデーション|透明度)|色|画像|デザイン|模様|だけ|のみ|は|を|に|で|とし|[:：])|(?:の|な)背景(?:$|[\s。])|地色|壁紙|バックグラウンド|バックドロップ|\b(?:backgrounds?|backdrops?)\b/i;
  const canvas = /(?:全ページ|全スライド|スライド全体|全面).{0,32}(?:敷|あしら|散りばめ)|(?:模様|グラデーション|波紋|テクスチャ|パターン)を(?:敷|あしら)/;
  return instruction.split(/[。、，！？!?\n;]/).some((part) => (visual.test(part) || canvas.test(part)) && !keep.test(part) && !context.test(part));
}

export function planBackground(choice: BackgroundChoice = 'auto', instruction: string, edit?: EditRequest, original?: string): BackgroundPlan {
  if (edit) {
    if (edit.target.kind === 'deck' && requestsArt(instruction)) return { kind: 'ai' };
    return { kind: 'keep', value: edit.base.background };
  }
  if (original !== undefined) {
    try {
      const saved = backgroundSchema.optional().safeParse(parse(original)?.background);
      return saved.success ? { kind: 'keep', value: saved.data } : { kind: 'ai' };
    } catch { return { kind: 'keep' }; } // Existing YAML errors go through the usual repair loop.
  }
  if (choice === 'auto') return { kind: requestsArt(instruction) ? 'ai' : 'auto' };
  return choice === 'ai' ? { kind: 'ai' } : { kind: 'keep', value: { preset: choice } };
}

export function resolveBackground(plan: BackgroundPlan, reply: unknown): DeckBackground | undefined {
  if (plan.kind === 'keep') return plan.value;
  if (plan.kind === 'auto' && reply === undefined) return { preset: 'ink' };
  const result = generatedBackground.safeParse(reply);
  if (!result.success) throw new Error('background.html に全ページ共通の装飾を div/span のインライン CSS で描いてください');
  return result.data;
}

export function writerSchema(plan: BackgroundPlan) {
  const { background: field, ...content } = deckJsonSchema.properties!;
  const properties = plan.kind === 'keep' ? content : { ...content, background: z.toJSONSchema(generatedBackground) };
  const required = plan.kind === 'ai' ? [...deckJsonSchema.required!, 'background'] : deckJsonSchema.required;
  return { ...deckJsonSchema, properties, required };
}

export function backgroundInstruction(plan: BackgroundPlan): string {
  if (plan.kind === 'keep') {
    const preset = plan.value && 'preset' in plan.value ? ` (ID: ${plan.value.preset})` : '';
    return `背景${preset}はローカルで保持します。background を出力しないでください。`;
  }
  const when = plan.kind === 'ai' ? '今回は背景の生成が必須です。' : '背景の見た目や装飾が指定された場合だけ生成し、それ以外は background を省略してください。';
  return `${when} 背景を作る場合は、meta の直後にトップレベルの background と、その下に html: |- を1度だけ書き、本文と同じ応答に含めます。プリセットIDではなく、ユーザーのモチーフや配色を1920×1080に実際に描いてください。背景だけは座標・色を指定できます。使えるのは閉じた div/span と style 属性のみ。position:absolute、inset、幅・高さ、背景色、CSSグラデーション、枠線、transform、clip-pathで構成。中央は読みやすく、模様は周縁に。テキスト、URL、スクリプト、styleタグ、SVG、クラス名は禁止。5000文字以内。`;
}

// Only remove the deck field from prompts. Rendering and storage still use the full version.
export function contentYaml(yaml: string) {
  const doc = parseDocument(yaml);
  if (doc.errors.length || !isMap(doc.contents) || !doc.has('background')) return yaml;
  // Resolve YAML aliases before dropping their potential anchor in the background field.
  const { background, ...content } = doc.toJS();
  return stringify(content);
}

export function applyBackground(yaml: string, plan: BackgroundPlan): { yaml: string; plan: BackgroundPlan } {
  const doc = parseDocument(yaml);
  if (doc.errors.length || !isMap(doc.contents)) return { yaml, plan };
  if (plan.kind === 'keep' && !plan.value && !doc.has('background')) return { yaml, plan };
  const value = plan.kind === 'keep' ? plan.value : resolveBackground(plan, doc.toJS().background);
  if (value) doc.set('background', value);
  else doc.delete('background');
  // Even when slide content needs a repair, this artwork is now complete.
  return { yaml: doc.toString(), plan: { kind: 'keep', value } };
}
