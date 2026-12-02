import { expect, test } from '@playwright/test';

test('Side drawer, mobile docked PlayerBar, centered scan-to-audio loader, About page, and contextual tooltips', async ({
  browser,
}) => {
  const context = await browser.newContext({
    viewport: { width: 390, height: 844 },
    isMobile: true,
    hasTouch: true,
  });
  const page = await context.newPage();
  const consoleErrors: string[] = [];

  page.on('console', (msg) => {
    if (msg.type() === 'error') consoleErrors.push(msg.text());
  });
  page.on('pageerror', (err) => consoleErrors.push(err.message));

  await page.goto('/');

  // 1) Topbar is a compact single row with hamburger next to the title.
  const topbarBox = await page.locator('header.topbar').boundingBox();
  expect(topbarBox).toBeTruthy();
  expect(topbarBox!.height).toBeLessThanOrEqual(58);

  const menuBox = await page.getByTestId('menu-toggle').boundingBox();
  const titleBox = await page.locator('.brand-title').boundingBox();
  expect(menuBox).toBeTruthy();
  expect(titleBox).toBeTruthy();
  expect(menuBox!.x).toBeLessThan(titleBox!.x);

  // 2) Open side drawer and verify footer credit "build by /efremfilho" -> https://efrem.io/CV.
  await page.getByTestId('menu-toggle').click();
  await expect(page.getByTestId('side-drawer')).toBeVisible();
  const credit = page.getByTestId('drawer-footer-credit');
  await expect(credit).toContainText('build by /efremfilho');
  const creditLink = credit.locator('a');
  await expect(creditLink).toHaveText('efremfilho');
  await expect(creditLink).toHaveAttribute('href', 'https://efrem.io/CV');

  // 3) Close drawer and test contextual tooltip on empty screen jumping straight into About section.
  await page.keyboard.press('Escape');
  await expect(page.getByTestId('side-drawer')).toBeHidden();

  await page.getByTestId('tooltip-empty-analyzer').click();
  await expect(page.getByTestId('tooltip-popover-about-layout')).toBeVisible();
  await page.getByTestId('tooltip-link-about-layout').click();
  await expect(page.getByTestId('about-view')).toBeVisible();
  await expect(page.getByTestId('about-section-about-layout')).toHaveClass(/about-section-highlight/);

  await page.getByTestId('about-back').click();
  await expect(page.getByTestId('empty-screen')).toBeVisible();

  // 4) Slow down Heron download request slightly so we can inspect the centered scan-to-audio loader
  //    and confirm the document and buttons stay locked while unified loading runs!
  await page.route('https://huggingface.co/**', async (route) => {
    await new Promise((r) => setTimeout(r, 400));
    await route.abort();
  });

  await page.getByTestId('empty-analyzer-select').selectOption('heron');
  await page.getByTestId('sample-pt-2col').click();

  // Centered animated scan-to-audio loader appears; reader & player are NOT shown yet!
  await expect(page.getByTestId('unified-loader')).toBeVisible({ timeout: 5_000 });
  await expect(page.locator('.scan-audio-svg')).toBeVisible();
  await expect(page.getByTestId('reader-view')).toHaveCount(0);
  await expect(page.getByTestId('player-bar')).toHaveCount(0);

  // Drawer document actions are disabled while unified loading is still running.
  await page.getByTestId('menu-toggle').click();
  await expect(page.getByTestId('tab-layout')).toBeDisabled();
  await expect(page.getByTestId('copy-markdown')).toBeDisabled();
  await expect(page.getByTestId('download-audio')).toBeDisabled();
  await page.keyboard.press('Escape');

  // Once loading completes (Heron + voice gracefully fall back when HF is aborted),
  // reader view + mobile docked PlayerBar appear cleanly and buttons unlock.
  await expect(page.getByTestId('reader-view')).toBeVisible({ timeout: 25_000 });
  await expect(page.getByTestId('player-bar')).toBeVisible();
  await expect(page.getByTestId('unified-loader')).toHaveCount(0);

  // 5) Inject a super-long unbroken string inside ReaderView to prove mobile PlayerBar NEVER disappears
  //    and horizontal overflow remains 0 on 390x844 mobile!
  await page.evaluate(() => {
    const p = document.createElement('p');
    p.className = 'reader-p';
    p.textContent = 'https://example.com/' + 'verylongunbrokensegment'.repeat(12);
    document.querySelector('[data-testid="reader-view"]')?.prepend(p);
  });

  const mobileLayout = await page.evaluate(() => {
    const dock = document.querySelector('[data-testid="player-bar"]')?.getBoundingClientRect();
    const play = document.querySelector('[data-testid="player-play-pause"]')?.getBoundingClientRect();
    return {
      overflowX: document.documentElement.scrollWidth - window.innerWidth,
      innerH: window.innerHeight,
      dockTop: dock?.top ?? -1,
      dockBottom: dock?.bottom ?? -1,
      playVisible: Boolean(play && play.bottom <= window.innerHeight && play.top >= 0),
    };
  });

  expect(mobileLayout.overflowX).toBeLessThanOrEqual(0);
  expect(mobileLayout.dockBottom).toBeLessThanOrEqual(mobileLayout.innerH + 1);
  expect(mobileLayout.dockTop).toBeGreaterThan(mobileLayout.innerH - 220);
  expect(mobileLayout.playVisible).toBe(true);

  // 6) PlayerBar stays minimal (only Speed + Settings; voice/language live in the Side Drawer,
  //    and Focus Mode is completely removed).
  const playerBar = page.getByTestId('player-bar');
  await expect(playerBar.getByTestId('player-speed-btn')).toBeVisible();
  await expect(playerBar.getByTestId('player-skip-btn')).toBeVisible();
  await expect(playerBar.getByTestId('voice-select')).toHaveCount(0);
  await expect(playerBar.getByTestId('speech-lang-select')).toHaveCount(0);
  await expect(page.getByTestId('topbar-focus-toggle')).toHaveCount(0);

  // Voice & auto-detected language live in the Side Drawer; its tooltip jumps to #about-voices!
  await page.getByTestId('menu-toggle').click();
  await expect(page.getByTestId('focus-mode-toggle')).toHaveCount(0);
  await expect(page.getByTestId('speech-lang-select')).toHaveValue('auto');
  await expect(page.getByTestId('speech-lang-select').locator('option[value="auto"]')).toContainText('Auto (PT)');
  await expect(page.getByTestId('tab-layout')).toBeEnabled();
  await expect(page.getByTestId('copy-markdown')).toBeEnabled();
  await expect(page.getByTestId('download-md')).toBeEnabled();
  await expect(page.getByTestId('export-scope-select')).toBeEnabled();
  await expect(page.getByTestId('export-scope-select')).toHaveValue('all');
  await page.getByTestId('export-scope-select').selectOption('page');
  await expect(page.getByTestId('download-audio')).toBeEnabled();

  await page.getByTestId('tooltip-player-voice').click();
  await expect(page.getByTestId('tooltip-popover-about-voices')).toBeVisible();
  await page.getByTestId('tooltip-link-about-voices').click();
  await expect(page.getByTestId('about-view')).toBeVisible();
  await expect(page.getByTestId('about-section-about-voices')).toHaveClass(/about-section-highlight/);

  await page.getByTestId('about-back').click();
  await expect(page.getByTestId('reader-view')).toBeVisible();
  await expect(page.getByTestId('player-bar')).toBeVisible();

  // 7) Topbar Reset button replaces Focus Mode without overflowing 390px mobile viewport,
  //    asks for confirmation, and preserves a local IndexedDB recovery snapshot across reload!
  await expect(page.getByTestId('topbar-reset-btn')).toBeVisible();
  const overflowWithReset = await page.evaluate(
    () => document.documentElement.scrollWidth - window.innerWidth,
  );
  expect(overflowWithReset).toBeLessThanOrEqual(0);

  // Cancel keeps the open PDF untouched.
  await page.getByTestId('topbar-reset-btn').click();
  await expect(page.getByTestId('reset-confirm-dialog')).toBeVisible();
  await page.getByTestId('reset-confirm-cancel').click();
  await expect(page.getByTestId('reset-confirm-dialog')).toHaveCount(0);
  await expect(page.getByTestId('reader-view')).toBeVisible();

  // Confirm Reset returns to home screen with a 1-click local recovery card that survives reload.
  await page.getByTestId('topbar-reset-btn').click();
  await page.getByTestId('reset-confirm-ok').click();
  await expect(page.getByTestId('empty-screen')).toBeVisible();
  await expect(page.getByTestId('session-recovery-card')).toBeVisible();

  await page.reload();
  await expect(page.getByTestId('session-recovery-card')).toBeVisible({ timeout: 15_000 });
  await page.getByTestId('session-restore-btn').click();
  await expect(page.getByTestId('reader-view')).toBeVisible({ timeout: 25_000 });

  // Reset again and Discard permanently wipes the recovery card.
  await page.getByTestId('topbar-reset-btn').click();
  await page.getByTestId('reset-confirm-ok').click();
  await expect(page.getByTestId('session-recovery-card')).toBeVisible();
  await page.getByTestId('session-discard-btn').click();
  await expect(page.getByTestId('session-recovery-card')).toHaveCount(0);

  await context.close();
  expect(consoleErrors).toEqual([]);
});
