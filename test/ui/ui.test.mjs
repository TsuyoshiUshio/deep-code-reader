import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { chromium } from 'playwright-core';
import { formatSnippet } from '../../src/shared/snippet.mjs';
import { callerPath, hostilePath, largePath, mainPath, slowPath, startMock, unicodeLine } from './mock-server.mjs';

let browser;
before(async () => { browser = await chromium.launch({ channel: 'msedge', headless: true }); });
after(async () => { await browser?.close(); });

async function fixture(t, options = {}) {
  const server = await startMock({ focus: { path: mainPath, start: 5, end: 8 }, ...options });
  const context = await browser.newContext({ viewport: { width: 1000, height: 710 }, ...options.context });
  const page = await context.newPage();
  const errors = [];
  page.on('pageerror', error => errors.push(String(error)));
  t.after(async () => {
    await context.close();
    await server.close();
    assert.deepEqual(errors, []);
  });
  await page.goto(server.url);
  if (options.focus !== null) await page.locator('[data-line="8"]').waitFor();
  return { server, context, page };
}

const gutter = (page, n) => page.locator(`[data-gutter="${n}"]`);
const reference = page => page.locator('.selection-ref');
const textRow = (page, n) => page.locator(`[data-line="${n}"] .source-line`);
async function matching(page, selector, expected) {
  await page.waitForFunction(([sel, text]) => document.querySelector(sel)?.textContent === text, [selector, expected]);
}
async function choose(page, query) {
  await page.keyboard.press('Control+p');
  await page.locator('#file-filter').fill(query);
  await page.locator('#file-filter').press('Enter');
}
async function point(locator) {
  const box = await locator.boundingBox();
  return { x: box.x + box.width / 2, y: box.y + box.height / 2 };
}

test('gutter, native text, and smart copy preserve exact Unicode source', async t => {
  const { server, context, page } = await fixture(t);
  await context.grantPermissions(['clipboard-read', 'clipboard-write']);
  await gutter(page, 5).click();
  assert.equal(await reference(page).textContent(), 'session.mjs:5');
  await gutter(page, 8).click({ modifiers: ['Shift'] });
  assert.equal(await reference(page).textContent(), 'session.mjs:5-8');
  const first = await point(gutter(page, 6));
  const last = await point(gutter(page, 8));
  await page.mouse.move(first.x, first.y);
  await page.mouse.down();
  await page.mouse.move(last.x, last.y, { steps: 6 });
  await page.mouse.up();
  assert.equal(await reference(page).textContent(), 'session.mjs:6-8');
  const expectedLines = await page.locator('.selected .source-line').allTextContents();
  assert.equal(expectedLines.at(-1), unicodeLine);
  await page.keyboard.press('Control+c');
  await matching(page, '.action-message', 'Copied for chat');
  assert.equal((await page.evaluate(() => navigator.clipboard.readText())).replaceAll('\r\n', '\n'),
    formatSnippet({ path: mainPath, start: 6, end: 8 }, expectedLines.join('\n'), 'javascript'));

  const pointAt = (line, column) => page.evaluate(([line, column]) => {
    const node = document.querySelector(`[data-line="${line}"] .source-line`).firstChild.firstChild;
    const range = document.createRange();
    range.setStart(node, column);
    range.collapse(true);
    const rect = range.getBoundingClientRect();
    return { x: rect.x, y: rect.y + rect.height / 2 };
  }, [line, column]);
  const a = await pointAt(5, 2);
  const b = await pointAt(8, 0);
  await page.mouse.move(a.x, a.y);
  await page.mouse.down();
  await page.mouse.move(b.x, b.y, { steps: 12 });
  await page.mouse.up();
  await matching(page, '.selection-ref', 'session.mjs:5-7');
  const raw = await page.evaluate(() => String(window.getSelection()));
  await page.keyboard.press('Control+c');
  assert.equal((await page.evaluate(() => navigator.clipboard.readText())).replaceAll('\r\n', '\n'), raw.replaceAll('\r\n', '\n'));
  assert.match(raw, /^port function/);
  await page.keyboard.press('Escape');
  await page.locator('#selection-toolbar').waitFor({ state: 'hidden' });
  await page.waitForTimeout(200);
  assert.deepEqual(server.requests.selection.at(-1), { selection: null });
});

test('preset payload, IME Enter, single sending and retry', async t => {
  const { page, server } = await fixture(t, { prefs: { lang: 'ja' }, askDelay: 130, askFailures: 1 });
  await page.getByRole('button', { name: '解説して', exact: true }).click();
  assert.equal(await page.locator('[data-preset="why"]').isDisabled(), true);
  await matching(page, '.action-message', 'チャットに送信できませんでした。');
  await page.getByRole('button', { name: '再試行' }).click();
  await matching(page, '.action-message', 'チャットに送信しました');
  const preset = { selection: { path: mainPath, start: 5, end: 8 }, question: { kind: 'preset', id: 'explain' }, lang: 'ja' };
  assert.deepEqual(server.requests.ask, [preset, preset]);
  const input = page.locator('#free-question');
  await input.fill('この行の意図は？');
  await input.evaluate(node => {
    node.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', isComposing: true, bubbles: true }));
    node.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', keyCode: 229, bubbles: true }));
  });
  await page.waitForTimeout(180);
  assert.equal(server.requests.ask.length, 2);
  await input.press('Enter');
  await matching(page, '.action-message', 'チャットに送信しました');
  assert.deepEqual(server.requests.ask.at(-1), { ...preset, question: { kind: 'free', text: 'この行の意図は？' } });
});

test('graph jumps to call site and function; keyboard history restores selected line', async t => {
  const { page } = await fixture(t);
  await page.getByRole('tab', { name: 'Call graph' }).click();
  const node = page.getByRole('button', { name: 'resumeCanvas 7', exact: true });
  await node.waitFor();
  await page.waitForFunction(() => document.querySelector('.wire')?.hasAttribute('d'));
  assert.ok(await page.locator('.wire.name-match').count());
  await node.hover();
  assert.ok(await page.locator('.wire.related').count());
  await page.getByRole('button', { name: 'Go to call site in src/app/canvas.mjs, line 9' }).click();
  await matching(page, '.selection-ref', 'canvas.mjs:9');
  await page.keyboard.press('Alt+ArrowLeft');
  await matching(page, '.selection-ref', 'session.mjs:5-8');
  await page.getByRole('tab', { name: 'Call graph' }).click();
  await node.click();
  await matching(page, '.selection-ref', 'canvas.mjs:7');
  assert.equal(await gutter(page, 7).getAttribute('aria-pressed'), 'true');
});

test('sidebar pin and width persist; language switches without resetting code', async t => {
  const { page, server } = await fixture(t);
  await page.keyboard.press('Control+p');
  assert.equal(await page.locator('#file-filter').evaluate(el => document.activeElement === el), true);
  await page.locator('#sidebar-pin').click();
  await page.getByRole('separator').press('ArrowRight');
  const saved = page.waitForResponse(response => response.url().endsWith('/api/prefs') && response.request().postData()?.includes('"ja"'));
  await page.locator('#language-switch').selectOption('ja');
  await matching(page, '#tab-code', 'コード');
  assert.equal(await reference(page).textContent(), 'session.mjs:5-8');
  await saved;
  assert.deepEqual(server.requests.prefs, [{ sidebarPinned: true }, { sidebarWidth: 264 }, { lang: 'ja' }]);
  await page.reload();
  await page.waitForFunction(() => document.querySelector('.layout').dataset.sidebar === 'pinned' && document.documentElement.lang === 'ja');
  assert.equal(await page.getByRole('separator').getAttribute('aria-valuenow'), '264');
});

test('slow files cannot replace newer choices, source is inert, and SSE preserves valid selection', async t => {
  const { server, page } = await fixture(t);
  await choose(page, 'slow.mjs');
  await choose(page, 'hostile');
  await textRow(page, 3).waitFor();
  await page.waitForTimeout(500);
  assert.equal(await textRow(page, 1).textContent(), '<script>globalThis.injected = true</script>');
  assert.equal(await textRow(page, 3).textContent(), unicodeLine);
  assert.equal(await page.evaluate(() => globalThis.injected), undefined);
  assert.equal(await page.locator('.source-line :is(script, img)').count(), 0);
  assert.ok(server.requests.files.includes(slowPath));
  assert.equal(server.requests.files.at(-1), hostilePath);
  server.publish({ type: 'focus', selection: { path: mainPath, start: 31, end: 33 } });
  await matching(page, '.selection-ref', 'session.mjs:31-33');
  const scroll = page.locator('#source-code');
  const previousTop = await scroll.evaluate(el => el.scrollTop);
  const refreshed = page.waitForResponse(response => response.url().includes('api/file?'));
  server.publish({ type: 'workspace-changed' });
  await refreshed;
  await matching(page, '.selection-ref', 'session.mjs:31-33');
  assert.equal(await scroll.evaluate(el => el.scrollTop), previousTop);
  await page.locator('#workspace-button').click();
  await page.locator('#workspace-path').fill('Q:\\fixture\\empty');
  await page.locator('#workspace-path').press('Enter');
  await page.getByRole('heading', { name: 'No files in this workspace' }).waitFor();
});

test('large files retain a sticky gutter; fuzzy results are bounded', async t => {
  const { page, server } = await fixture(t, { extraFiles: 15000, context: { viewport: { width: 420, height: 720 } } });
  await page.keyboard.press('Control+p');
  await page.locator('#file-filter').fill('fixture');
  await page.getByRole('status').filter({ hasText: 'Showing the first 150 matches' }).waitFor();
  assert.ok(await page.getByRole('treeitem').count() < 100);
  await page.locator('#file-filter').fill('gnerated');
  await page.locator('#file-filter').press('ArrowDown');
  await page.locator('#file-tree').press('Enter');
  await page.locator('[data-line="12000"]').waitFor({ state: 'attached' });
  assert.equal(server.requests.files.at(-1), largePath);
  const before = (await gutter(page, 1).boundingBox()).x;
  const scroll = page.locator('#source-code');
  await scroll.evaluate(el => { el.scrollLeft = 300; });
  assert.equal((await gutter(page, 1).boundingBox()).x, before);
  await scroll.evaluate(el => { el.scrollTop = el.scrollHeight; });
  await gutter(page, 12000).click();
  assert.equal(await reference(page).textContent(), 'generated.mjs:12000');
});

test('a narrow canvas keeps the first selected line clear and offers graph lane navigation', async t => {
  const { page } = await fixture(t, { prefs: { lang: 'ja', sidebarPinned: true }, context: { viewport: { width: 380, height: 640 } } });
  await page.waitForFunction(() => document.querySelector('.layout').dataset.sidebar === 'pinned');
  const toolbar = page.locator('#selection-toolbar');
  await page.waitForFunction(() => {
    const row = document.querySelector('[data-line="5"]')?.getBoundingClientRect();
    const toolbar = document.querySelector('#selection-toolbar').getBoundingClientRect();
    return row && toolbar.height > 0 && (toolbar.top >= row.bottom || toolbar.bottom <= row.top) &&
      toolbar.right <= innerWidth;
  });
  await toolbar.getByRole('button', { name: 'チャット用にコピー' }).waitFor();
  await page.locator('#sidebar-pin').click();
  await page.getByRole('tab', { name: 'コールグラフ' }).click();
  const lane = name => page.locator('.graph-lanes').getByRole('button', { name });
  await page.waitForFunction(() => document.querySelector('.graph-lanes [aria-pressed="true"]')?.getAttribute('aria-label') === '現在のファイル');
  await lane('呼び出し元').click();
  await page.waitForFunction(() => document.querySelector('.graph-scroll').scrollLeft === 0);
  await lane('呼び出し先').click();
  await page.waitForFunction(() => {
    const el = document.querySelector('.graph-scroll');
    return el.scrollLeft + el.clientWidth === el.scrollWidth;
  });
  await page.evaluate(() => document.body.dataset.colorMode = 'dark');
  await page.waitForFunction(() => getComputedStyle(document.documentElement).colorScheme === 'dark');
  await page.evaluate(() => document.documentElement.dataset.colorMode = 'light');
  await page.waitForFunction(() => getComputedStyle(document.documentElement).colorScheme === 'light');
});
