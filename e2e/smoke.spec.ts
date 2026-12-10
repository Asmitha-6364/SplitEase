import fs from 'node:fs';
import { test, expect } from '@playwright/test';

test('Smoke flow: register, create group, add expense, accept, record & confirm settlement, export PDF', async ({
  browser,
}) => {
  const aliceContext = await browser.newContext({ acceptDownloads: true });
  const bobContext = await browser.newContext();
  const alicePage = await aliceContext.newPage();
  const bobPage = await bobContext.newPage();

  // 1. Register Alice and create group
  await alicePage.goto('/');
  await alicePage.getByRole('button', { name: 'Register' }).click();
  await alicePage.getByPlaceholder('Rahul Sharma').fill('Alice Smoke');
  await alicePage.getByPlaceholder('you@example.com').fill('alice-smoke@example.com');
  await alicePage.getByPlaceholder('At least 8 characters').fill('Password1234!');
  await alicePage.getByRole('button', { name: /Create Account|Register|Sign Up|Submit/i }).last().click();
  await alicePage.waitForURL('**/groups');

  await alicePage.getByPlaceholder('e.g., Goa Trip 2026').fill('Playwright Trip');
  await alicePage.getByRole('button', { name: /Create Group/i }).click();
  await alicePage.getByRole('link', { name: /Playwright Trip/i }).click();
  await alicePage.waitForURL('**/groups/*');

  // Create group invite link
  await alicePage.getByRole('button', { name: 'Create Group Invite' }).click();
  const inviteCodeText = await alicePage.locator('code').first().innerText();
  const invitePath = new URL(inviteCodeText.trim()).pathname;

  // 2. Register Bob and accept invite
  await bobPage.goto('/');
  await bobPage.getByRole('button', { name: 'Register' }).click();
  await bobPage.getByPlaceholder('Rahul Sharma').fill('Bob Smoke');
  await bobPage.getByPlaceholder('you@example.com').fill('bob-smoke@example.com');
  await bobPage.getByPlaceholder('At least 8 characters').fill('Password1234!');
  await bobPage.getByRole('button', { name: /Create Account|Register|Sign Up|Submit/i }).last().click();
  await bobPage.waitForURL('**/groups');

  await bobPage.goto(invitePath);
  await bobPage.getByRole('button', { name: 'Accept Invitation' }).click();
  await bobPage.waitForURL('**/groups/*');

  // 3. Alice adds an expense via Manual Form (₹1,000 equal split)
  await alicePage.reload();
  await alicePage.getByRole('button', { name: 'Use Manual Form' }).click();
  const manualForm = alicePage.locator('form').filter({ hasText: 'Add Manual Expense' });
  await manualForm.getByPlaceholder('Description (e.g., Dinner)').fill('Playwright Dinner');
  await manualForm.getByPlaceholder('Amount (₹)').fill('1000');
  await manualForm.getByRole('button', { name: 'Save Expense' }).click();
  await expect(alicePage.getByText('Playwright Dinner', { exact: true })).toBeVisible();

  // 4. Bob accepts the expense and clicks "I paid ₹500.00"
  await bobPage.reload();
  await expect(bobPage.getByText('Playwright Dinner', { exact: true })).toBeVisible();
  await bobPage.getByRole('button', { name: 'Accept', exact: true }).click();
  await expect(bobPage.getByText('ACCEPTED', { exact: true }).first()).toBeVisible();

  await bobPage.getByRole('button', { name: /I paid/i }).first().click();
  await expect(bobPage.getByText('PENDING_CONFIRMATION', { exact: true })).toBeVisible();

  // 5. Alice confirms "I received" and exports PDF
  await alicePage.reload();
  await expect(alicePage.getByRole('button', { name: 'I received' })).toBeVisible();
  await alicePage.getByRole('button', { name: 'I received' }).click();
  await expect(alicePage.getByText('CONFIRMED', { exact: true })).toBeVisible();
  await expect(alicePage.getByText(/Everyone is settled up/i)).toBeVisible();

  const [download] = await Promise.all([
    alicePage.waitForEvent('download'),
    alicePage.getByRole('link', { name: 'Export PDF' }).click(),
  ]);
  expect(download.suggestedFilename()).toMatch(/^splitease-playwright-trip-.*\.pdf$/);
  const downloadedPath = await download.path();
  expect(downloadedPath).toBeTruthy();
  const rawPdf = fs.readFileSync(downloadedPath!, 'latin1');
  expect(rawPdf.startsWith('%PDF-')).toBe(true);
  const decodedPdfText = Array.from(rawPdf.matchAll(/<([0-9a-fA-F]+)>/g))
    .map((m) => Buffer.from(m[1]!, 'hex').toString('latin1'))
    .join('');
  expect(decodedPdfText).toContain('Playwright Trip');
  expect(decodedPdfText).toContain('Playwright Dinner');
  expect(decodedPdfText).toContain('does not process payments');

  await aliceContext.close();
  await bobContext.close();
});
