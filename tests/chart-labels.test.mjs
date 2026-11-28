import assert from 'node:assert/strict';
import test from 'node:test';
import { launchChromium } from '../dist/check/chromium.js';
import { renderDeckHtml } from '../dist/render/html.js';

test('each category name stays readable under its own bar at the supported chart density', async (t) => {
  const labels = [
    'アカウントの登録', 'ログイン・認証', '請求書の発行', '支払い方法の変更',
    '契約プランの変更', '利用状況の確認', '外部サービス連携', '解約・更新手続き',
    '請求先住所と請求書の宛名変更受付', 'InvoiceReference', 'API access', 'その他',
  ];
  const deck = {
    meta: { title: '問い合わせ月報' },
    charts: [{ id: 'topics', unit: '件', bars: labels.map((label, i) => ({ label, value: i + 1 })) }],
    slides: [{ type: 'chart', chartId: 'topics', title: '分類別件数', headline: '11月の問い合わせ' }],
  };
  const browser = await launchChromium();
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 1280, height: 720 } });
  await page.setContent(renderDeckHtml(deck, []));
  const layout = await page.locator('.chart-bar').evaluateAll(bars => bars.map(bar => {
    const label = bar.querySelector('.chart-label');
    const range = document.createRange();
    range.selectNodeContents(label);
    const rect = bar.querySelector('rect').getBoundingClientRect();
    return {
      label: label.textContent,
      text: range.getBoundingClientRect().toJSON(),
      center: (rect.left + rect.right) / 2,
      baseline: rect.bottom,
      chartBottom: bar.ownerSVGElement.getBoundingClientRect().bottom,
    };
  }));
  assert.deepEqual(layout.map(item => item.label), labels);
  const halfColumn = (layout[1].center - layout[0].center) / 2;
  for (const { label, text, center, baseline, chartBottom } of layout) {
    assert.ok(text.width > 0 && text.height > 0, label + ' must be visible');
    assert.ok(text.left >= center - halfColumn && text.right <= center + halfColumn,
      label + ' must fit within its bar column');
    assert.ok(text.top >= baseline && text.bottom <= chartBottom,
      label + ' must fit below the bar and above the annotation');
  }
});
