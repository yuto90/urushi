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
