import { SaxesParser } from 'saxes';
import { z } from 'zod';
import { backgroundChoices, presetIds } from '../backgrounds.js';

// The renderer wraps the fragment as XHTML in a static SVG image. Validate it as XML
// so a malformed background cannot turn into a blank image in an otherwise valid deck.
const layoutProperty = /^(?:position|inset|left|right|top|bottom|width|height|display|overflow|opacity|transform(?:-origin)?|clip-path|box-shadow|border(?:-[a-z-]+)?|background(?:-[a-z-]+)?)$/;
const cssFunction = /^(?:(?:repeating-)?(?:linear|radial|conic)-gradient|rgba?|hsla?|calc|min|max|clamp|rotate|scale[xy]?|translate[xy]?|skew[xy]?|polygon|ellipse|circle|inset)$/i;

function validArt(html: string) {
  let painted = false;
  let valid = true;
  const parser = new SaxesParser({ fragment: true, xmlns: false } as const);
  const reject = () => { valid = false; };
  parser.on('opentag', ({ name, attributes }) => {
    if (!['div', 'span'].includes(name) || Object.keys(attributes).some((key) => key !== 'style')) return reject();
    for (const rule of (attributes.style ?? '').split(';')) {
      if (!rule.trim()) continue;
      const match = /^\s*([a-z-]+)\s*:\s*([\w\s.,%#()+/\-]+?)\s*$/i.exec(rule);
      if (!match || !layoutProperty.test(match[1]) || [...match[2].matchAll(/([\w-]+)\s*\(/g)].some((fn) => !cssFunction.test(fn[1]))) return reject();
      if (/^(background|border|box-shadow)/.test(match[1])) painted = true;
    }
  });
  parser.on('text', (text) => { if (text.trim()) reject(); });
  for (const event of ['cdata', 'doctype', 'processinginstruction', 'xmldecl'] as const) parser.on(event, reject);
  try { parser.write(html).close(); } catch { return false; }
  return valid && painted;
}

export const backgroundChoiceSchema = z.enum(backgroundChoices);
export const generatedBackground = z.strictObject({
  html: z.string().min(1).max(5000).refine(validArt, '背景は div/span と装飾用のインライン CSS で描いてください。文字・URL・外部素材は使用できません'),
});
export const backgroundSchema = z.union([z.strictObject({ preset: z.enum(presetIds) }), generatedBackground]);
export type DeckBackground = z.infer<typeof backgroundSchema>;

export function backgroundKey(background?: DeckBackground) {
  return background && ('preset' in background ? background.preset : background.html);
}
