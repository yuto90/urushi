import assert from 'node:assert/strict';
import test from 'node:test';
import { launchChromium } from '../dist/check/chromium.js';
import { renderDeckHtml } from '../dist/render/html.js';

test('interactive slide content gets its native click and keyboard actions', async (t) => {
  const browser = await launchChromium();
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 1280, height: 720 } });
  const deck = { meta: { title: '定例会' }, slides: [
    { type: 'custom', title: '費用の内訳', html: `
      <details style="position:absolute;right:5%;top:40%">
        <summary><span>内訳を表示</span></summary><p>作業費 64万円</p>
      </details>
      <input aria-label="月" type="range" min="1" max="12" value="2">
    ` },
    { type: 'conclusion', title: '次の議題', conclusion: '見積もりを確認する' },
  ] };
  await page.setContent(renderDeckHtml(deck, []));
  const position = page.locator('.deck-footer');
  const detail = page.locator('details');
  const summary = page.locator('summary');
  await page.getByText('内訳を表示', { exact: true }).click();
  assert.equal(await position.textContent(), '1 / 2');
  assert.equal(await page.getByText('作業費 64万円').isVisible(), true);

  await summary.press('Space');
  assert.equal(await detail.evaluate(el => el.open), false);
  assert.equal(await position.textContent(), '1 / 2');
  const month = page.getByRole('slider', { name: '月' });
  await month.press('ArrowRight');
  assert.equal(await month.inputValue(), '3');
  assert.equal(await position.textContent(), '1 / 2');

  await page.mouse.click(1240, 120);
  assert.equal(await position.textContent(), '2 / 2');
  await page.keyboard.press('Home');
  await page.keyboard.press('Space');
  assert.equal(await position.textContent(), '2 / 2');
});
