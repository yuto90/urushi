import { defaultTreeAdapter, parseFragment, serialize, type DefaultTreeAdapterTypes } from 'parse5';
import type { AnimationSpec } from '../animations/index.js';
import type { CustomSlide } from '../schema/index.js';

type NumericEffect = 'bar' | 'count' | undefined;

// Write the resting values into the markup so scriptless thumbnails and handouts
// can show the same numbers as the end of the presentation animation.
export function numericSlideHtml(slide: CustomSlide, animations: AnimationSpec[]): string {
  function effectOf(name?: string): NumericEffect {
    const effect = animations.find(animation => animation.name === name)?.effect;
    return effect === 'bar' || effect === 'count' ? effect : undefined;
  }

  const slideEffect = effectOf(slide.animation ?? 'fade-rise');
  if (!slideEffect && !/\bdata-anim\s*=/i.test(slide.html)) return slide.html;
  const fragment = parseFragment(slide.html);
  let changed = false;
  function visit(parent: DefaultTreeAdapterTypes.ParentNode, inherited: NumericEffect) {
    for (const node of parent.childNodes) {
      if (!defaultTreeAdapter.isElementNode(node)) continue;
      const attribute = (name: string) => node.attrs.find(attr => attr.name === name);
      const effect = inherited === 'bar' ? inherited : effectOf(attribute('data-anim')?.value) ?? inherited;
      const classes = attribute('class')?.value.split(/\s+/) ?? [];
      const raw = attribute('data-value')?.value.trim();
      const value = raw ? Number(raw) : undefined;
      if (effect && value !== undefined && Number.isFinite(value) && classes.includes('u-count')) {
        node.childNodes = [];
        defaultTreeAdapter.insertText(node, String(Math.round(value)));
        changed = true;
      }
      if (effect === 'bar' && classes.includes('u-bar') && (value === undefined || Number.isFinite(value))) {
        // The live player gives an authored inline --bar-value priority over data-value.
        const style = attribute('style');
        const width = `--bar-value:${value ?? 0}%;${style?.value ?? ''};width:var(--bar-value)`;
        if (style) style.value = width;
        else node.attrs.push({ name: 'style', value: width });
        changed = true;
      }
      visit(node, effect);
    }
  }
  visit(fragment, slideEffect);
  return changed ? serialize(fragment) : slide.html;
}
