import { mkdir } from 'node:fs/promises';
import { resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { chromium } from 'playwright-core';
import { mainPath, startMock } from './mock-server.mjs';

const scopeOutput = process.argv[2] === '--scopes' && process.argv[3];
const output = scopeOutput ? new URL('./', pathToFileURL(resolve(scopeOutput, '_'))) : new URL('../../.dev/shots/', import.meta.url);
await mkdir(output, { recursive: true });
const browser = await chromium.launch({ channel: 'msedge', headless: true });
try {
  for (const width of scopeOutput ? [420, 1100] : [420, 640, 1280]) {
    for (const [mode, lang] of [['light', 'en'], ['dark', 'ja']]) {
      const server = await startMock({ prefs: { lang, askMinimized: Boolean(scopeOutput) } });
      const page = await browser.newPage({ viewport: { width, height: 640 }, colorScheme: mode, reducedMotion: 'reduce' });
      const capture = name => page.screenshot({ path: fileURLToPath(new URL(`${width}-${mode}-${lang}-${name}.png`, output)) });
      try {
        await page.goto(server.url);
        await page.locator('.suggested-file').waitFor();
        await page.waitForFunction(lang => document.documentElement.lang === lang, lang);
        if (scopeOutput) {
          await page.keyboard.press('Control+b');
          await page.getByRole('button', { name: 'PR', exact: true }).click();
          const option = page.getByRole('option', { name: /Improve session navigation/ });
          await option.waitFor();
          await capture('chooser');
          await option.click();
          await page.locator('.tree-status.deleted').waitFor();
          await capture('changed-tree');
          await page.locator('.scope-control button').first().click();
          await page.locator('.tree-row[title="src/state"]').click();
          await page.locator('.tree-change-dot').waitFor();
          await capture('all-files-in-pr');
          await page.locator(`.tree-row[title="${mainPath}"]`).click();
          await page.locator('[data-line="5"][data-mark="modified"]').waitFor();
          await page.locator('.change-nav').waitFor();
          await page.mouse.move(width - 12, 48);
          await capture('marked-code');
          await page.locator('[data-gutter="5"]').click();
          await page.locator('[data-line="5"].selected').waitFor();
          await page.mouse.move(width - 12, 48);
          await capture('selected-line-on-tint');
          continue;
        }
        await capture('empty');
        await page.keyboard.press('Control+p');
        await page.locator('#file-filter').fill('session.mjs');
        await page.locator('#file-filter').press('Enter');
        await page.locator('[data-gutter="8"]').waitFor();
        await page.locator('[data-gutter="5"]').click();
        await page.locator('[data-gutter="8"]').click({ modifiers: ['Shift'] });
        await page.locator('.selection-ref').filter({ hasText: 'session.mjs:5-8' }).waitFor();
        await page.mouse.move(width - 12, 48);
        await capture('code');
        await page.keyboard.press('Control+b');
        await page.locator('[role="treeitem"][aria-selected="true"]').waitFor();
        await capture('overlay');
        await page.locator('#sidebar-pin').click();
        await page.mouse.move(width - 12, 48);
        await capture('pinned');
        await page.locator('#sidebar-pin').click();
        await page.locator('#tab-graph').click();
        await page.waitForFunction(path => document.querySelector('.graph-stage')?.dataset.path === path &&
          document.querySelector('.wire')?.hasAttribute('d'), mainPath);
        await page.mouse.move(width - 12, 48);
        await capture('graph');
      } finally {
        await page.close();
        await server.close();
      }
    }
  }
} finally {
  await browser.close();
}
