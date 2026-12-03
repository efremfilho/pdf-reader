import { expect, test } from '@playwright/test';

test('restores the open document, position and skip settings and dismisses player popovers outside', async ({ page }) => {
  await page.route('https://huggingface.co/**', route => route.abort());
  await page.goto('/');
  const lines = Array.from({ length: 80 }, (_, i) => `Parágrafo ${i + 1} com acentuação.`);
  await page.getByTestId('file-input').setInputFiles({
    name: 'leitura.md', mimeType: 'text/markdown', buffer: Buffer.from('# Título do capítulo\n\n' + lines.join('\n\n')),
  });
  const reader = page.getByTestId('reader-view');
  await expect(reader.getByRole('heading', { name: 'Título do capítulo' })).toBeVisible();
  await page.getByTestId('player-skip-btn').click();
  for (const key of ['skipParentheses', 'skipBrackets', 'skipBraces']) {
    await expect(page.getByTestId(key)).not.toBeChecked();
    await page.getByTestId(key).check();
    await expect(page.getByTestId('skip-popover')).toBeVisible();
  }
  await page.getByTestId('player-speed-btn').click();
  await expect(page.getByTestId('skip-popover')).toHaveCount(0);
  await page.getByTestId('speed-preset-1.2').click();
  await expect(page.getByTestId('speed-popover')).toBeVisible();
  await reader.getByText(lines[15]!, { exact: true }).click();
  await expect(page.getByTestId('speed-popover')).toHaveCount(0);
  const before = await page.getByTestId('sentence-counter').innerText();
  expect(before).toMatch(/^17 /);
  const top = await page.locator('.main-scroll').evaluate(el => { el.scrollTop = 820; return el.scrollTop; });
  expect(top).toBeGreaterThan(300);
  await page.reload();
  await expect(reader).toContainText(lines[15]!);
  await expect(page.getByTestId('sentence-counter')).toHaveText(before);
  await expect(page.getByTestId('player-play-pause')).toHaveText('▶');
  await expect.poll(() => page.locator('.main-scroll').evaluate(el => el.scrollTop)).toBeCloseTo(top, -1);
  await expect(page.getByTestId('player-speed-btn')).toHaveText('1.2×');
  await page.getByTestId('player-skip-btn').click();
  for (const key of ['skipParentheses', 'skipBrackets', 'skipBraces']) await expect(page.getByTestId(key)).toBeChecked();
  await page.getByTestId('menu-toggle').click();
  await expect(page.getByTestId('skip-popover')).toHaveCount(0);
  await expect(page.getByTestId('tab-layout')).toBeDisabled();
  await page.getByTestId('close-doc').click();
  await page.reload();
  await expect(page.getByTestId('empty-screen')).toBeVisible();
  await expect(page.getByTestId('session-recovery-card')).toHaveCount(0);
});

test('opens Word in the local Office worker and recovers after an invalid file', async ({ page }) => {
  await page.goto('/');
  const picker = page.getByTestId('file-input');
  await picker.setInputFiles({ name: 'invalido.doc', mimeType: 'application/msword', buffer: Buffer.from([0, 1, 2]) });
  await expect(page.locator('.banner-error')).toBeVisible();
  await picker.setInputFiles('fixtures/synthetic/synthetic-pt.docx');
  await expect(page.getByTestId('reader-view')).toContainText('A leitura começa aqui. Última frase do capítulo.');
  await page.reload();
  await expect(page.getByTestId('reader-view')).toContainText('Última frase do capítulo.');
});
