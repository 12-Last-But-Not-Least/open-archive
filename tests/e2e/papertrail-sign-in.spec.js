import {test, expect} from '@playwright/test';

test('PaperTrail offers a review once per sign-in with no permanent import controls', async ({page}, info) => {
  const handle = 'papertrail-' + info.project.name + '.test';
  let reads = 0;
  let writes = 0;
  const prompts = [];
  page.on('request', request => {
    const path = new URL(request.url()).pathname;
    if (path === '/api/papers/papertrail') reads++;
    if (path === '/api/publications' && request.method() === 'POST') writes++;
  });
  page.on('dialog', async dialog => {
    prompts.push(dialog.message());
    if (prompts.length === 1) await dialog.dismiss();
    else await dialog.accept();
  });
  async function signIn() {
    await page.getByRole('button', {name: 'Sign in with Bluesky'}).click();
    await page.getByLabel('Bluesky account').selectOption(handle);
    await page.getByRole('button', {name: 'Authorize'}).click();
    await expect(page.locator('#identity')).toHaveText('@' + handle);
  }
  await page.goto('/account/');
  await expect(page.getByRole('button', {name: 'Sign in with Bluesky'})).toBeVisible();
  expect(reads).toBe(0);
  await signIn();
  await expect.poll(() => prompts.length).toBe(1);
  await expect(page.getByRole('checkbox', {name: 'PaperTrail sign-in sample'})).toHaveCount(0);
  await page.reload();
  await expect(page.locator('#find-papers')).toBeEnabled();
  expect(reads).toBe(1);
  await page.getByRole('button', {name: 'Sign out'}).click();
  await signIn();
  const sample = page.getByRole('checkbox', {name: 'PaperTrail sign-in sample'});
  await expect(sample).toBeVisible();
  await expect(sample).not.toBeChecked();
  expect(prompts).toHaveLength(2);
  await expect(page.getByRole('button', {name: /PaperTrail/i})).toHaveCount(0);
  expect(writes).toBe(0);
  await page.getByRole('link', {name: 'Set your researcher name'}).click();
  await page.getByLabel('Your name', {exact: true}).fill('PaperTrail Reader ' + info.project.name);
  await page.getByRole('button', {name: 'Save profile', exact: true}).click();
  await expect(page.locator('#status')).toHaveText('Profile saved.');
  await sample.check();
  await page.getByRole('button', {name: 'Add selected papers'}).click();
  await expect(page.locator('#own-papers')).toContainText('PaperTrail sign-in sample');
  expect(writes).toBe(1);
  await page.getByRole('button', {name: 'Sign out'}).click();
  await signIn();
  await expect.poll(() => reads).toBe(3);
  await expect(page.locator('#own-papers')).toContainText('PaperTrail sign-in sample');
  expect(prompts).toHaveLength(2);
});
