import {test, expect} from '@playwright/test';

test('two researchers create a lab, join, publish and update its public page', async ({browser}, info) => {
  const origin = 'http://127.0.0.1:8001';
  const contexts = [];
  const errors = [];
  const unexpected = [];
  let unavailableRepo = null;
  async function newUser() {
    const context = await browser.newContext({...info.project.use, baseURL: origin});
    contexts.push(context);
    context.on('page', page => page.on('pageerror', error => errors.push(error.message)));
    // The app's API and HTML are never mocked. Only public upstream PDS reads
    // cross this boundary; they reflect the records written through the real API.
    await context.route('**/*', async route => {
      const url = new URL(route.request().url());
      if (url.origin === origin) return route.continue();
      if (url.origin === 'https://plc.directory') {
        return route.fulfill({json: {id: url.pathname.slice(1), service: [{
          type: 'AtprotoPersonalDataServer', serviceEndpoint: 'https://pds.example.test',
        }]}});
      }
      if (url.origin === 'https://pds.example.test' && url.pathname === '/xrpc/com.atproto.repo.listRecords') {
        const repo = url.searchParams.get('repo');
        if (repo === unavailableRepo) return route.fulfill({status: 503, json: {error: 'Unavailable'}});
        const response = await context.request.get('/__test__/records', {params: {repo}});
        return route.fulfill({json: await response.json()});
      }
      unexpected.push(url.origin + url.pathname);
      return route.abort();
    });
    return context.newPage();
  }
  async function signIn(page, handle) {
    await page.getByRole('button', {name: 'Sign in with Bluesky'}).click();
    await page.getByLabel('Bluesky account').selectOption(handle);
    await page.getByRole('button', {name: 'Authorize'}).click();
    await expect(page.locator('#identity')).toHaveText('@' + handle);
  }
  async function profile(page, name) {
    await page.locator('details:has(> #profile-edit) > summary').click();
    await page.getByLabel('Your name', {exact: true}).fill(name);
    const institution = page.locator('#profile-institution');
    if (name === 'Lab Owner') {
      await institution.fill('UC San D');
      await expect(page.getByRole('option', {name: 'University of California San Diego'})).toBeVisible();
      const profileSaves = [];
      const observeSave = request => {
        if (request.method() === 'PUT' && new URL(request.url()).pathname === '/api/profile') profileSaves.push(request);
      };
      page.on('request', observeSave);
      await institution.press('Enter');
      await institution.press('ArrowDown');
      await expect(institution).toHaveAttribute('aria-activedescendant', 'profile-institution-option-0');
      await institution.press('Enter');
      await expect(institution).toHaveValue('University of California San Diego');
      await expect(institution).toHaveAttribute('aria-expanded', 'false');
      page.off('request', observeSave);
      expect(profileSaves).toHaveLength(0);
    } else {
      await institution.fill('Example University');
      await expect(page.getByRole('status').filter({hasText: 'No matches.'})).toBeVisible();
    }
    await page.getByRole('button', {name: 'Save profile', exact: true}).click();
    await expect(page.locator('#status')).toHaveText('Profile saved.');
  }
  try {
    const owner = await newUser();
    await owner.goto('/');
    await owner.getByRole('link', {name: 'Set up your profile and lab'}).click();
    await signIn(owner, 'bhackel.bsky.social');
    await profile(owner, 'Lab Owner');
    await owner.getByText('Add a lab', {exact: true}).click();
    // Valid single-word names must wrap in account, invitation, and public views.
    const labName = 'Bioinformatics'.repeat(10) + ' ' + info.project.name;
    await owner.getByLabel('Lab name', {exact: true}).fill(labName);
    await owner.locator('#lab-institution').fill('Example Univ');
    const labSuggestion = owner.getByRole('option', {name: 'Example University'});
    await expect(labSuggestion).toBeVisible();
    if (info.project.use.hasTouch) await labSuggestion.tap();
    else await labSuggestion.click();
    await expect(owner.locator('#lab-institution')).toHaveValue('Example University');
    await owner.getByLabel('Description', {exact: true}).fill('Research shared by our members.');
    await owner.getByRole('button', {name: 'Add lab', exact: true}).click();
    const labLink = owner.locator('#my-labs').getByRole('link', {name: labName});
    await expect(labLink).toBeVisible();
    await expect(owner.locator('html')).toHaveJSProperty('scrollWidth', owner.viewportSize().width);
    const labURL = await labLink.getAttribute('href');
    const labSection = owner.locator('#my-labs section').filter({has: owner.getByRole('link', {name: labName, exact: true})});
    await labSection.getByRole('button', {name: 'Create invitation link', exact: true}).click();
    const invitation = await labSection.getByLabel('Lab invitation link').inputValue();

    const member = await newUser();
    await member.goto(invitation);
    const dialog = member.getByRole('dialog');
    await expect(dialog).toContainText(labName);
    expect(await dialog.evaluate(el => el.scrollWidth <= el.clientWidth)).toBe(true);
    await member.getByRole('button', {name: 'Continue', exact: true}).click();
    await expect(member.getByRole('button', {name: 'Sign in with Bluesky'})).toBeFocused();
    await signIn(member, 'member.bsky.social');
    const addPapers = member.getByRole('button', {name: 'Add selected papers', exact: true});
    const nameGuidance = member.locator('#paper-profile-guidance');
    await expect(nameGuidance).toContainText('Save a researcher name before adding papers.');
    await member.getByLabel('Author or paper').fill('Lab Member');
    await member.getByRole('button', {name: 'Find papers', exact: true}).click();
    await member.getByRole('checkbox', {name: 'Shared lab research'}).check();
    await expect(addPapers).toBeDisabled();
    await nameGuidance.getByRole('link', {name: 'Set your researcher name'}).click();
    await expect(member.getByLabel('Your name', {exact: true})).toBeFocused();
    await member.getByLabel('Your name', {exact: true}).fill('Lab Member');
    await member.locator('#profile-institution').fill('Example University');
    await member.getByRole('button', {name: 'Save profile', exact: true}).click();
    await expect(member.locator('#status')).toHaveText('Profile saved.');
    await expect(nameGuidance).toBeHidden();
    await member.getByLabel('Join month', {exact: true}).selectOption('05');
    await member.getByLabel('Join year', {exact: true}).fill('2026');
    await member.getByRole('button', {name: 'Join lab', exact: true}).click();
    await expect(member.locator('#status')).toHaveText('Joined ' + labName + '.');
    await expect(member.locator('#lab-invitation')).toBeHidden();
    await member.getByRole('button', {name: 'Find papers', exact: true}).click();
    await expect(member.locator('#suggestions')).toContainText('Shared lab research');
    // A matching name alone never selects a paper, the member must select it
    await expect(member.locator('input[name="paper"]')).not.toBeChecked();
    await expect(member.getByRole('button', {name: 'Add selected papers', exact: true})).toBeDisabled();
    await member.locator('input[name="paper"]').check();
    await member.getByRole('button', {name: 'Add selected papers', exact: true}).click();
    await expect(member.locator('#own-papers')).toContainText('Shared lab research');
    const profileURL = await member.locator('#profile a').getAttribute('href');

    const visitor = await newUser();
    await visitor.goto('/labs/');
    const listedLab = visitor.getByRole('link', {name: labName, exact: true});
    await expect(listedLab).toBeVisible();
    await expect(visitor.locator('html')).toHaveJSProperty('scrollWidth', visitor.viewportSize().width);
    await listedLab.click();
    await expect(visitor.locator('#lab-members')).toContainText('Lab Member');
    await expect(visitor.locator('#lab-members')).toContainText('Joined May 2026');
    await expect(visitor.locator('#lab-members')).toContainText('Lab Owner');
    await expect(visitor.locator('#publication-list')).toContainText('Shared lab research');
    await expect(visitor.locator('#lab-about')).toHaveText('Research shared by our members.');
    await expect(visitor.locator('html')).toHaveJSProperty('scrollWidth', visitor.viewportSize().width);

    // Owners can edit existing labs; ordinary members cannot.
    await expect(member.getByText('Edit lab details', {exact: true})).toHaveCount(0);
    await labSection.getByText('Edit lab details', {exact: true}).click();
    await expect(labSection.getByLabel('Edit lab name')).toHaveValue(labName);
    const editedName = labName + ' Updated';
    await labSection.getByLabel('Edit lab name').fill(editedName);
    const editInstitution = labSection.getByLabel('Edit institution');
    await expect(editInstitution).toHaveValue('Example University');
    await editInstitution.fill('UC San D');
    await expect(labSection.getByRole('option', {name: 'University of California San Diego'})).toBeVisible();
    await editInstitution.press('Escape');
    await expect(editInstitution).toHaveValue('UC San D');
    await expect(editInstitution).toHaveAttribute('aria-expanded', 'false');
    await editInstitution.fill('Updated University');
    await expect(labSection.getByRole('status')).toContainText('Suggestions unavailable.');
    await expect(editInstitution).toHaveValue('Updated University');
    await labSection.getByLabel('Edit description').fill('Updated lab research.');
    await labSection.getByLabel('Edit contact email').fill('lab@example.org');
    await labSection.getByRole('button', {name: 'Save lab details'}).click();
    await expect(owner.locator('#status')).toHaveText('Lab details saved.');
    await owner.reload();
    await expect(owner.locator('#my-labs').getByRole('link', {name: editedName})).toHaveAttribute('href', labURL);

    await visitor.reload();
    await expect(visitor.getByRole('heading', {level: 1})).toHaveText(editedName);
    await expect(visitor.locator('.profile .institution')).toHaveText('Updated University');
    await expect(visitor.locator('#lab-about')).toHaveText('Updated lab research.');
    await expect(visitor.locator('#lab-contact')).toContainText('lab@example.org');
    await expect(visitor.locator('#lab-members')).toContainText('Lab Member');
    await expect(visitor.locator('#publication-list')).toContainText('Shared lab research');
    await visitor.goto(profileURL);
    await expect(visitor.locator('#publication-list')).toContainText('Shared lab research');
    await expect(visitor.locator('#affiliations')).toContainText(editedName);
    const accountURL = await visitor.locator('#researcher-account a').getAttribute('href');
    const memberRepo = decodeURIComponent(new URL(accountURL).pathname.split('/').pop());
    const publications = visitor.locator('#publication-list');
    const status = visitor.locator('#sync-status');
    const refresh = visitor.getByRole('button', {name: 'Refresh', exact: true});

    unavailableRepo = memberRepo;
    await visitor.goto(labURL);
    await expect(status).toContainText('Some accounts unavailable');
    await expect(publications).toContainText('Shared lab research');
    await expect(publications).toContainText('Stale (server unavailable)');
    unavailableRepo = null;
    await refresh.click();
    await expect(status).toBeEmpty();
    await expect(publications).toContainText('Shared lab research');
    await expect(publications).not.toContainText('Stale');

    unavailableRepo = memberRepo;
    await member.reload();
    await expect(member.locator('#my-labs')).toContainText(editedName);
    member.once('dialog', dialog => dialog.accept());
    await member.getByRole('button', {name: 'Leave lab', exact: true}).last().click();
    await expect(member.locator('#my-labs')).not.toContainText(editedName);
    await refresh.click();
    await expect(visitor.locator('#lab-members')).not.toContainText('Lab Member');
    await expect(visitor.locator('#publication-list')).toContainText('No publications added yet.');
    await visitor.goto(profileURL);
    await expect(visitor.locator('#publication-list')).toContainText('Shared lab research');
    await expect(publications).toContainText('Stale (server unavailable)');
    // Clean up the simulated PDS for the next viewport's independent run.
    member.once('dialog', dialog => dialog.accept());
    await member.locator('#own-papers').getByRole('button', {name: 'Remove', exact: true}).click();
    await expect(member.locator('#own-papers')).not.toContainText('Shared lab research');
    unavailableRepo = null;
    await refresh.click();
    await expect(status).toHaveText('No ATProto publications added yet.');
    await expect(publications).not.toContainText('Shared lab research');
    unavailableRepo = memberRepo;
    await refresh.click();
    await expect(status).toContainText('Publication servers unavailable');
    await expect(publications).not.toContainText('Shared lab research');
    unavailableRepo = null;
    member.once('dialog', dialog => dialog.accept());
    await member.locator('details:has(> #profile-edit) > summary').click();
    await member.getByRole('button', {name: 'Remove public profile', exact: true}).click();
    await expect(nameGuidance).toBeVisible();
    expect(errors).toEqual([]);
    expect(unexpected).toEqual([]);
  } finally {
    await Promise.all(contexts.map(context => context.close()));
  }
});
