import type { PresetId } from './backgrounds.js';
import type { SlideElement } from './slide-elements.js';

export interface SlideInfo { name: string; interval: boolean; elements?: SlideElement[] }
export interface Preview {
  id: string;
  snapshot?: number;
  title: string;
  slides: SlideInfo[];
}
export type JobEvent =
  | { type: 'phase'; phase: 'yaml' | 'build' | 'check' | 'fix'; iteration: number }
  | { type: 'text'; chars: number }
  | { type: 'preview'; preview: Preview; from: number; markup: string[]; background?: { preset: PresetId } | { paint: string } }
  | { type: 'done'; preview: Preview; provider: string; model: string }
  | { type: 'failed'; error: string };
