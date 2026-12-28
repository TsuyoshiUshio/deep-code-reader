import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { chromium } from 'playwright-core';
import { formatSnippet } from '../../src/shared/snippet.mjs';
import { calleePath, callerPath, hostilePath, largePath, mainPath, oldPath, slowPath, startMock, unicodeLine } from './mock-server.mjs';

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
  if (options.focus === undefined || options.focus?.start) await page.locator('[data-line="8"]').waitFor();
  return { server, context, page };
}

const gutter = (page, n) => page.locator(`[data-gutter="${n}"]`);
const row = (page, n) => page.locator(`[data-line="${n}"]`);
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

test('review markers open separately without displacing the anchor or breaking code actions', async t => {
  const { page, context, server } = await fixture(t, { review: true, revision: true,
    focus: { path: mainPath }, prefs: { askMinimized: false } });
  await context.grantPermissions(['clipboard-read', 'clipboard-write']);
  const marker = page.getByRole('button', { name: '2 threads on line 5' });
  await marker.waitFor();
  assert.equal(await page.locator('.comment-lane').count(), 0);
  const before = await row(page, 5).boundingBox();
  await marker.click();
  assert.equal(await page.locator('.comment-lane article').count(), 2);
  assert.equal((await row(page, 5).boundingBox()).y, before.y);
  await page.getByRole('button', { name: 'Collapse thread by reviewer' }).click();
  assert.equal(await page.locator('.comment-lane article').count(), 1);
  assert.equal(await page.getByText('Move the lookup after initialization.').count(), 0);
  const start = await point(gutter(page, 6));
  const end = await point(gutter(page, 9));
  await page.mouse.move(start.x, start.y);
  await page.mouse.down();
  await page.mouse.move(end.x, end.y, { steps: 4 });
  await page.mouse.up();
  await reference(page).filter({ hasText: 'session.mjs:6-9' }).waitFor();
  const toolbar = await page.locator('#selection-toolbar').boundingBox();
  const lane = await page.locator('.comment-lane').boundingBox();
  assert.ok(toolbar.y >= lane.y + lane.height || toolbar.y + toolbar.height <= lane.y);
  await page.getByRole('button', { name: 'Copy for chat' }).click();
  assert.match(await page.evaluate(() => navigator.clipboard.readText()), /session\.mjs:6-9/);
  const literal = await page.evaluate(() => {
    const text = line => document.querySelector(`[data-line="${line}"] .source-line`);
    const selection = getSelection();
    selection.setBaseAndExtent(text(4), 0, text(6), text(6).childNodes.length);
    return [4, 5, 6].map(line => text(line).textContent).join('\n');
  });
  await page.keyboard.press('Control+c');
  assert.equal(await page.evaluate(() => navigator.clipboard.readText()), literal);
  const draft = page.getByRole('textbox', { name: 'Write a reply…' });
  await draft.press('Escape');
  await reference(page).filter({ hasText: 'session.mjs:6-9' }).waitFor();
  await draft.fill('Draft stays');
  server.publish({ type: 'workspace-changed' });
  await page.waitForResponse(response => response.url().endsWith('/api/comments'));
  assert.equal(await draft.inputValue(), 'Draft stays');
  const composed = await draft.elementHandle();
  await draft.dispatchEvent('compositionstart');
  await draft.dispatchEvent('compositionend');
  assert.equal(await composed.evaluate(node => node.isConnected), true);
  await draft.dispatchEvent('compositionstart');
  server.publish({ type: 'workspace-changed' });
  await page.waitForResponse(response => response.url().endsWith('/api/comments'));
  await page.evaluate(() => new Promise(done => setTimeout(done, 50)));
  assert.equal(await composed.evaluate(node => node.isConnected), true);
  await draft.dispatchEvent('compositionend');
  assert.equal(await composed.evaluate(node => node.isConnected), false);
  await page.locator('#free-question').press('Escape');
  await page.locator('#selection-toolbar').waitFor({ state: 'hidden' });
  await page.getByRole('button', { name: 'File threads · 1 of 5 expanded' }).click();
  await page.locator('.comment-lane').waitFor({ state: 'detached' });
  await page.getByRole('button', { name: 'File threads · 0 of 5 expanded' }).click();
  assert.equal(await page.locator('.comment-lane article').count(), 5);
  assert.equal(await page.locator('.comment-body script, .comment-body [onerror]').count(), 0);
  await page.getByRole('button', { name: 'File threads · 5 of 5 expanded' }).click();
  await marker.click();
  assert.equal(await page.locator('[data-thread="open"] textarea').inputValue(), 'Draft stays');
  await page.keyboard.press('Alt+ArrowDown');
  await matching(page, '.change-nav span', '2/3');
  await page.keyboard.press('Alt+ArrowDown');
  await matching(page, '.change-nav span', '3/3');
  const target = await row(page, 38).boundingBox();
  assert.ok(target.y > 0 && target.y < 710);
});

test('review picker, reply confirmation, resolve and reload preserve drafts', async t => {
  const { page, server } = await fixture(t, { review: true, revision: true, replyFailures: 1, focus: { path: mainPath },
    prefs: { lang: 'ja' } });
  await page.getByRole('button', { name: 'レビューコメント（8 件）' }).click();
  const picker = page.locator('#comment-picker');
  await picker.getByText('全体へのコメント').waitFor();
  assert.equal(await picker.getByText(/解決済み/).count(), 0);
  await picker.getByRole('button', { name: 'すべて表示' }).click();
  await picker.getByRole('button', { name: /8 行目.*解決済み/ }).waitFor();
  await picker.getByRole('button', { name: /古い差分/ }).click();
  await picker.getByText('This was on an earlier revision.').waitFor();
  await picker.getByRole('button', { name: /^mona\s*The navigation/ }).click();
  const general = picker.locator('[data-thread="general"]');
  await general.getByRole('link', { name: 'GitHub で開く' }).waitFor();
  assert.equal(await general.getByRole('textbox').count(), 0);
  await picker.getByRole('button', { name: /octocat.*5 行目/ }).click();
  await picker.waitFor({ state: 'hidden' });
  const thread = page.locator('.comment-lane [data-thread="open"]');
  const field = thread.getByRole('textbox', { name: '返信を書く…' });
  const text = '@reader\n確認しました。';
  await field.fill(text);
  await field.dispatchEvent('keydown', { key: 'Enter', ctrlKey: true, isComposing: true });
  assert.deepEqual(server.requests.replies, []);
  await field.press('Control+Enter');
  await thread.getByRole('status').getByText(/更新を確認できません/).waitFor();
  assert.equal(await field.inputValue(), text);
  assert.deepEqual(server.requests.replies, [{ id: 'open', text }]);
  await choose(page, 'history.mjs');
  await page.locator('.breadcrumb strong').getByText('history.mjs').waitFor();
  await choose(page, 'session.mjs');
  assert.equal(await field.inputValue(), text);
  await thread.getByRole('button', { name: '返信', exact: true }).click();
  await thread.getByText('確認しました。').waitFor();
  assert.equal(await field.inputValue(), '');
  await thread.getByRole('button', { name: '解決する' }).click();
  await thread.getByRole('button', { name: '未解決に戻す' }).waitFor();
  assert.deepEqual(server.requests.resolves, [{ id: 'open', resolved: true }]);
});

test('comment load failure is recoverable and All never requests review data', async t => {
  const { page, server } = await fixture(t, { review: true, commentFailures: 1, prefs: { sidebarPinned: true } });
  assert.equal(await page.locator('#review-comments').isVisible(), false);
  assert.deepEqual(server.requests.comments, []);
  await page.keyboard.press('Control+b');
  await page.getByRole('button', { name: 'PR', exact: true }).click();
  await page.getByRole('option', { name: /Improve session navigation/ }).click();
  const toggle = page.getByRole('button', { name: 'Could not load review comments' });
  await toggle.waitFor();
  await gutter(page, 6).click();
  await reference(page).filter({ hasText: 'session.mjs:6' }).waitFor();
  await toggle.click();
  await page.locator('#comment-picker').getByRole('button', { name: 'Retry' }).click();
  await page.getByRole('button', { name: '2 threads on line 5' }).waitFor();
  assert.ok(server.requests.comments.every(kind => kind === 'pr'));
});

test('PR keeps the revision when the file listing changes and closes back to the working tree', async t => {
  const { page, server } = await fixture(t, { clearFailures: 1, prefs: { sidebarPinned: true, askMinimized: true } });
  await page.keyboard.press('Control+b');
  await page.getByRole('button', { name: 'PR', exact: true }).click();
  await page.getByRole('option', { name: /Improve session navigation/ }).waitFor();
  assert.equal(await page.locator('#file-tree').isVisible(), false);
  const filter = page.getByRole('searchbox', { name: 'Find a PR…' });
  await filter.fill('octocat');
  assert.equal(await page.getByRole('listbox').getByRole('option').count(), 1);
  await filter.press('ArrowDown');
  await page.getByRole('listbox').press('Enter');
  await page.getByRole('button', { name: /#12 Improve session navigation.*5 changed/ }).waitFor();
  assert.deepEqual(server.requests.scopes, [{ kind: 'pr', number: 12 }]);
  assert.deepEqual((await page.locator('.tree-status').allTextContents()).sort(), ['A', 'D', 'M', 'M', 'R']);
  assert.equal(await page.getByRole('treeitem', { name: 'obsolete.mjs, Deleted' }).evaluate(node =>
    getComputedStyle(node.querySelector('.tree-label')).textDecorationLine), 'line-through');
  await matching(page, '.change-nav span', '1/3');
  assert.equal(await row(page, 5).getAttribute('data-mark'), 'modified');
  assert.equal(await row(page, 7).getAttribute('data-mark'), 'added');
  assert.equal(await row(page, 20).getAttribute('data-removed'), 'after');
  assert.equal(await gutter(page, 5).getAttribute('aria-pressed'), 'false');
  await page.getByRole('button', { name: 'Next change (Alt+Down)' }).click();
  await matching(page, '.change-nav span', '2/3');
  await page.keyboard.press('Alt+ArrowDown');
  await matching(page, '.change-nav span', '3/3');
  assert.ok(await page.locator('#source-code').evaluate((node) => node.scrollTop) > 0);
  await page.getByRole('button', { name: 'Previous change (Alt+Up)' }).click();
  await matching(page, '.change-nav span', '2/3');
  await gutter(page, 5).click();
  const scroll = page.locator('#source-code');
  const top = await scroll.evaluate(node => { node.scrollTop = 150; return node.scrollTop; });
  assert.ok(top > 0);
  const all = page.getByRole('button', { name: 'Show all files in PR #12' });
  const changed = page.getByRole('button', { name: 'Show changed files in PR #12' });
  const filesRead = [...server.requests.files];
  await all.click();
  assert.deepEqual(await page.locator('[role="treeitem"][aria-expanded="true"]').evaluateAll(rows => rows.map(row => row.title)),
    ['src', 'src/reader', 'src/state']);
  await page.getByRole('treeitem', { name: 'state', exact: true }).click();
  const dot = page.getByRole('treeitem', { name: 'state, Contains changes' });
  await dot.locator('.tree-change-dot').waitFor();
  await changed.click();
  assert.equal(await page.getByRole('treeitem', { name: 'package.json', exact: true }).count(), 0);
  await changed.click();
  await page.getByRole('option', { name: /Improve session navigation/ }).waitFor();
  await page.getByRole('listbox').press('Escape');
  await all.click();
  await dot.waitFor();
  assert.deepEqual(server.requests.scopes, [{ kind: 'pr', number: 12 }]);
  assert.deepEqual(server.requests.files, filesRead);
  assert.equal(await gutter(page, 5).getAttribute('aria-pressed'), 'true');
  assert.equal(await row(page, 5).getAttribute('data-mark'), 'modified');
  assert.equal(await scroll.evaluate(node => node.scrollTop), top);
  await choose(page, 'docs/reading.md');
  await page.getByRole('tab', { name: 'Preview', selected: true }).waitFor();
  await page.getByRole('heading', { name: 'Reading at head' }).waitFor();
  assert.equal(await page.locator('[data-mark]').count(), 0);
  assert.equal(await page.locator('.change-nav').isVisible(), false);
  await page.getByRole('treeitem', { name: 'session.mjs, Modified' }).click();
  await matching(page, '.change-nav span', '1/3');
  assert.equal(await row(page, 5).getAttribute('data-mark'), 'modified');
  await changed.click();
  await page.locator(`[title="${oldPath}"]`).click();
  await page.locator('.deleted-label').filter({ hasText: 'Deleted' }).waitFor();
  await page.getByRole('button', { name: 'Show files for PR #12' }).click();
  await page.getByRole('treeitem', { name: 'README.md, Modified' }).click();
  await page.getByRole('tab', { name: 'Code', selected: true }).waitFor();
  await gutter(page, 1).waitFor();
  assert.match(await gutter(page, 1).getAttribute('aria-label'), /removed above/);
  await page.getByRole('tab', { name: 'Preview' }).click();
  await page.getByRole('heading', { name: 'Deep Code Reader' }).waitFor();
  await page.getByRole('button', { name: 'Show files for PR #12' }).click();
  await page.getByRole('button', { name: 'Close PR #12' }).click();
  await page.getByText('Revision not available', { exact: true }).waitFor();
  await page.getByRole('button', { name: 'Close PR #12' }).waitFor();
  await page.getByRole('button', { name: 'Retry', exact: true }).click();
  await page.locator('.scope-chip').waitFor({ state: 'hidden' });
  assert.equal(await page.getByRole('button', { name: 'All', exact: true }).evaluate(node => node === document.activeElement), true);
  await page.getByRole('tab', { name: 'Preview', selected: true }).waitFor();
  assert.equal(await page.locator('[data-mark]').count(), 0);
  assert.equal(await row(page, 37).evaluate(node => getComputedStyle(node).backgroundColor), 'rgba(0, 0, 0, 0)');
  assert.equal(await page.locator('.tree-status, .tree-change-dot, .scope-summary:not([hidden])').count(), 0);
  await page.getByRole('tab', { name: 'Code' }).click();
  await gutter(page, 1).click();
  await page.getByRole('button', { name: /^Reopen question popup/ }).click();
  await page.locator('#free-question').fill('What does this heading mean?');
  await Promise.all([
    page.waitForResponse(response => response.url().endsWith('/api/ask') && response.ok()),
    page.locator('#free-question').press('Enter'),
  ]);
  assert.equal(server.requests.ask.at(-1).selection.path, 'README.md');
});

test('change tint spans the gutter and yields to selection in light, dark and forced colors', async t => {
  const { page } = await fixture(t, { prefs: { sidebarPinned: true, askMinimized: true } });
  await page.getByRole('button', { name: 'PR', exact: true }).click();
  await page.getByRole('option', { name: /Improve session navigation/ }).click();
  await row(page, 5).and(page.locator('[data-mark="modified"]')).waitFor();
  await gutter(page, 6).click();
  for (const media of [{ colorScheme: 'light' }, { colorScheme: 'dark' }, { forcedColors: 'active' }]) {
    await page.emulateMedia(media);
    const fills = await page.locator('[data-line="4"], [data-line="5"], [data-line="6"], [data-line="7"]').evaluateAll(rows =>
      rows.map(node => [getComputedStyle(node).backgroundColor, getComputedStyle(node.querySelector('.gutter')).backgroundColor,
        getComputedStyle(node.querySelector('.gutter'), '::before').width, node.getBoundingClientRect().height]));
    assert.equal(new Set(fills.map(([fill]) => fill)).size, 4);
    for (const [fill, gutterFill, bar, height] of fills.slice(1)) {
      assert.equal(fill, gutterFill);
      assert.equal(bar, '3px');
      assert.equal(height, 24);
    }
    const removal = await row(page, 20).locator('.source-line').evaluate(node => getComputedStyle(node).boxShadow);
    assert.match(removal, /0px -1px 0px 0px inset/);
    assert.equal(await row(page, 19).locator('.source-line').evaluate(node => getComputedStyle(node).boxShadow), 'none');
  }
});

test('narrow commit chooser retries, opens a typed SHA, and drops a late all-view file', async t => {
  const { page, server } = await fixture(t, { focus: null, listFailures: 1, scopeFailures: 1,
    prefs: { lang: 'en', sidebarPinned: true }, context: { viewport: { width: 420, height: 640 }, reducedMotion: 'reduce' } });
  await page.getByRole('button', { name: 'PR', exact: true }).click();
  await page.getByText(/GitHub CLI could not read this/).waitFor();
  await page.getByRole('button', { name: 'Retry', exact: true }).click();
  await page.getByRole('option', { name: /Improve session navigation/ }).waitFor();
  await page.getByRole('searchbox').press('Escape');
  await page.locator('#file-tree').waitFor();
  await choose(page, slowPath);
  await page.getByRole('button', { name: 'Commit', exact: true }).click();
  await page.getByRole('option', { name: /Document shortcut keys/ }).waitFor();
  const filter = page.getByRole('searchbox', { name: 'Find a commit…' });
  await filter.fill('facefeed');
  await page.getByRole('option', { name: 'Open facefeed' }).waitFor();
  await filter.press('Enter');
  await page.getByText('Revision not available').waitFor();
  await page.getByRole('button', { name: 'Retry', exact: true }).click();
  await page.getByRole('button', { name: /facefee Direct revision.*1 changed/ }).waitFor();
  assert.deepEqual(server.requests.scopes, Array.from({ length: 2 }, () => ({ kind: 'commit', sha: 'facefeed' })));
  await page.getByRole('treeitem', { name: 'README.md, Modified' }).click();
  await matching(page, '.change-nav span', '1/3');
  const stats = await page.locator('.change-nav').boundingBox();
  assert.ok(stats.x >= 0 && stats.x + stats.width <= 420);
  assert.equal(await page.locator('.breadcrumb strong').textContent(), 'README.md');
  assert.equal(await page.locator('.history button:disabled').count(), 2);
  await page.getByRole('button', { name: 'Show all files in commit facefee' }).click();
  await page.getByRole('treeitem', { name: 'package.json', exact: true }).waitFor();
  assert.equal(await page.locator('.breadcrumb strong').textContent(), 'README.md');
  await page.getByRole('button', { name: 'Show changed files in commit facefee' }).click();
  assert.equal(await page.getByRole('treeitem', { name: 'package.json', exact: true }).count(), 0);
  assert.equal(server.requests.scopes.length, 2);
  await page.getByRole('button', { name: 'Close commit facefee' }).click();
  await page.getByRole('button', { name: 'All', exact: true }).waitFor();
  assert.deepEqual(server.requests.scopes.at(-1), { kind: 'all' });
});

test('Markdown opens in Preview, keeps source in Code, and uses only visible tabs', async t => {
  const { page, server } = await fixture(t);
  const tabs = page.getByRole('tab');
  const preview = page.locator('#panel-preview');
  const external = [];
  page.on('request', request => { if (!request.url().startsWith(server.url)) external.push(request.url()); });
  assert.deepEqual(await tabs.allTextContents(), ['Code', 'Call graph']);
  await choose(page, 'README.md');
  await preview.getByRole('heading', { name: 'Deep Code Reader' }).waitFor();
  assert.deepEqual(await tabs.allTextContents(), ['Preview', 'Code', 'Call graph']);
  assert.equal(await preview.getByRole('cell', { name: 'two' }).textContent(), 'two');
  const task = preview.getByRole('checkbox');
  assert.equal(await task.isChecked(), true);
  assert.equal(await task.isDisabled(), true);
  assert.equal(await preview.getByText('Remote badge').getAttribute('title'), 'https://example.test/badge.png');
  assert.equal(await preview.locator('img, script, iframe, style, [onerror], [style], [id="tab-code"]').count(), 0);
  assert.equal(await preview.getByText('Unsafe link').getAttribute('href'), null);
  assert.deepEqual(external, []);
  const previewTab = page.getByRole('tab', { name: 'Preview' });
  const codeTab = page.getByRole('tab', { name: 'Code' });
  await previewTab.press('ArrowRight');
  await textRow(page, 1).filter({ hasText: '# Deep Code Reader' }).waitFor();
  assert.equal(await codeTab.getAttribute('aria-selected'), 'true');
  await codeTab.press('End');
  await page.getByRole('tab', { name: 'Call graph', selected: true }).press('Home');
  await preview.waitFor();
  await choose(page, 'session.mjs');
  await page.getByRole('tab', { name: 'Code', selected: true }).waitFor();
  assert.deepEqual(await tabs.allTextContents(), ['Code', 'Call graph']);
});

test('Markdown links, refresh, and line focus stay inside the reader', async t => {
  const { page, server } = await fixture(t, { focus: { path: 'README.md' }, prefs: { lang: 'en' } });
  const preview = page.locator('#panel-preview');
  await matching(page, '.breadcrumb', 'README.md');
  assert.equal(await page.locator('.crumb-parent').count(), 0);
  await preview.getByRole('link', { name: 'Here' }).click();
  const scroll = () => preview.evaluate(panel => panel.scrollTop);
  const bottom = await scroll();
  assert.ok(bottom > 0);
  const refreshed = page.waitForResponse(response => response.url().endsWith('api/file?path=README.md'));
  server.publish({ type: 'workspace-changed' });
  await (await refreshed).finished();
  await page.evaluate(() => new Promise(requestAnimationFrame));
  assert.equal(await scroll(), bottom);

  await preview.getByRole('link', { name: 'Doc' }).click();
  await preview.getByRole('heading', { name: '日本語' }).waitFor();
  assert.ok(await scroll() > 0);
  await preview.getByRole('link', { name: 'Readme' }).click();
  await preview.getByRole('link', { name: 'Source lines' }).click();
  await matching(page, '.selection-ref', 'session.mjs:5-8');
  assert.equal(await page.getByRole('tab', { name: 'Code', selected: true }).count(), 1);
  assert.equal(await page.getByRole('tab', { name: 'Preview' }).count(), 0);
  await page.keyboard.press('Alt+ArrowLeft');
  await preview.getByRole('link', { name: 'Directory' }).click();
  await page.getByText('Could not load this view').waitFor();
  assert.equal(page.url(), server.url);

  server.publish({ type: 'focus', selection: { path: 'README.md', start: 3, end: 3 } });
  await matching(page, '.selection-ref', 'README.md:3');
  const codeTab = page.getByRole('tab', { name: 'Code', selected: true });
  await codeTab.waitFor();
  const codeRefreshed = page.waitForResponse(response => response.url().endsWith('api/file?path=README.md'));
  server.publish({ type: 'workspace-changed' });
  await (await codeRefreshed).finished();
  await codeTab.waitFor();
});

test('narrow Markdown reader fits all Japanese tabs and scrolls wide tables internally', async t => {
  const { page } = await fixture(t, {
    focus: { path: 'README.md' }, prefs: { lang: 'ja', sidebarPinned: true }, context: { viewport: { width: 480, height: 710 } },
  });
  const table = page.getByRole('table');
  await table.waitFor();
  const graph = await page.getByRole('tab', { name: 'コールグラフ' }).boundingBox();
  const reader = await page.locator('.reader').boundingBox();
  assert.ok(graph.x + graph.width <= reader.x + reader.width);
  assert.equal(await table.evaluate(node => node.scrollWidth > node.clientWidth), true);
  assert.equal(await page.locator('#panel-preview').evaluate(node => node.scrollWidth === node.clientWidth), true);
});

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

test('minimizing uncovers the code and persists until the popup is reopened', async t => {
  const { page } = await fixture(t);
  const popup = page.getByRole('region', { name: 'Actions for selected lines' });
  const minimize = page.getByRole('button', { name: 'Minimize question popup' });
  const restore = page.getByRole('button', { name: /^Reopen question popup/ });
  const draft = page.getByRole('textbox', { name: 'Ask about these lines…' });
  await draft.fill('Why this condition?');
  const bounds = await popup.boundingBox();
  await minimize.focus();
  await page.keyboard.press('Enter');
  await restore.waitFor();
  assert.equal(await popup.isVisible(), false);
  assert.equal(await restore.evaluate(node => node === document.activeElement), true);
  assert.match(await restore.innerText(), /session\.mjs:5-8/);
  assert.equal(await gutter(page, 5).getAttribute('aria-pressed'), 'true');
  assert.equal(await page.evaluate(({ x, y }) => !!document.elementFromPoint(x + 20, y + 20)?.closest('.code-row'), bounds), true);

  await gutter(page, 4).click();
  assert.equal(await popup.isVisible(), false);
  assert.match(await restore.innerText(), /session\.mjs:4/);
  await page.getByRole('tab', { name: 'Call graph' }).click();
  assert.equal(await restore.isVisible(), false);
  await page.getByRole('tab', { name: 'Code' }).click();
  await restore.focus();
  await page.keyboard.press('Space');
  await popup.waitFor();
  assert.equal(await minimize.evaluate(node => node === document.activeElement), true);
  assert.equal(await draft.inputValue(), 'Why this condition?');

  const saved = page.waitForResponse(response =>
    response.url().endsWith('/api/prefs') && response.request().postDataJSON()?.askMinimized === true);
  await minimize.click();
  assert.ok((await saved).ok());
  await page.reload();
  await restore.waitFor();
  assert.equal(await popup.isVisible(), false);

  await page.keyboard.press('Escape');
  await restore.waitFor({ state: 'hidden' });
  await gutter(page, 4).click();
  await restore.waitFor();
  await restore.click();
  const cleared = page.waitForResponse(response =>
    response.url().endsWith('/api/selection') && response.request().postDataJSON()?.selection === null);
  await popup.getByRole('button', { name: 'Close question popup' }).click();
  await popup.waitFor({ state: 'hidden' });
  assert.equal(await gutter(page, 4).getAttribute('aria-pressed'), 'false');
  assert.equal(await gutter(page, 4).evaluate(node => node === document.activeElement), true);
  assert.ok((await cleared).ok());
  await gutter(page, 4).press('Enter');
  await popup.waitFor();
});

test('the minimized button shows a send failure and reopening keeps retry available', async t => {
  const { page } = await fixture(t, { prefs: { lang: 'ja' }, askFailures: 1 });
  const { promise: pending, resolve: hold } = Promise.withResolvers();
  await page.route('**/api/ask', hold);
  await page.locator('[data-preset="explain"]').click();
  const route = await pending;
  await page.getByRole('button', { name: '質問ポップアップを最小化' }).click();
  const minimized = page.getByRole('button', { name: /^質問ポップアップを開く/ });
  await minimized.waitFor();
  assert.doesNotMatch(await minimized.innerText(), /送信失敗/);
  await route.continue();
  const restore = page.getByRole('button', { name: /質問ポップアップを開く.*送信できませんでした/ });
  await restore.waitFor();
  assert.match(await restore.innerText(), /送信失敗/);
  await restore.click();
  await page.getByRole('button', { name: '再試行' }).waitFor();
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
  assert.ok(await toolbar.evaluate(node => node.scrollWidth === node.clientWidth));
  await toolbar.getByRole('button', { name: '質問ポップアップを最小化' }).waitFor();
  await toolbar.getByRole('button', { name: '質問ポップアップを閉じる' }).waitFor();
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

test('A name goes to its definition, and Back returns to the line it was used on', async t => {
  const { page } = await fixture(t);
  const at = line => page.locator(`.landed[data-line="${line}"]`).waitFor();
  const title = path => page.waitForFunction(name => document.querySelector('.breadcrumb')?.textContent.includes(name), path.split('/').at(-1));
  const link = (line, name) => row(page, line).getByRole('link', { name });
  await link(6, 'createHistory').click();
  await title(calleePath);
  await at(3);
  assert.equal(await page.locator('#selection-toolbar').isVisible(), false);
  await link(4, 'History').click();
  await at(7);
  await page.locator('#history-back').click();
  await at(4);
  await page.keyboard.press('Alt+ArrowLeft');
  await title(mainPath);
  await at(6);
  await page.locator('#history-forward').click();
  await title(calleePath);
  await at(4);
  await page.locator('#history-back').click();
  await at(6);

  const guess = link(27, 'clearSelection');
  assert.equal(await guess.getAttribute('title'), `Go to definition in ${mainPath}, line 36 · Matched by name`);
  await gutter(page, 9).focus();
  await page.keyboard.press('ArrowRight');
  await page.keyboard.press('Enter');
  await at(19);
  assert.equal(await gutter(page, 19).evaluate(node => node === document.activeElement), true);
});

test('Dragging across a linked name selects lines instead of following it', async t => {
  const { page } = await fixture(t, { focus: { path: mainPath } });
  const link = row(page, 9).getByRole('link', { name: 'createSessionState' });
  const box = await link.boundingBox();
  await page.mouse.move(box.x + 4, box.y + box.height / 2);
  await page.mouse.down();
  await page.mouse.move(box.x + box.width - 4, box.y + box.height / 2, { steps: 4 });
  await page.mouse.up();
  await matching(page, '.selection-ref', 'session.mjs:9');
  assert.equal(await page.locator('.landed').count(), 0);
});
