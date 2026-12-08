import {test, expect, capture, accountReady, paper, researcher, lab} from './fixtures.js';

test('home and account help', async ({page, mock}, info) => {
  await page.goto('/');
  await expect(page.getByRole('navigation')).toBeVisible();
  await capture(page, info, 'home');
  // Keep before/after captures compatible with the old homepage help box.
  const oldHelp = page.getByText('Make an Account', {exact: true});
  if (await oldHelp.count()) await oldHelp.click();
  await capture(page, info, 'home-help');
  await page.goto('/account/');
  await accountReady(page);
  const help = page.locator('.sign-in-help');
  if (await help.count()) {
    await expect(help).toBeVisible();
    await expect(help).not.toHaveAttribute('open');
    await help.locator('summary').click();
    await expect(help).toContainText('Create one on Bluesky');
  } else {
    await page.getByText('Make an Account', {exact: true}).click();
  }
  await capture(page, info, 'account-sign-in-help');
  mock.signedIn = true;
  await page.reload();
  await accountReady(page);
  if (await help.count()) await expect(help).toBeHidden();
});

for (const kind of ['researchers', 'labs']) {
  for (const state of ['populated', 'empty', 'error']) {
    test(`${kind} directory ${state}`, async ({page, mock}, info) => {
      mock.empty = state === 'empty'; mock.error = state === 'error';
      await page.goto(`/${kind}/`);
      if (state === 'populated') {
        await expect(page.locator('#directory-list .directory-item')).toHaveCount(1);
        await expect(page.locator('#directory-list')).toContainText('Example University');
      }
      else await expect(page.locator('#directory-status')).toContainText(state === 'empty' ? `No ${kind}` : 'Could not refresh');
      await capture(page, info, `${kind}-${state}`);
    });
  }
}

for (const [name, url] of [['publications', '/publications/'], ['researcher', '/researchers/bryce-hackel/'], ['lab', '/labs/ucsd-arc/']]) {
  // eslint-disable-next-line no-unused-vars -- Requesting the mock fixture installs the network routes for this test.
  test(name, async ({page, mock}, info) => {
    await page.goto(url);
    await expect(page.locator('#publication-list')).toContainText(paper.title);
    await expect(page.locator('#refresh')).toBeEnabled();
    await capture(page, info, name);
    await page.getByText('Abstract', {exact: true}).click();
    await expect(page.getByText(paper.abstract, {exact: true})).toBeVisible();
    await capture(page, info, `${name}-abstract`);
  });
}

for (const state of ['empty', 'error']) {
  test(`publications ${state}`, async ({page, mock}, info) => {
    mock.empty = state === 'empty'; mock.error = state === 'error';
    await page.goto('/publications/');
    await expect(page.locator(state === 'empty' ? '#publication-list' : '#sync-status'))
      .toContainText(state === 'empty' ? 'No publications' : 'Publications unavailable');
    await capture(page, info, `publications-${state}`);
  });
}

for (const state of ['signed-out', 'new-user', 'member', 'owner', 'admin']) {
  test(`account ${state}`, async ({page, mock}, info) => {
    mock.signedIn = state !== 'signed-out';
    mock.profile = !['signed-out', 'new-user'].includes(state);
    mock.role = mock.profile ? state : null;
    await page.goto('/account/');
    await accountReady(page);
    await expect(page.locator(mock.signedIn ? '#account' : '#login')).toBeVisible();
    await capture(page, info, `account-${state}`);
    const labFormRequiresProfile = await page.locator('#lab-create-panel').count() > 0;
    if (mock.signedIn && labFormRequiresProfile && !mock.profile) {
      await expect(page.getByText('Add a lab', {exact: true})).toBeHidden();
    }
    if (mock.signedIn && (!labFormRequiresProfile || mock.profile)) {
      await page.getByText('Add a lab', {exact: true}).click();
      await expect(page.locator('#lab-name')).toBeVisible();
      await capture(page, info, `account-${state}-add-lab`);
    }
    if (['owner', 'admin'].includes(state)) {
      await page.getByRole('button', {name: 'Create invitation link'}).click();
      await expect(page.getByRole('textbox', {name: 'Lab invitation link'})).toHaveValue(/preview-token/);
      await capture(page, info, `account-${state}-invite-link`);
    }
  });
}

test('search choose author and select papers', async ({page, mock}, info) => {
  mock.signedIn = true;
  await page.goto('/account/');
  await accountReady(page);
  await page.getByLabel('Author or paper').fill('Bryce');
  await page.getByRole('button', {name: 'Find papers'}).click();
  await expect(page.locator('#author-choices')).toContainText('Choose your name');
  await capture(page, info, 'author-search');
  await page.getByRole('button', {name: 'Bryce Hackel', exact: true}).click();
  await page.locator('input[name="paper"]').check();
  await expect(page.locator('#add')).toBeEnabled();
  await capture(page, info, 'papers-selected');
});

for (const state of ['signed-out', 'choose-author', 'join', 'expired']) {
  test(`invitation ${state}`, async ({page, mock}, info) => {
    mock.signedIn = ['choose-author', 'join'].includes(state);
    mock.profile = state === 'join'; mock.invalidInvite = state === 'expired';
    await page.goto('/account/?invite=preview-token');
    await accountReady(page);
    await expect(page.locator('#lab-invitation')).toBeVisible();
    // Capture both the initial invitation state and its card after dismissing the popup.
    await capture(page, info, `invitation-${state}-initial`);
    const dialog = page.locator('#invitation-dialog[open]');
    if (await dialog.count()) {
      await dialog.getByRole('button', {name: 'Continue'}).click();
      await expect(dialog).toHaveCount(0);
    }
    const expected = {'signed-out': 'Sign in to join', 'choose-author': /choose your (author )?name/, join: 'Join lab', expired: 'Invitation not found'};
    await expect(page.locator('#lab-invitation')).toContainText(expected[state]);
    await capture(page, info, `invitation-${state}-card`);
    if (state === 'join') {
      await page.getByRole('button', {name: 'Join lab', exact: true}).click();
      await expect(page.locator('#lab-invitation')).toBeHidden();
      await expect(page.locator('#status')).toContainText('Joined');
      await capture(page, info, 'invitation-joined');
    }
  });
}


test('create a profile without publications', async ({page, mock}, info) => {
  mock.signedIn = true;
  await page.goto('/account/');
  await accountReady(page);
  test.skip(await page.locator('#profile-edit').count() === 0, 'Profile form was added in this revision.');
  await page.locator('details:has(> #profile-edit) > summary').click();
  await page.getByLabel('Your name', {exact: true}).fill('New Researcher');
  await page.getByLabel('Institution', {exact: true}).first().fill('Example University');
  await capture(page, info, 'profile-create');
  await page.getByRole('button', {name: 'Save profile', exact: true}).click();
  await expect(page.locator('#status')).toHaveText('Profile saved.');
  await expect(page.locator('#profile')).toHaveText('New Researcher');
});


for (const path of ['/publications/', `/labs/${lab.id}/`]) {
  test(`publication search and pagination: ${path}`, async ({page, mock}) => {
    test.skip(process.env.PLAYWRIGHT_PREVIEW_VERSION === 'before', 'Pagination is introduced by this PR.');
    const records = Array.from({length: 125}, (_, i) => ({
      uri: `at://${researcher.did}/io.github.12-last-but-not-least.publication/paper-${i}`,
      value: {
        ...paper,
        $type: 'io.github.12-last-but-not-least.publication',
        title: `Test paper ${i}`,
        doi: `10.1234/load-${i}`,
        url: `https://example.test/papers/${i}`,
        publishedAt: new Date(Date.UTC(2025, 0, 1 + i)).toISOString(),
      },
    }));
    await page.route(
      'https://pds.example.test/xrpc/com.atproto.repo.listRecords**',
      route => {
        const url = new URL(route.request().url());
        const offset = Number(url.searchParams.get('cursor') || 0);
        const end = Math.min(offset + 100, records.length);
        const response = {records: records.slice(offset, end)};
        if (end < records.length) response.cursor = String(end);
        return route.fulfill({json: response});
      }
    );
    await page.goto(path);
    const articles = page.locator('#publication-list article.publication');
    const count = page.locator('#publication-count');
    const previous = page.getByRole('button', {name: 'Previous', exact: true});
    const next = page.getByRole('button', {name: 'Next', exact: true});
    const query = page.getByLabel('Search publications');
    const search = page.getByRole('button', {name: 'Search', exact: true});
    const refresh = page.getByRole('button', {name: 'Refresh', exact: true});
    await expect(articles).toHaveCount(50);
    await expect(count).toContainText('Showing 1–50 of 125');
    await expect(previous).toBeDisabled();
    const firstPage = await articles.locator('h3 a').evaluateAll(
      links => links.map(link => link.href)
    );
    await next.click();
    await expect(count).toContainText('Showing 51–100 of 125');
    await expect(articles).toHaveCount(50);
    const secondPage = await articles.locator('h3 a').evaluateAll(
      links => links.map(link => link.href)
    );
    expect(new Set([...firstPage, ...secondPage]).size).toBe(100);
    await next.click();
    await expect(count).toContainText('Showing 101–125 of 125');
    await expect(articles).toHaveCount(25);
    await expect(next).toBeDisabled();
    await previous.click();
    await expect(count).toContainText('Showing 51–100 of 125');
    await expect(articles).toHaveCount(50);
    await query.fill('TEST PAPER 0');
    await search.click();
    await expect(articles).toHaveCount(1);
    await expect(articles.first()).toContainText('Test paper 0');
    await expect(count).toContainText('Page 1 of 1');
    await query.fill('does-not-exist');
    await search.click();
    await expect(articles).toHaveCount(0);
    await expect(page.locator('#publication-list'))
      .toContainText('No matching publications.');
    await query.fill('');
    await search.click();
    await expect(articles).toHaveCount(50);
    await expect(count).toContainText('Showing 1–50 of 125');
    await query.fill('Test paper');
    await search.click();
    await next.click();
    await expect(count).toContainText('Showing 51–100 of 125');
    await refresh.click();
    await expect(count).toContainText('Showing 1–50 of 125');
    await expect(query).toHaveValue('Test paper');
    mock.error = true;
    await refresh.click();
    await expect(page.locator('#sync-status'))
      .toContainText('Publications unavailable');
    await expect(page.locator('#publication-search')).toBeHidden();
    await expect(page.locator('#publication-pagination')).toBeHidden();
    await expect(articles).toHaveCount(0);
    mock.error = false;
    await refresh.click();
    await expect(page.locator('#publication-search')).toBeVisible();
    await expect(articles).toHaveCount(50);
    await expect(count).toContainText('Showing 1–50 of 125');
  });
}