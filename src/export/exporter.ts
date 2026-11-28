import { mkdir } from 'node:fs/promises';
import { join } from 'node:path';
import { openDeckDocument } from '../check/chromium.js';
import pptxgen from 'pptxgenjs';
import { captureSlideScreenshots, launchChromium } from '../check/index.js';
import type { Deck } from '../schema/index.js';

export interface ExportResult {
  pdfPath?: string;
  pptxPath?: string;
  screenshots: string[];
}

export async function exportPdf(htmlPath: string, pdfPath: string): Promise<string> {
  const browser = await launchChromium();
  try {
    const page = await openDeckDocument(browser, htmlPath, '?print=1&static=1');
    await page.emulateMedia({ media: 'print' });
    await page.pdf({
      path: pdfPath,
      width: '1920px',
      height: '1080px',
      printBackground: true,
      margin: { top: '0', bottom: '0', left: '0', right: '0' },
    });
    return pdfPath;
  } finally {
    await browser.close();
  }
}

export async function exportPptx(screenshots: string[], pptxPath: string, deck?: Deck): Promise<string> {
  const PptxGen = pptxgen as unknown as new () => any;
  const pptx = new PptxGen();
  pptx.defineLayout({ name: 'URUSHI_WIDE', width: 13.333, height: 7.5 });
  pptx.layout = 'URUSHI_WIDE';
  pptx.author = deck?.meta.author ?? 'Urushi';
  pptx.title = deck?.meta.title ?? 'Urushi deck';
  screenshots.forEach((screenshot, index) => {
    const slide = pptx.addSlide();
    const source = deck?.slides[index];
    const headline = source?.type === 'chart' ? source.headline.trim() : undefined;
    const description = headline || source?.title?.trim() || `スライド ${index + 1}`;
    slide.background = { color: '101319' };
    slide.addImage({ path: screenshot, altText: description, x: 0, y: 0, w: 13.333, h: 7.5 });
    if (source?.notes) slide.addNotes(source.notes);
  });
  await pptx.writeFile({ fileName: pptxPath });
  return pptxPath;
}

export async function exportDeck(
  htmlPath: string,
  outputDir: string,
  options: { pdf?: boolean; pptx?: boolean; deck?: Deck } = {},
): Promise<ExportResult> {
  await mkdir(outputDir, { recursive: true });
  const screenshotsDir = join(outputDir, 'screenshots');
  const screenshots = await captureSlideScreenshots(htmlPath, screenshotsDir);
  const result: ExportResult = { screenshots };
  if (options.pdf) result.pdfPath = await exportPdf(htmlPath, join(outputDir, 'deck.pdf'));
  if (options.pptx) result.pptxPath = await exportPptx(screenshots, join(outputDir, 'deck.pptx'), options.deck);
  return result;
}
