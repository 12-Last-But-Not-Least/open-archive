import test from "node:test";
import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import vm from "node:vm";

function account() {
  const elements = new Map();
  function element() {
    return {value: "", children: [], listeners: {},
      setAttribute(name, value) {this[name] = value;},
      removeAttribute(name) { delete this[name]; },
      showModal() {this.open = true;},
      focus() { this.focused = true; },
      addEventListener(type, fn) { this.listeners[type] = fn; },
      replaceChildren(...children) { this.children = children; },
      append(...children) { this.children.push(...children); }};
  }
  const document = {
    querySelector(selector) {
      if (!selector.startsWith("#")) return null;
      if (!readFileSync(new URL("../web/account.html", import.meta.url), "utf8").includes(`id="${selector.slice(1)}"`)) return null;
      if (!elements.has(selector)) elements.set(selector, element());
      return elements.get(selector);
    },
    createElement: element,
    createTextNode: text => text,
  };
  const memory = new Map();
  const context = vm.createContext({document, URL, URLSearchParams, location: {search: ""},
    sessionStorage: {getItem: key => memory.get(key), setItem: (key, value) => memory.set(key, value), removeItem: key => memory.delete(key)},
    history: {replaceState() {}}, fetch: () => new Promise(() => {})});
  vm.runInContext(readFileSync(new URL("../web/account.js", import.meta.url), "utf8"), context);
  vm.runInContext('session = {labs: []}; pdsLoaded = true;', context);
  return {context, get: selector => document.querySelector(selector),
    run: code => vm.runInContext(code, context)};
}

const settle = () => new Promise(resolve => setImmediate(resolve));
function search(ui) {
  let prevented = false;
  ui.get("#search").listeners.submit({preventDefault() { prevented = true; }, submitter: {disabled: false}});
  assert.equal(prevented, true, "search must prevent page navigation");
}

test("PaperTrail offers only new papers across pages and leaves them unchecked", async () => {
  const ui = account();
  const existing = {id: "n2d", arxivId: "2606.14083", title: "Existing"};
  const fresh = {id: "doi:10.1000/new", doi: "10.1000/new", title: "New"};
  const pages = [{papers: [existing], cursor: "next"}, {papers: [fresh, fresh], page: "preview", cursor: null}];
  ui.context.publicationFixture = existing;
  ui.run("publications = [publicationFixture]");
  ui.context.confirm = message => { assert.match(message, /One PaperTrail paper/); return true; };
  ui.context.api = async (path, method) => {
    assert.equal(path, "/api/papers/papertrail");
    assert.equal(method, "POST");
    return pages.shift();
  };
  await ui.run("offerPaperTrail(searchVersion)");
  assert.equal(pages.length, 0);
  const rows = ui.get("#suggestions").children;
  assert.equal(rows.length, 1);
  const box = rows[0].children[0].children[0];
  assert.equal(box.value, fresh.id);
  assert.equal(box["data-papertrail-page"], "preview");
  assert.equal(box.checked, false);
  assert.equal(ui.get("#add-papers-title").focused, true);
});

test("empty, existing-only, unavailable and dismissed PaperTrail previews leave the page alone", async () => {
  for (const scenario of ["empty", "existing", "unavailable", "dismissed"]) {
    const ui = account();
    ui.run('publications = [{doi: "10.1000/old"}]');
    let prompts = 0;
    ui.context.confirm = () => { prompts++; return false; };
    ui.context.api = async () => {
      if (scenario === "unavailable") throw new Error("PDS offline");
      return {papers: scenario === "empty" ? [] : [{doi: scenario === "existing" ? "10.1000/old" : "10.1000/new"}]};
    };
    await ui.run("offerPaperTrail(searchVersion)");
    assert.equal(prompts, scenario === "dismissed" ? 1 : 0, scenario);
    assert.equal(ui.get("#suggestions").children.length, 0);
    assert.equal(ui.get("#status").textContent, undefined);
  }
});

test("a new author search replaces old results and does not select papers", async () => {
  const ui = account();
  ui.run('suggestions = [{id: "old", title: "Old paper"}]; api = async () => ({papers: [{id: "new", title: "New paper"}]});');
  ui.get("#author").value = "Soham";
  search(ui);
  await settle();
  assert.equal(ui.run('suggestions.map(p => p.id).join(",")'), "new");
  const row = ui.get("#suggestions").children[0];
  assert.equal(row.children[0].children[0].checked, false);
  assert.equal(ui.get("#add").disabled, true);
  assert.equal(ui.get("#status").textContent, "");
});

test("editing the author clears results and ignores an older response", async () => {
  const ui = account();
  ui.run('var resolveSearch; api = () => new Promise(resolve => { resolveSearch = resolve; });');
  search(ui);
  ui.get("#author").value = "Soham";
  ui.get("#author").listeners.input();
  ui.run('resolveSearch({papers: [{id: "old", title: "Old paper"}]});');
  await settle();
  assert.equal(ui.run("suggestions.length"), 0);
  assert.equal(ui.get("#suggestions").children.length, 0);
  assert.equal(ui.get("#status").textContent, "");
});

test("an empty search removes old papers", async () => {
  const ui = account();
  ui.run('suggestions = [{id: "old"}]; api = async () => ({papers: []});');
  search(ui);
  await settle();
  assert.equal(ui.run("suggestions.length"), 0);
  assert.equal(ui.get("#suggestions").children[0].textContent, "No papers found.");
});

test("papers are never preselected, even when the author name matches exactly", async () => {
  const ui = account();
  ui.run('session.researcher = {name: "Soham Phadke"}; api = async () => ({papers: [{id: "exact", title: "Exact", authors: ["SOHAM  PHADKE"]}, {id: "partial", title: "Partial", authors: ["Soham"]}]});');
  ui.get("#author").value = "Soham Phadke";
  search(ui);
  await settle();
  const checked = ui.get("#suggestions").children.map(row => row.children[0].children[0].checked);
  assert.deepEqual(checked, [false, false]);
});

test("DOI lookup previews a paper using the linked name without publishing", async () => {
  const ui = account();
  ui.run('var requests = []; session.researcher = {name: "Soham Phadke"}; api = async (path, method, body) => { requests.push({path, body}); return {kind: "doi", papers: [{id: "doi:10.1234/test", title: "Paper", authors: ["Soham Phadke"]}]}; };');
  ui.get("#author").value = "https://doi.org/10.1234/test";
  ui.get("#search").listeners.submit({preventDefault() {}, submitter: {disabled: false}});
  await settle();
  assert.equal(ui.run("requests.length"), 1);
  assert.equal(ui.run("requests[0].path"), "/api/papers/search");
  assert.equal(ui.get("#suggestions").children[0].children[0].children[0].checked, false, "a name match alone is not a claim");
});

test("DOI preview stays unchecked when no researcher name is linked", async () => {
  const ui = account();
  ui.run('api = async () => ({kind: "doi", papers: [{id: "doi:10.1234/test", title: "Paper", authors: ["Soham Phadke"]}]});');
  ui.get("#author").value = "Soham Phadke";
  ui.get("#author").value = "10.1234/test";
  ui.get("#search").listeners.submit({preventDefault() {}, submitter: {disabled: false}});
  await settle();
  assert.equal(ui.get("#suggestions").children[0].children[0].children[0].checked, false);
});


test("search shows publication year without manual lab tagging", async () => {
  const ui = account();
  ui.run('session.labs = [{id: "arc", name: "ARC", professorNames: ["Michael Yip"]}, {id: "unknown", name: "No professor"}]; api = async () => ({papers: [{id: "yes", title: "Match", authors: ["MICHAEL  YIP"], publishedAt: "2022-09-08T00:00:00Z"}, {id: "no", title: "Other", authors: ["Soham Phadke"], labIds: ["arc"]}]});');
  search(ui);
  await settle();
  const [matching, other] = ui.get("#suggestions").children;
  assert.equal(matching.children[2].textContent, "Published 2022");
  assert.equal(matching.children.length, 4, "no lab fieldset even for a professor-authored paper");
  assert.equal(other.children.length, 3, "no lab fieldset when professor is absent");
});


test("partial-name search offers the full author name with paper context, saves the chosen slot and selects nothing", async () => {
  const ui = account();
  ui.run('var calls = []; api = async (path, method, body) => { calls.push({path, body}); if (path === "/api/my-labs") return {labs: []}; if (path === "/api/profile/author") return {researcher: {id: "soham", name: "Soham Phadke"}}; return {papers: [{id: "paper", title: "Kidney paper", authors: ["Alex Whelan", "Soham Phadke"]}]}; };');
  ui.get("#author").value = "Soham";
  search(ui);
  await settle();
  assert.equal(ui.get("#suggestions").children[0].children[0].children[0].checked, false);
  const option = ui.get("#author-choices").children[1];
  const choice = option.children[0];
  assert.equal(choice.textContent, "Soham Phadke");
  assert.equal(option.children[1].textContent, "“Kidney paper” · with Alex Whelan");
  choice.listeners.click();
  await settle();
  assert.equal(ui.get("#author").value, "Soham Phadke");
  assert.equal(ui.run('session.researcher.name'), "Soham Phadke");
  assert.equal(ui.get("#suggestions").children[0].children[0].children[0].checked, false);
  const authorNodes = ui.get("#suggestions").children[0].children[1].children;
  assert.equal(authorNodes[2].textContent, "Soham Phadke");
  assert.equal(ui.run('calls[1].path'), "/api/profile/author");
  assert.deepEqual(JSON.parse(JSON.stringify(ui.run('calls[1].body'))), {paperId: "paper", name: "Soham Phadke", index: 1});
});

test("people sharing a name stay separate choices with affiliation and coauthors, and nothing is selected for import", async () => {
  const ui = account();
  const papers = [
    {id: "doi:1", title: "Kidney imaging", publishedAt: "2024-05-01T00:00:00Z", authors: ["Alex Whelan", "Wei Zhang"],
      authorDetails: [{name: "Alex Whelan", affiliation: ""}, {name: "Wei Zhang", affiliation: "UC San Diego"}]},
    {id: "doi:2", title: "Graph databases", publishedAt: "2021-02-01T00:00:00Z", authors: ["Wei Zhang", "Priya Rao"],
      authorDetails: [{name: "Wei Zhang", affiliation: "MIT"}, {name: "Priya Rao", affiliation: ""}]}];
  ui.run("var papers = " + JSON.stringify(papers) + '; var calls = []; api = async (path, method, body) => { calls.push({path, body}); return {papers}; };');
  ui.get("#author").value = "Wei Zhang";
  search(ui);
  await settle();
  const options = ui.get("#author-choices").children.slice(1).filter(option => option.children[0].textContent === "Wei Zhang");
  assert.deepEqual(options.map(option => option.children[1].textContent), [
    "“Kidney imaging” (2024) · UC San Diego · with Alex Whelan", "“Graph databases” (2021) · MIT · with Priya Rao"]);
  const rows = ui.get("#suggestions").children;
  assert.equal(rows[0].children[2].textContent, "Affiliations: Wei Zhang — UC San Diego");
  assert.deepEqual(rows.map(row => row.children[0].children[0].checked), [false, false]);
  assert.equal(ui.get("#add").disabled, true, "nothing can be added until a paper is explicitly ticked");
});


test("remove profile clears the chosen name without deleting publication records", async () => {
  const ui = account();
  ui.run('var requests = []; confirm = () => true; session.researcher = {name: "Soham Phadke"}; selectionName = "Soham Phadke"; api = async (path, method) => { requests.push({path, method}); return {ok: true}; }; load = async () => { session.researcher = null; document.querySelector("#remove-profile").hidden = true; document.querySelector("#author").value = ""; };');
  ui.get("#remove-profile").listeners.click({target: ui.get("#remove-profile")});
  await settle();
  assert.equal(ui.run('requests.length'), 1);
  assert.equal(ui.run('requests[0].path'), "/api/profile");
  assert.equal(ui.run('requests[0].method'), "DELETE");
  assert.equal(ui.run('selectionName'), "");
  assert.equal(ui.get("#remove-profile").hidden, true);
});


test("remove all requires confirmation and keeps profile while clearing papers", async () => {
  const ui = account();
  ui.run('session.user = {handle: "alt.bsky.social"}; session.researcher = {name: "Soham"}; publications = [{title: "One"}, {title: "Two"}]; var calls = []; confirm = () => false; api = async (path, method) => { calls.push({path, method}); return {removed: 2, failed: 0}; }; refreshPublications = async () => { publications = []; };');
  await ui.get("#remove-all").listeners.click();
  assert.equal(ui.run('calls.length'), 0);
  ui.run('confirm = () => true;');
  await ui.get("#remove-all").listeners.click();
  assert.equal(ui.run('calls[0].path'), "/api/publications");
  assert.equal(ui.run('calls[0].method'), "DELETE");
  assert.equal(ui.run('session.researcher.name'), "Soham");
  assert.equal(ui.get("#remove-all").disabled, true);
  assert.equal(ui.get("#status").textContent, "All papers removed.");
});

test("invitation survives sign-in and requires an explicit join after author selection", async () => {
  const ui = account();
  ui.run('location.search = "?invite=long-invitation-token"; session.user = null; api = async () => ({lab: {id: "lab-one", name: "One Lab"}});');
  await ui.run('renderInvitation()');
  assert.equal(ui.get("#lab-invitation").children[3].textContent, "Sign in to join this lab.");
  ui.run('location.search = ""; session.user = {did: "did:me"};');
  await ui.run('renderInvitation()');
  assert.match(ui.get("#lab-invitation").children[3].textContent, /choose your author name/);
  ui.run('session.researcher = {name: "Me"}; var joins = []; api = async (path, method, body) => { if (path.endsWith("/join")) joins.push(body); if (path === "/api/my-labs") return {labs: []}; return {lab: {id: "lab-one", name: "One Lab"}}; };');
  await ui.run('renderInvitation()');
  assert.equal(ui.run('joins.length'), 0);
  const joinForm = ui.get("#lab-invitation").children[3];
  const fields = joinForm.children[0];
  const monthSelect = fields.children[1];
  const yearInput = fields.children[3];
  assert.match(monthSelect.value, /^(?:0[1-9]|1[0-2])$/);
  assert.match(yearInput.value, /^\d{4}$/);
  monthSelect.value = "09";
  yearInput.value = "2024";
  joinForm.listeners.submit({preventDefault() {}});
  await settle();
  assert.equal(ui.run('joins[0].token'), "long-invitation-token");
  assert.equal(ui.run('joins[0].joinedAt'), "2024-09");
  assert.equal(ui.get("#lab-invitation").hidden, true);
});

test("only the lab owner sees and can submit join date edits in Your labs", async () => {
  const ui = account();
  ui.run('session.user = {did: "did:owner"}; var calls = []; api = async (path, method, body) => { calls.push({path, method, body}); return {labs: [{id: "lab-1", name: "Test Lab", role: "owner", people: [{did: "did:owner", role: "owner", name: "Owner", joinedAt: null}, {did: "did:mem", role: "member", name: "Member", joinedAt: "2024-09"}]}]}; };');
  await ui.run('loadLabs()');
  const section = ui.get("#my-labs").children[0];
  const ownerDetails = section.children.find(child => child.className === "member-join-date");
  assert.ok(ownerDetails, "owner should see join date editor");
  const memberJoinForm = section.children.filter(child => child.className === "member-join-date")[1].children[1];
  const fields = memberJoinForm.children[0];
  assert.equal(fields.children[0].value, "09");
  assert.equal(fields.children[2].value, "2024");
  fields.children[0].value = "11";
  fields.children[2].value = "2025";
  memberJoinForm.listeners.submit({preventDefault() {}});
  await settle();
  const update = ui.run('calls.find(c => c.method === "POST")');
  assert.equal(update.path, "/api/labs/lab-1/members");
  assert.deepEqual(JSON.parse(JSON.stringify(update.body)), {did: "did:mem", action: "joined_at", joinedAt: "2025-11"});

  ui.run('session.user = {did: "did:admin"}; api = async () => ({labs: [{id: "lab-1", name: "Test Lab", role: "admin", people: [{did: "did:admin", role: "admin", name: "Admin", joinedAt: "2024-09"}]}]});');
  await ui.run('loadLabs()');
  const adminSection = ui.get("#my-labs").children[0];
  assert.equal(adminSection.children.some(child => child.className === "member-join-date"), false);
});


test("profile form creates an identity without searching or publishing papers", async () => {
  const ui = account();
  ui.get("#profile-name").value = " New Researcher ";
  ui.get("#profile-institution").value = " University ";
  ui.run('globalThis.calls = []; api = async (...args) => { calls.push(args); return {}; }; load = async () => {};');
  ui.get("#profile-edit").listeners.submit({preventDefault() {}, submitter: {disabled: false}});
  await settle();
  assert.deepEqual(JSON.parse(ui.run('JSON.stringify(calls)')), [["/api/profile", "PUT", {name: "New Researcher", institution: "University"}]]);
  assert.equal(ui.get("#status").textContent, "Profile saved.");
});
test("invitation popup opens once and remembers the invitation", async () => {
  const ui = account();
  const dialog = ui.get("#invitation-dialog");
  let opened = 0;
  dialog.showModal = () => { opened++; };
  ui.run(`location.search = "?invite=first-token"; session.user = null; api = async () => ({lab: {id: "lab-one", name: "One Lab"}});`);
  await ui.run("renderInvitation()");
  assert.equal(opened, 1);
  assert.equal(ui.get("#invitation-title").textContent, "You've been invited to join One Lab");
  assert.equal(ui.run('sessionStorage.getItem("shown-lab-invite")'), "first-token");
  ui.run('location.search = ""; session.user = {did: "did:me"};');
  await ui.run("renderInvitation()");
  assert.equal(opened, 1);
  ui.run(`shownInvitationToken = sessionStorage.getItem("shown-lab-invite");`);
  await ui.run("renderInvitation()");
  assert.equal(opened, 1);
  ui.run('location.search = "?invite=second-token";');
  await ui.run("renderInvitation()");
  assert.equal(opened, 2);
});

test("invitation highlights the current onboarding step", async () => {
  const ui = account();
  ui.run(`location.search = "?invite=invitation-token"; api = async () => ({lab: {id: "lab-one", name: "One Lab"}});`);
  const states = ['session.user = null; session.researcher = null;', 'session.user = {did: "did:me"}; session.researcher = null;', 'session.researcher = {name: "Me"};'];
  const labels = ["Sign in", "Create your profile", "Join lab"];
  for (const [current, state] of states.entries()) {
    ui.run(state);
    await ui.run("renderInvitation()");
    const progress = ui.get("#lab-invitation").children[2];
    assert.equal(progress.children.length, 3);
    progress.children.forEach((step, index) => {
      if (index === current) {
        assert.equal(step["aria-current"], "step");
        assert.equal(step.children[0].textContent, labels[index]);
      } else {
        assert.equal(step["aria-current"], undefined);
        assert.equal(step.textContent, labels[index]);
      }
    });
  }
});

test("ownership transfer requires confirmation and refreshes roles", async () => {
  const ui = account();
  ui.run(`session.user = {did: "did:owner"}; var lab = {id: "test-lab", name: "Test Lab", institution: "University", role: "owner", people: [{did: "did:owner", name: "Owner", role: "owner"}, {did: "did:member", name: "Member", handle: "member.bsky.social", role: "member"}]}; var transfers = []; var confirmation = ""; var accepted = false; confirm = message => { confirmation = message; return accepted; }; api = async (path, method, body) => { if (path === "/api/my-labs") return {labs: [lab]}; if (path === "/api/labs/test-lab/transfer") { transfers.push({method, did: body.did}); lab.role = "admin"; lab.people[0].role = "admin"; lab.people[1].role = "owner"; return {ok: true}; } throw new Error("Unexpected API request: " + path); };`);
  function findTransfer(element) {
    if (element.textContent === "Transfer ownership") return element;
    for (const child of element.children || []) {
      const found = findTransfer(child);
      if (found) return found;
    }
  }
  await ui.run("loadLabs()");
  const button = findTransfer(ui.get("#my-labs"));
  assert.ok(button);
  await button.listeners.click();
  assert.equal(ui.run("transfers.length"), 0);
  assert.match(ui.run("confirmation"), /Member/);
  assert.match(ui.run("confirmation"), /@member\.bsky\.social/);
  assert.match(ui.run("confirmation"), /You will become an admin/);
  ui.run("accepted = true;");
  await button.listeners.click();
  assert.equal(ui.run("transfers.length"), 1);
  assert.equal(ui.run("transfers[0].method"), "POST");
  assert.equal(ui.run("transfers[0].did"), "did:member");
  assert.equal(ui.get("#my-labs").children[0].children[1].textContent, "Your role: admin");
  assert.equal(findTransfer(ui.get("#my-labs")), undefined);
  assert.match(ui.get("#status").textContent, /Ownership transferred to Member/);
});
