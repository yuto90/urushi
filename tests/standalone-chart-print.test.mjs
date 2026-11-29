import assert from 'node:assert/strict';
import test from 'node:test';
import { readFile } from 'node:fs/promises';
import { parse } from 'yaml';
import { launchChromium } from '../dist/check/chromium.js';
import { renderDeckHtml } from '../dist/render/html.js';

test('printing the current presentation includes every chart milestone and returns to the live graph', async (t) => {
  const deck = parse(await readFile(new URL('../examples/annual-sales.yaml', import.meta.url), 'utf8'));
  const browser = await launchChromium();
  t.after(() => browser.close());
  const page = await browser.newPage();
  await page.setContent(renderDeckHtml(deck, []));
  const active = page.locator('.slide.active .shared-chart');
  const live = await active.elementHandle();
  await page.evaluate(() => {
    window.addEventListener('beforeprint', () => {
      window.printedCharts = Array.from(document.querySelectorAll('.chart-host'), (host) => ({
        headline: host.querySelector('h1')?.textContent,
        bars: host.querySelectorAll('.chart-bar').length,
        emphasized: Array.from(host.querySelectorAll('.chart-bar')).filter((bar) => getComputedStyle(bar).opacity === '1').length,
        breakdown: host.querySelector('.chart-detail') && getComputedStyle(host.querySelector('.chart-detail')).opacity,
      }));
    });
  });
  for (const position of [1, 3]) {
    if (position === 3) await page.keyboard.press('End');
    const pdf = await page.pdf({ format: 'A4', preferCSSPageSize: true });
    const sheets = [...pdf.toString('latin1').matchAll(/\/MediaBox\s*\[0 0 ([\d.]+) ([\d.]+)\]/g)];
    assert.equal(sheets.length, deck.slides.length);
    for (const [, width, height] of sheets) assert.ok(Math.abs(width / height - 16 / 9) < 0.01);
    assert.deepEqual(await page.evaluate(() => window.printedCharts), deck.slides.map((slide) => ({
      headline: slide.headline, bars: 12, emphasized: slide.highlight?.length ?? 12, breakdown: slide.showBreakdown ? '1' : '0',
    })));
    assert.equal(await active.locator('h1').textContent(), deck.slides[position - 1].headline);
    assert.equal(await live.evaluate((graph) => graph === document.querySelector('.slide.active .shared-chart')), true);
    assert.equal(await page.locator('.shared-chart').count(), 1);
  }
  await page.keyboard.press('ArrowLeft');
  assert.equal(await active.locator('h1').textContent(), deck.slides[1].headline);
});

test('printed bar values retain contrast on white paper when slide backgrounds are omitted', async (t) => {
  const deck = parse(await readFile(new URL('../examples/annual-sales.yaml', import.meta.url), 'utf8'));
  const browser = await launchChromium();
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 1920, height: 1080 } });
  await page.setContent(renderDeckHtml(deck, []));
  await page.emulateMedia({ media: 'print' });
  await page.addStyleTag({ content: '.slide {background: white !important} .slide::before {display:none}' });
  const number = page.locator('.slide').last().locator('.chart-bar[data-label="10月"] > text');
  assert.equal(await number.textContent(), '96');
  const pixels = await number.screenshot();
  const range = await page.evaluate(async (data) => {
    const image = new Image();
    image.src = data;
    await image.decode();
    const canvas = document.createElement('canvas');
    canvas.width = image.width; canvas.height = image.height;
    const context = canvas.getContext('2d');
    context.drawImage(image, 0, 0);
    const bytes = context.getImageData(0, 0, image.width, image.height).data;
    let dark = 0, light = 0;
    for (let i = 0; i < bytes.length; i += 4) {
      if (bytes[i] < 70) dark++;
      if (bytes[i] > 220) light++;
    }
    return { dark, light, total: bytes.length / 4 };
  }, 'data:image/png;base64,' + pixels.toString('base64'));
  assert.ok(range.dark > range.total * .05 && range.light > range.total * .05, JSON.stringify(range));
});
