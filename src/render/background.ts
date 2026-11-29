import { presets } from '../backgrounds.js';
import type { DeckBackground } from '../schema/background.js';

export function backgroundPaint(background: DeckBackground) {
  if ('preset' in background) return presets[background.preset].paint;
  // An SVG used as a CSS image has no browsing context or focusable descendants. Generated
  // markup cannot reach the slide DOM; the existing CSP allows only embedded images here.
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="1920" height="1080"><foreignObject width="1920" height="1080"><div xmlns="http://www.w3.org/1999/xhtml" style="position:relative;width:100%;height:100%;overflow:hidden">${background.html}</div></foreignObject></svg>`;
  // Cap bright paint against the dark theme while preserving the artwork's dark colors.
  return `linear-gradient(#434950, #434950), url(data:image/svg+xml;base64,${Buffer.from(svg).toString('base64')}) center / 100% 100% no-repeat, #111720`;
}
