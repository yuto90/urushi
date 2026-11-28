import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import JSZip from 'jszip';
import { exportPptx } from '../dist/export/index.js';

test('PowerPoint pictures describe their slide without exposing the screenshot path', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'private-project-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const image = join(dir, 'private-capture.png');
  const pixel = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+/lZkAAAAASUVORK5CYII=';
  await writeFile(image, Buffer.from(pixel, 'base64'));

  const slides = [
    { type: 'chart', chartId: 'sales', title: '月次', headline: '7月 & 8月', notes: '説明用ノート' },
    { type: 'custom', title: '受注内訳', html: '<p>法人契約</p>' },
    { type: 'custom', html: '<p>質問</p>' },
  ];
  const path = join(dir, 'review.pptx');
  const charts = [{ id: 'sales', unit: '件', bars: [{ label: '7月', value: 7 }, { label: '8月', value: 8 }] }];
  await exportPptx(slides.map(() => image), path, { meta: { title: '月報' }, charts, slides });
  const zip = await JSZip.loadAsync(await readFile(path));
  for (const [index, description] of ['7月 &amp; 8月', '受注内訳', 'スライド 3'].entries()) {
    const xml = await zip.file(`ppt/slides/slide${index + 1}.xml`).async('string');
    assert.ok(xml.includes(`descr="${description}"`), `slide ${index + 1} should have a content description`);
    assert.ok(!xml.includes('private-capture') && !xml.includes('private-project-'));
  }
  const notes = await zip.file('ppt/notesSlides/notesSlide1.xml').async('string');
  assert.match(notes, /説明用ノート/);

  await exportPptx([image], path);
  const untitled = await JSZip.loadAsync(await readFile(path));
  const xml = await untitled.file('ppt/slides/slide1.xml').async('string');
  assert.match(xml, /descr="スライド 1"/);
  assert.ok(!xml.includes('private-capture') && !xml.includes('private-project-'));
});
