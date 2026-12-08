let session, suggestions = [], publications = [], pdsLoaded = false;
let searchVersion = 0;
let removingAll = false;
let selectionName = "";
let searchKind = "";  // "orcid" when results came from the researcher's ORCID iD
let shownInvitationToken = sessionStorage.getItem("shown-lab-invite");
const normalizeName = name => String(name || "").normalize("NFC").trim().replace(/\s+/g, " ").toLowerCase();
const $ = selector => document.querySelector(selector);
const status = message => { $("#status").textContent = message; };
function keys(paper) {
  const result = [];
  if (paper.arxivId) result.push("arxiv:" + paper.arxivId.replace(/v\d+$/, ""));
  if (paper.doi) result.push("doi:" + paper.doi.toLowerCase().replace(/^https:\/\/doi\.org\//, ""));
  return result.length ? result : [paper.url];
}

const MONTHS = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];
const SHORT_MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

function formatJoinedAt(value) {
  if (typeof value !== "string" || !/^(?:19\d{2}|20\d{2}|2100)-(?:0[1-9]|1[0-2])$/.test(value)) return "";
  const [year, month] = value.split("-");
  return "Joined " + SHORT_MONTHS[Number(month) - 1] + " " + year;
}

function currentMonthYear() {
  const now = new Date();
  return now.getFullYear() + "-" + String(now.getMonth() + 1).padStart(2, "0");
}

function joinDateControls(initialValue, {required = false, monthLabel = "Join month", yearLabel = "Join year"} = {}) {
  const [initialYear = "", initialMonth = ""] = typeof initialValue === "string" && /^\d{4}-\d{2}$/.test(initialValue)
    ? initialValue.split("-") : [];
  const monthSelect = node("select");
  monthSelect.setAttribute("aria-label", monthLabel);
  monthSelect.required = required;
  if (!required) {
    const emptyOption = node("option", "All dates (no cutoff)");
    emptyOption.value = "";
    monthSelect.append(emptyOption);
  }
  MONTHS.forEach((name, index) => {
    const option = node("option", name);
    option.value = String(index + 1).padStart(2, "0");
    monthSelect.append(option);
  });
  monthSelect.value = initialMonth;

  const yearInput = node("input");
  yearInput.type = "number";
  yearInput.min = "1900";
  yearInput.max = "2100";
  yearInput.step = "1";
  yearInput.placeholder = "YYYY";
  yearInput.className = "join-year";
  yearInput.setAttribute("aria-label", yearLabel);
  yearInput.required = required;
  yearInput.value = initialYear;

  const read = () => {
    const month = String(monthSelect.value || "").trim();
    const year = String(yearInput.value || "").trim();
    if (!month && !year) {
      if (required) throw new Error("Choose the month and year you joined the lab.");
      return "";
    }
    if (!/^(?:0[1-9]|1[0-2])$/.test(month) || !/^(?:19\d{2}|20\d{2}|2100)$/.test(year)) {
      throw new Error("Enter a valid month and 4-digit year (1900–2100).");
    }
    return year + "-" + month;
  };
  return {monthSelect, yearInput, read};
}

function node(tag, text) {
  const el = document.createElement(tag);
  if (text) el.textContent = text;
  return el;
}

function paperLink(paper) {
  const el = node("a", paper.title || "Untitled paper");
  try {
    const url = new URL(paper.url);
    if (url.protocol === "https:" && !url.username && !url.password) el.href = url.href;
  } catch { /* Invalid remote links stay plain text. */ }
  return el;
}

async function api(path, method = "GET", body) {
  const response = await fetch(path, {
    method, credentials: "same-origin", cache: "no-store",
    headers: {"Content-Type": "application/json", "X-CSRF-Token": session?.csrf || ""},
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const data = await response.json();
  if (!response.ok) throw new Error(typeof data.detail === "string" ? data.detail : "Request failed. Check the fields and try again.");
  return data;
}

// Suggestions never change the input until the user chooses one. The form
// still saves the text value, whether it came from ROR or was typed manually.
function institutionPicker(input, box, id) {
  const list = node("ul");
  const feedback = node("p");
  const hint = node("p", "Suggestions from ROR. You can also type the name yourself.");
  list.id = id + "-options";
  list.className = "institution-options";
  list.hidden = true;
  list.setAttribute("role", "listbox");
  list.setAttribute("aria-label", "Institution suggestions");
  feedback.className = hint.className = "note";
  feedback.setAttribute("role", "status");
  hint.id = id + "-hint";
  input.setAttribute("role", "combobox");
  input.setAttribute("aria-autocomplete", "list");
  input.setAttribute("aria-expanded", "false");
  input.setAttribute("aria-controls", list.id);
  input.setAttribute("aria-describedby", hint.id);
  input.setAttribute("autocomplete", "off");
  box.className = "institution-picker";
  box.append(hint, list, feedback);

  let timer, generation = 0, rows = [], active = -1;
  function close(clearFeedback = true) {
    if (timer !== undefined) clearTimeout(timer);
    generation++;
    rows = [];
    active = -1;
    list.replaceChildren();
    list.hidden = true;
    input.setAttribute("aria-expanded", "false");
    input.removeAttribute("aria-activedescendant");
    if (clearFeedback) feedback.textContent = "";
  }

  function select(row) {
    input.value = row.textContent;
    close();
  }

  function search(delay = 200) {
    close();
    const query = input.value.trim().replace(/\s+/g, " ");
    if (query.length > 80 || /@|:\/\//.test(query) ||
        (query.match(/[\p{L}\p{N}]/gu) || []).length < 3) return;
    const requested = generation;
    feedback.textContent = "Looking up institutions…";
    timer = setTimeout(async () => {
      try {
        const {institutions} = await api("/api/institutions/search", "POST", {query});
        if (requested !== generation) return;
        for (const name of institutions) {
          const row = node("li", name);
          row.id = id + "-option-" + rows.length;
          row.setAttribute("role", "option");
          row.setAttribute("aria-selected", "false");
          // Keep focus in the input until a pointer selection is finished.
          row.addEventListener("pointerdown", event => event.preventDefault());
          row.addEventListener("click", () => select(row));
          rows.push(row);
          list.append(row);
        }
        if (!rows.length) {
          feedback.textContent = "No matches. You can keep the name you typed.";
          return;
        }
        list.hidden = false;
        input.setAttribute("aria-expanded", "true");
        feedback.textContent = rows.length + (rows.length === 1 ? " suggestion." : " suggestions.");
      } catch {
        if (requested === generation) feedback.textContent = "Suggestions unavailable. You can keep the name you typed.";
      }
    }, delay);
  }
  input.addEventListener("input", event => { if (!event.isComposing) search(); });
  input.addEventListener("change", () => {
    if (document.activeElement === input && list.hidden) search();
  });
  input.addEventListener("compositionend", () => search());
  // Preserve the feedback height on blur so clicking Save does not shift the button.
  input.addEventListener("blur", () => close(false));
  input.addEventListener("keydown", event => {
    if (event.isComposing) return;
    if (event.key === "Escape") {
      if (!list.hidden) event.preventDefault();
      close();
    } else if (event.key === "Enter") {
      event.preventDefault();
      if (active >= 0) select(rows[active]);
      else if (list.hidden) search(0);
    } else if (rows.length && (event.key === "ArrowDown" || event.key === "ArrowUp")) {
      event.preventDefault();
      if (active >= 0) rows[active].setAttribute("aria-selected", "false");
      active = active < 0 ? (event.key === "ArrowDown" ? 0 : rows.length - 1) :
        Math.max(0, Math.min(rows.length - 1, active + (event.key === "ArrowDown" ? 1 : -1)));
      rows[active].setAttribute("aria-selected", "true");
      input.setAttribute("aria-activedescendant", rows[active].id);
      rows[active].scrollIntoView({block: "nearest"});
    }
  });
}

function showProfile() {
  const profile = session.researcher;
  $("#profile").replaceChildren();
  $("#profile").hidden = !profile;
  $("#profile-name").value = profile?.name || "";
  $("#profile-institution").value = profile?.institution || "";
  $("#profile-editor-label").textContent = profile ? "Edit public profile" : "Create public profile";
  $("#remove-profile").hidden = !profile;
  $("#lab-create-panel").hidden = !profile;
  if (profile) {
    const link = node("a", profile.name);
    link.href = "/researchers/" + encodeURIComponent(profile.id) + "/";
    $("#profile").append(link);
  }
  showOrcid();
}

function showOrcid() {
  $("#orcid-form").hidden = !session?.researcher;
  $("#orcid").value = session?.researcher?.orcid || "";
  $("#orcid-search").hidden = !session?.researcher?.orcid;
}

function showAffiliationEmail() {
  const {available, confirmedOn, codePending} = session.affiliationEmail || {};
  $("#affiliation-email").hidden = !available && !confirmedOn;
  $("#affiliation-email-send").hidden = !available;
  $("#affiliation-email-confirm").hidden = !available || !codePending;
  $("#affiliation-email-remove").hidden = !confirmedOn;
  $("#affiliation-email-status").textContent = confirmedOn ? "Institutional email confirmed on " + confirmedOn : "";
}

for (const [action, method, field, key, message] of [
  ["send", "POST", "institutional-email", "email", "Check your email for a code."],
  ["confirm", "POST", "affiliation-code", "code", ""],
  ["remove", "DELETE", null, null, "Email confirmation removed."],
]) {
  $("#affiliation-email-" + action).addEventListener("submit", event => {
    event.preventDefault();
    const button = event.submitter;
    const feedback = $("#affiliation-email-status");
    const input = field && $("#" + field);
    const path = "/api/profile/affiliation-email" + (action === "confirm" ? "/confirm" : "");
    button.disabled = true;
    api(path, method, input ? {[key]: input.value.trim()} : undefined).then(result => {
      if (input) input.value = "";
      session.affiliationEmail.codePending = action === "send";
      if (action !== "send") session.affiliationEmail.confirmedOn = result.confirmedOn || null;
      showAffiliationEmail();
      if (message) feedback.textContent = message;
      if (action === "send") $("#affiliation-code").focus();
    }).catch(async error => {
      const latest = await api("/api/session").catch(() => null);
      if (latest?.affiliationEmail) {
        session.affiliationEmail = latest.affiliationEmail;
        showAffiliationEmail();
      }
      feedback.textContent = error.message;
    }).finally(() => { button.disabled = false; });
  });
}

let choosingAuthor = false;

function candidate(paper, index) {
  const others = paper.authors.filter((_, other) => other !== index);
  return {name: paper.authors[index], paperId: paper.id, index, title: paper.title, publishedAt: paper.publishedAt,
    affiliation: (paper.authorDetails || [])[index]?.affiliation || "", coauthors: others.slice(0, 4), coauthorCount: others.length};
}

function describeCandidate(choice) {
  const year = new Date(choice.publishedAt).getUTCFullYear();
  const parts = ["“" + (choice.title || "Untitled paper") + "”" + (Number.isFinite(year) ? " (" + year + ")" : "")];
  if (choice.affiliation) parts.push(choice.affiliation);
  if (choice.coauthorCount) {
    const more = choice.coauthorCount - choice.coauthors.length;
    parts.push("with " + choice.coauthors.join(", ") + (more > 0 ? " +" + more + " more" : ""));
  }
  return parts.join(" · ");
}

function renderAuthorChoices(query) {
  const target = $("#author-choices");
  target.replaceChildren();
  // One choice per author slot on a paper, so people who share a name are never merged
  const choices = suggestions.flatMap(paper => (paper.authors || []).map((_, index) => candidate(paper, index)));
  if (!choices.length) return;
  target.append(node("p", "Choose your name. Different people can share a name, so pick the entry on a paper that is yours."));
  const tokens = normalizeName(query).match(/[\p{L}\p{N}]+/gu) || [];
  const matches = choice => tokens.length && tokens.every(token => normalizeName(choice.name).includes(token));
  choices.sort((a, b) => Number(matches(b)) - Number(matches(a)));
  const hasMatches = choices.some(matches);
  const others = node("details");
  others.append(node("summary", "Other authors"));
  for (const choice of choices) {
    const option = node("div");
    option.className = "author-choice";
    const button = node("button", choice.name);
    button.type = "button";
    button.disabled = choosingAuthor;
    button.addEventListener("click", () => {
      if (choosingAuthor) return;
      choosingAuthor = true;
      $("#remove-profile").disabled = true;
      $("#author").disabled = true;
      $("#find-papers").disabled = true;
      renderAuthorChoices(query);
      run(button, async () => {
        try {
          const data = await api("/api/profile/author", "POST", {paperId: choice.paperId, name: choice.name, index: choice.index});
          session.researcher = data.researcher;
          showProfile();
          await renderInvitation();
          await loadLabs();
          selectionName = data.researcher.name;
          $("#author").value = selectionName;
          status("Searching…");
          const version = ++searchVersion;
          try {
            const results = await api("/api/papers/search", "POST", {query: selectionName});
            if (version !== searchVersion) return;
            searchKind = results.kind;
            suggestions = results.papers;
            renderSuggestions();
            status(results.warning || "");
          } catch (error) {
            if (version === searchVersion) {
              renderSuggestions();
              status(error.message);
            }
          }
        } finally {
          choosingAuthor = false;
          $("#remove-profile").disabled = false;
          $("#author").disabled = false;
          $("#find-papers").disabled = false;
          renderAuthorChoices($("#author").value);
        }
      });
    });
    option.append(button, node("p", describeCandidate(choice)));
    if (!hasMatches || matches(choice)) target.append(option);
    else others.append(option);
  }
  if (hasMatches && choices.some(choice => !matches(choice))) target.append(others);
}

function renderSuggestions() {
  const target = $("#suggestions");
  target.replaceChildren();
  const existing = new Set(publications.flatMap(keys));
  const added = paper => keys(paper).some(key => existing.has(key));
  for (const paper of suggestions) {
    const row = node("div");
    row.className = "publication";
    const label = node("label");
    const checkbox = node("input");
    checkbox.type = "checkbox";
    checkbox.name = "paper";
    checkbox.value = paper.id;
    if (paper.papertrailPage) checkbox.setAttribute("data-papertrail-page", paper.papertrailPage);
    checkbox.disabled = added(paper) || !pdsLoaded;
    // ORCID results are this researcher's own papers, so they start selected; a matching name alone is not enough.
    checkbox.checked = !checkbox.disabled && searchKind === "orcid";
    label.append(checkbox, document.createTextNode(" " + paper.title));
    const authors = node("p");
    (paper.authors || []).forEach((author, index) => {
      if (index) authors.append(document.createTextNode(", "));
      authors.append(normalizeName(author) === normalizeName(selectionName) ? node("strong", author) : document.createTextNode(author));
    });
    row.append(label, authors);
    const affiliated = (paper.authorDetails || []).filter(detail => detail.affiliation);
    if (affiliated.length) row.append(node("p", "Affiliations: " + affiliated.map(detail => detail.name + " — " + detail.affiliation).join("; ")));
    const year = new Date(paper.publishedAt).getUTCFullYear();
    if (Number.isFinite(year)) row.append(node("p", "Published " + year));
    if (paper.dateNote) row.append(node("p", paper.dateNote));
    row.append(paperLink({...paper, title: "View paper"}));
    if (paper.papertrailUrl && paper.papertrailUrl !== paper.url) {
      row.append(document.createTextNode(" · "), paperLink({url: paper.papertrailUrl, title: "View on PaperTrail"}));
    }
    if (added(paper)) row.append(node("p", "Already added"));
    target.append(row);
  }
  updateAddButton();
}

function updateAddButton() {
  const hasName = Boolean(session?.researcher?.name);
  $("#paper-profile-guidance").hidden = hasName;
  $("#import-actions").hidden = suggestions.length === 0;
  $("#add").disabled = removingAll || !hasName || !pdsLoaded || !document.querySelector('input[name="paper"]:checked:not(:disabled)');
}

$("#set-paper-profile-name").addEventListener("click", event => {
  event.preventDefault();
  $("#profile-edit").closest("details").open = true;
  $("#profile-name").focus();
});
$("#suggestions").addEventListener("change", updateAddButton);
$("#author").addEventListener("input", () => {
  searchVersion++;
  searchKind = "";
  suggestions = [];
  $("#author-choices").replaceChildren();
  $("#suggestions").replaceChildren();
  updateAddButton();
  status("");
});
async function refreshPublications() {
  $("#remove-all").disabled = true;
  pdsLoaded = false;
  $("#add").disabled = true;
  $("#publications-status").textContent = "Loading…";
  try {
    ({papers: publications} = await api("/api/publications"));
    pdsLoaded = true;
    const target = $("#own-papers");
    target.replaceChildren();
    if (!publications.length) target.append(node("p", "No publications added yet."));
    for (const paper of publications) {
      const row = node("div");
      row.className = "publication";
      const heading = node("h3");
      heading.append(paperLink(paper));
      const remove = node("button", "Remove");
      remove.type = "button";
      remove.addEventListener("click", () => run(remove, async () => {
        if (removingAll) return;
        if (!confirm(`Remove “${paper.title}” from your ATProto publication list?`)) return;
        await api("/api/publications/" + encodeURIComponent(paper.rkey), "DELETE");
        await refreshPublications();
        status("Removed.");
      }));
      row.append(heading, node("p", (paper.authors || []).join(", ")), remove);
      target.append(row);
    }
    $("#publications-status").textContent = "";
  } catch (error) {
    $("#own-papers").replaceChildren();
    $("#publications-status").textContent = error.message;
  }
  $("#remove-all").hidden = !pdsLoaded || !publications.length;
  $("#remove-all").disabled = removingAll || $("#remove-all").hidden;
  renderSuggestions();
}

async function run(button, action) {
  button.disabled = true;
  try { await action(); }
  catch (error) { status(error.message); }
  finally {
    button.disabled = false;
    if (button.id === "add") renderSuggestions();
  }
}

async function load() {
  const version = searchVersion;
  session = await api("/api/session");
  const signedIn = Boolean(session.user && location.hash === "#signed-in");
  if (signedIn) history.replaceState(history.state, "", location.pathname + location.search);
  $("#login").hidden = Boolean(session.user);
  $("#account").hidden = !session.user;
  status("");
  if (new URLSearchParams(location.search).has("error")) {
    status("Sign-in was not completed. Try again.");
    history.replaceState(null, "", "/account/");
  }
  await renderInvitation();
  if (!session.user) return;
  updateAddButton();
  await loadLabs();
  showProfile();
  $("#identity").textContent = "@" + session.user.handle;
  $("#author").value = session.researcher?.name || "";
  showAffiliationEmail();
  if (searchKind !== "papertrail") {
    searchKind = "";
    ({papers: suggestions} = await api("/api/suggestions"));
  }
  selectionName = session.researcher?.name || "";
  await refreshPublications();
  if (signedIn && pdsLoaded) void offerPaperTrail(version);
}

async function offerPaperTrail(version) {
  const known = new Set();
  const candidates = [];
  const seen = new Set();
  let cursor = null;
  try {
    do {
      seen.add(cursor);
      const data = await api("/api/papers/papertrail", "POST", {cursor});
      if (version !== searchVersion) return;
      for (const paper of data.papers) {
        const ids = keys(paper);
        if (ids.some(id => known.has(id))) continue;
        candidates.push({...paper, papertrailPage: data.page});
        ids.forEach(id => known.add(id));
      }
      cursor = data.cursor;
    } while (cursor && !seen.has(cursor));
  } catch {
    // A discovery outage must not interrupt sign-in or an ordinary paper search.
  }
  if (!candidates.length) return;
  const invitation = $("#invitation-dialog");
  if (invitation.open) await new Promise(resolve => invitation.addEventListener("close", resolve, {once: true}));
  if (version !== searchVersion || !pdsLoaded) return;
  const existing = new Set(publications.flatMap(keys));
  const pending = candidates.filter(paper => !keys(paper).some(id => existing.has(id)));
  if (!pending.length) return;
  const message = pending.length === 1 ? "One PaperTrail paper is available. Review it for import?"
    : pending.length + " PaperTrail papers are available. Review them for import?";
  if (!confirm(message)) return;
  searchVersion++;
  searchKind = "papertrail";
  suggestions = pending;
  $("#author-choices").replaceChildren();
  renderSuggestions();
  $("#add-papers-title").focus();
}

$("#login").addEventListener("submit", event => {
  event.preventDefault();
  run(event.submitter, async () => {
    status("Opening sign-in…");
    const data = await api("/auth/login", "POST", {handle: $("#handle").value.trim()});
    location.assign(data.url);
  });
});
$("#remove-all").addEventListener("click", async () => {
  if (removingAll || !pdsLoaded || !publications.length) return;
  if (!confirm(`Remove all ${publications.length} papers from @${session.user.handle}? This deletes their publication records from your ATProto account. Your researcher profile stays.`)) return;
  removingAll = true;
  $("#remove-all").disabled = true;
  $("#refresh").disabled = true;
  updateAddButton();
  status("Removing papers…");
  try {
    const result = await api("/api/publications", "DELETE");
    await refreshPublications();
    status(result.failed ? `${result.removed} removed. ${result.failed} could not be removed; you can retry.` : "All papers removed.");
  } catch (error) {
    await refreshPublications();
    status(error.message);
  } finally {
    removingAll = false;
    $("#refresh").disabled = false;
    $("#remove-all").disabled = !pdsLoaded || !publications.length;
    updateAddButton();
  }
});
$("#remove-profile").addEventListener("click", event => {
  if (!session.researcher || choosingAuthor) return;
  if (!confirm(`Remove “${session.researcher.name}” from this account and the researcher directory? Papers already added to Bluesky will remain.`)) return;
  run(event.target, async () => {
    await api("/api/profile", "DELETE");
    searchVersion++;
    selectionName = "";
    suggestions = [];
    $("#author-choices").replaceChildren();
    await load();
    status("Profile removed. Search to choose a different author name.");
  });
});
$("#logout").addEventListener("click", event => run(event.target, async () => {
  await api("/auth/logout", "POST");
  location.reload();
}));
$("#refresh").addEventListener("click", event => run(event.target, refreshPublications));
$("#search").addEventListener("submit", event => {
  event.preventDefault();
  const version = ++searchVersion;
  const author = $("#author").value.trim();
  selectionName = session.researcher?.name || "";
  suggestions = [];
  $("#author-choices").replaceChildren();
  $("#suggestions").replaceChildren();
  updateAddButton();
  run(event.submitter, async () => {
    status("Searching…");
    let data;
    try {
      data = await api("/api/papers/search", "POST", {query: author});
    } catch (error) {
      if (version === searchVersion) throw error;
      return;
    }
    if (version !== searchVersion) return;
    selectionName = session.researcher?.name || "";
    searchKind = data.kind;
    suggestions = data.papers;
    if (searchKind !== "orcid") renderAuthorChoices(author);
    renderSuggestions();
    if (!suggestions.length) $("#suggestions").replaceChildren(node("p", "No papers found."));
    status(data.warning || "");
  });
});
$("#orcid-form").addEventListener("submit", event => {
  event.preventDefault();
  run(event.submitter, async () => {
    const data = await api("/api/profile/orcid", "PUT", {orcid: $("#orcid").value.trim()});
    session.researcher = data.researcher;
    showOrcid();
    status(data.researcher.orcid ? "ORCID iD saved." : "ORCID iD removed.");
  });
});
$("#orcid-search").addEventListener("click", () => {
  if (!session?.researcher?.orcid) return;
  $("#author").value = session.researcher.orcid;
  $("#search").requestSubmit($("#find-papers"));
});
$("#lab-create").addEventListener("submit", event => {
  event.preventDefault();
  run(event.submitter, async () => {
    await api("/api/labs", "POST", {
      name: $("#lab-name").value.trim(), institution: $("#lab-institution").value.trim(),
      about: $("#lab-about").value.trim(), contactEmail: $("#lab-email").value.trim(),
    });
    await loadLabs();
    $("#lab-create").reset();
    status("Lab added. Use Create invitation link under Your labs to invite members, or open the lab name to view its public page.");
  });
});
$("#import").addEventListener("submit", event => {
  event.preventDefault();
  if (removingAll) return;
  run(event.submitter, async () => {
    const papers = [...document.querySelectorAll('input[name="paper"]:checked:not(:disabled)')].map(input => ({
      id: input.value,
      papertrailPage: input.dataset.papertrailPage,
    }));
    if (!papers.length) { status("Select at least one paper."); return; }
    status("Adding papers…");
    let failed = 0;
    try {
      for (let start = 0; start < papers.length; start += 20) {
        const data = await api("/api/publications", "POST", {papers: papers.slice(start, start + 20)});
        failed += data.results.filter(result => result.status === "failed").length;
      }
    } finally {
      await refreshPublications();
    }
    status(failed ? `${failed} paper(s) could not be added. You can retry them.` : "Papers added to your account.");
  });
});
load().then(() => { $("#find-papers").disabled = false; }).catch(error => status(error.message));

$("#invitation-dialog").addEventListener("close", () => {
  if (!session.user) {
    $("#handle").focus();
  } else if (!session.researcher) {
    const profileForm = $("#profile-edit");
    const details = profileForm.closest("details");
    (details.open ? $("#profile-name") : details.querySelector("summary")).focus();
  } else {
    $("#lab-invitation .join-lab")?.focus();
  }
});

async function renderInvitation() {
  const queryToken = new URLSearchParams(location.search).get("invite");
  if (queryToken) sessionStorage.setItem("lab-invite", queryToken);
  const token = sessionStorage.getItem("lab-invite");
  const target = $("#lab-invitation");
  target.replaceChildren();
  target.hidden = !token;
  if (!token) return;
  try {
    const {lab} = await api("/api/lab-invites/" + encodeURIComponent(token));
    if (shownInvitationToken !== token) {
      $("#invitation-title").textContent =
        "You've been invited to join " + lab.name;

      $("#invitation-dialog").showModal();
      shownInvitationToken = token;
      sessionStorage.setItem("shown-lab-invite", token);
    }
    target.append(node("p", "Lab invitation"), node("h2", "You've been invited to join " + lab.name));

    const currentStep = !session.user ? 0 : !session.researcher ? 1 : 2;
    const steps = ["Sign in", "Create your profile", "Join lab"];
    const progress = node("ol");
    progress.className = "invitation-steps";
    progress.setAttribute("aria-label", "Steps to join the lab");
    steps.forEach((label, index) => {
      const step = node("li");
      if (index === currentStep) {
        step.setAttribute("aria-current", "step");
        step.append(node("strong", label));
      } else {
        step.textContent = label;
      }
      progress.append(step);
    });
    target.append(progress);
    if (!session.user) target.append(node("p", "Sign in to join this lab."));
    else if (!session.researcher) target.append(node("p", "Create your researcher profile below or choose your author name from a paper, then join the lab."));
    else {
      const form = node("form");
      form.className = "join-lab-form";
      const controls = joinDateControls(currentMonthYear(), {required: true});
      const fields = node("p");
      fields.className = "join-date-fields";
      fields.append(node("span", "Joined lab "), controls.monthSelect, " ", controls.yearInput);
      const join = node("button", "Join lab");
      join.className = "join-lab";
      join.type = "submit";
      form.addEventListener("submit", event => {
        event.preventDefault();
        run(join, async () => {
          const joinedAt = controls.read();
          await api("/api/labs/" + lab.id + "/join", "POST", {token, joinedAt});
          sessionStorage.removeItem("lab-invite");
          history.replaceState(null, "", "/account/");
          await renderInvitation();
          await loadLabs();
          status("Joined " + lab.name + ".");
        });
      });
      form.append(fields, node("p", "Publications after this month and year will appear on the lab page."), join);
      target.append(form);
    }
  } catch (error) {
    target.append(node("p", error.message));
  }
  const dismiss = node("button", "Dismiss invitation");
  dismiss.type = "button";
  dismiss.addEventListener("click", () => {
    sessionStorage.removeItem("lab-invite");
    history.replaceState(null, "", "/account/");
    target.replaceChildren();
    target.hidden = true;
  });
  target.append(dismiss);
}

let labEditorCount = 0;
function labEditor(lab) {
  const details = node("details");
  details.append(node("summary", "Edit lab details"));
  const form = node("form");
  const fields = {};
  for (const [key, label, type, maxLength, required] of [
    ["name", "Edit lab name", "text", 200, true],
    ["institution", "Edit institution", "text", 200, true],
    ["about", "Edit description", "textarea", 2000, false],
    ["contactEmail", "Edit contact email", "email", 254, false],
  ]) {
    const row = node(key === "institution" ? "div" : "p");
    const caption = node("label", label + " ");
    const input = node(type === "textarea" ? "textarea" : "input");
    if (type !== "textarea") input.type = type;
    input.value = lab[key] || "";
    input.maxLength = maxLength;
    input.required = required;
    if (required) input.minLength = 2;
    caption.append(input);
    row.append(caption);
    if (key === "institution") {
      const box = node("div");
      row.className = "institution-field";
      row.append(box);
      institutionPicker(input, box, "edit-institution-" + (++labEditorCount));
    }
    form.append(row);
    fields[key] = input;
  }
  const save = node("button", "Save lab details");
  save.type = "submit";
  form.append(save);
  form.addEventListener("submit", event => {
    event.preventDefault();
    return run(save, async () => {
      const payload = Object.fromEntries(Object.entries(fields).map(([key, field]) => [key, field.value.trim()]));
      await api("/api/labs/" + encodeURIComponent(lab.id), "PUT", payload);
      await loadLabs();
      status("Lab details saved.");
    });
  });
  details.append(form);
  return details;
}

async function loadLabs() {
  const {labs} = await api("/api/my-labs");
  const target = $("#my-labs");
  target.replaceChildren();
  if (!labs.length) {
    target.append(node("p", session.researcher
      ? "Create a lab or join using an invitation."
      : "Create your public profile to start or join a lab."));
  }
  for (const lab of labs) {
    const section = node("section");
    const heading = node("h3");
    const link = node("a", lab.name);
    link.href = "/labs/" + encodeURIComponent(lab.id) + "/";
    heading.append(link);
    section.append(heading, node("p", "Your role: " + lab.role));
    const action = (label, callback) => {
      const button = node("button", label);
      button.type = "button";
      button.addEventListener("click", () => run(button, callback));
      return button;
    };
    if (["owner", "admin"].includes(lab.role)) {
      section.append(labEditor(lab));
      const invite = node("div");
      section.append(action("Create invitation link", async () => {
        const result = await api("/api/labs/" + lab.id + "/invite", "POST");
        const input = node("input");
        input.type = "text";
        input.readOnly = true;
        input.value = result.url;
        input.setAttribute("aria-label", "Lab invitation link");
        input.addEventListener("click", () => input.select());
        invite.replaceChildren(input, node("p", "Share this link with lab members. Creating another link replaces the previous one."));
      }), invite);
    }
    for (const person of lab.people) {
      const joinedLabel = formatJoinedAt(person.joinedAt);
      const meta = [person.role, joinedLabel].filter(Boolean).join(" · ");
      const row = node("p", person.name + (person.detail ? " " + person.detail : "") + " (" + meta + ") ");
      const change = async (actionName, extra = {}) => {
        await api("/api/labs/" + lab.id + "/members", "POST", {did: person.did, action: actionName, ...extra});
        await loadLabs();
      };
      if (person.role !== "owner" && lab.role === "owner") {
        row.append(action(person.role === "admin" ? "Remove admin access" : "Make admin", () => change(person.role === "admin" ? "member" : "admin")));
        row.append(action("Transfer ownership", async () => {const identity = person.name + " (" + (person.handle ? "@" + person.handle : person.did) + ")";
          if (!confirm("Transfer ownership of " + lab.name + " to " + identity + "? You will become an admin.")) return;
          await api("/api/labs/" + lab.id + "/transfer", "POST", {did: person.did});
          await loadLabs();
          status("Ownership transferred to " + identity + ". You are now an admin.");
        }));
      }
      const self = person.did === session.user.did;
      if (person.role !== "owner" && (self || lab.role === "owner" || (lab.role === "admin" && person.role === "member"))) {
        row.append(action(self ? "Leave lab" : "Remove member", async () => {
          if (confirm(self ? "Leave " + lab.name + "?" : "Remove " + person.name + (person.detail ? " " + person.detail : "") + " from " + lab.name + "?")) await change("remove");
        }));
      }
      section.append(row);
      if (lab.role === "owner") {
        const details = node("details");
        details.className = "member-join-date";
        details.append(node("summary", person.joinedAt ? "Edit join date for " + person.name : "Set join date for " + person.name));
        const form = node("form");
        const controls = joinDateControls(person.joinedAt || "", {
          required: false,
          monthLabel: "Join month for " + person.name,
          yearLabel: "Join year for " + person.name,
        });
        const save = node("button", "Save join date");
        save.type = "submit";
        form.addEventListener("submit", event => {
          event.preventDefault();
          run(save, async () => {
            const joinedAt = controls.read();
            await change("joined_at", {joinedAt});
            status("Join date updated.");
          });
        });
        const fields = node("p");
        fields.className = "join-date-fields";
        fields.append(controls.monthSelect, " ", controls.yearInput, " ", save);
        if (person.joinedAt) {
          fields.append(" ", action("Clear join date", async () => {
            await change("joined_at", {joinedAt: ""});
            status("Join date cleared.");
          }));
        }
        form.append(fields);
        details.append(form);
        section.append(details);
      }
    }
    target.append(section);
  }
}

$("#profile-edit").addEventListener("submit", event => {
  event.preventDefault();
  run(event.submitter, async () => {
    await api("/api/profile", "PUT", {
      name: $("#profile-name").value.trim(), institution: $("#profile-institution").value.trim(),
    });
    await load();
    status("Profile saved.");
  });
});

for (const id of ["profile-institution", "lab-institution"]) {
  institutionPicker($("#" + id), $("#" + id + "-picker"), id);
}
