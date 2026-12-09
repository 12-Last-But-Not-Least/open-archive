// Public reads only. This file never needs a password or access token.

export function safeURL(value) {
  try {
    const url = new URL(value);
    return url.protocol === "https:" && !url.username && !url.password ? url.href : null;
  } catch { return null; }
}

// arXiv abstracts keep the author's LaTeX links, e.g. \href{https://...}{this https URL}.
const LATEX_LINK = /\\href\s*\{([^{}\s]+)\}\s*\{([^{}]*)\}|\\url\s*\{([^{}\s]+)\}/g;

// Split an abstract into plain strings and {text, url} links. Only public HTTPS links
// become links; any other target is kept as plain text so no information is lost.
export function abstractParts(abstract) {
  const parts = [];
  let last = 0;
  for (const match of abstract.matchAll(LATEX_LINK)) {
    if (match.index > last) parts.push(abstract.slice(last, match.index));
    const target = (match[1] ?? match[3]).replace(/\\([%#&_~$])/g, "$1");
    const url = safeURL(target);
    const label = match[2]?.trim() || target;
    parts.push(url ? {text: label, url} : target);
    last = match.index + match[0].length;
  }
  if (last < abstract.length) parts.push(abstract.slice(last));
  return parts;
}

export function publicationKey(paper) {
  if (paper.arxivId) return "arxiv:" + paper.arxivId.replace(/v\d+$/, "");
  if (paper.doi) return "doi:" + paper.doi.toLowerCase().replace(/^https:\/\/doi\.org\//, "");
  return safeURL(paper.url);
}

export function normalizeRecord(item, researcher, collection, pds) {
  const record = item.value;
  if (!record || record.$type !== collection || typeof record.title !== "string" || !record.title.trim()) return null;
  if (!safeURL(record.url) || typeof record.publishedAt !== "string" || !Number.isFinite(Date.parse(record.publishedAt))) return null;
  if (!Array.isArray(record.authors) || !record.authors.length || record.authors.some(author => typeof author !== "string")) return null;
  const prefix = `at://${researcher.did}/${collection}/`;
  if (typeof item.uri !== "string" || !item.uri.startsWith(prefix)) return null;
  const rkey = item.uri.slice(prefix.length);
  if (!/^[a-zA-Z0-9._~:-]+$/.test(rkey)) return null;
  return {
    title: record.title, authors: record.authors, publishedAt: record.publishedAt,
    abstract: typeof record.abstract === "string" ? record.abstract : "", url: record.url,
    arxivId: typeof record.arxivId === "string" && /^(?:\d{4}\.\d{4,5}|[a-z-]+(?:\.[A-Z]{2})?\/\d{7})(?:v\d+)?$/.test(record.arxivId) ? record.arxivId : "",
    doi: typeof record.doi === "string" ? record.doi : "",
    venue: typeof record.venue === "string" ? record.venue : "",
    labIds: Array.isArray(record.labIds) ? record.labIds.filter(id => typeof id === "string") : [],
    researcherIds: [researcher.id], source: "atproto",
    recordURL: pds + "/xrpc/com.atproto.repo.getRecord?" + new URLSearchParams({repo: researcher.did, collection, rkey}),
  };
}

export function mergePublications(imported, live) {
  const papers = new Map();
  for (const paper of [...imported, ...live]) {
    const key = publicationKey(paper);
    if (!key) continue;
    const existing = papers.get(key);
    const [other, preferred] = existing && !existing.stale && paper.stale ? [paper, existing] : [existing, paper];
    papers.set(key, {
      ...other, ...preferred,
      stale: Boolean(preferred.stale),
      researcherIds: [...new Set([...(existing?.researcherIds || []), ...paper.researcherIds])],
      labIds: [...new Set([...(existing?.labIds || []), ...paper.labIds])],
    });
  }
  return [...papers.values()].sort((a, b) => Date.parse(b.publishedAt) - Date.parse(a.publishedAt));
}

export function publicationMonth(publishedAt) {
  if (typeof publishedAt !== "string") return null;
  const time = Date.parse(publishedAt);
  if (!Number.isFinite(time)) return null;
  const date = new Date(time);
  return date.getUTCFullYear() + "-" + String(date.getUTCMonth() + 1).padStart(2, "0");
}

export function filterPublications(papers, page, id, memberIds, memberJoinDates = {}) {
  if (page === "lab" && memberIds) {
    return papers.filter(paper => {
      const month = publicationMonth(paper.publishedAt);
      return paper.researcherIds.some(memberId => {
        if (!memberIds.includes(memberId)) return false;
        const joinedAt = memberJoinDates?.[memberId];
        if (!joinedAt || !/^(?:19\d{2}|20\d{2}|2100)-(?:0[1-9]|1[0-2])$/.test(joinedAt)) return true;
        return Boolean(month && month > joinedAt);
      });
    });
  }
  if (page === "researcher") return papers.filter(paper => paper.researcherIds.includes(id));
  if (page === "lab") return [];
  return papers;
}

async function getJSON(url) {
  const response = await fetch(url, {signal: AbortSignal.timeout(12000), credentials: "omit", cache: "no-store"});
  if (!response.ok) throw new Error("Request failed (" + response.status + ")");
  return response.json();
}

export async function readPublications(researcher, collection, get = getJSON) {
  // A DID is the stable account id, even if the researcher changes their handle.
  let documentURL;
  if (/^did:plc:[a-z2-7]{24}$/.test(researcher.did)) {
    documentURL = "https://plc.directory/" + researcher.did;
  } else if (/^did:web:[a-zA-Z0-9.-]+$/.test(researcher.did)) {
    documentURL = "https://" + researcher.did.slice(8) + "/.well-known/did.json";
  } else { throw new Error("Unsupported account identifier"); }
  const identity = await get(documentURL);
  if (identity.id !== researcher.did) throw new Error("Account identity mismatch");
  const service = identity.service?.find(item => item.type === "AtprotoPersonalDataServer");
  const endpoint = safeURL(service?.serviceEndpoint);
  if (!endpoint) throw new Error("Account has no HTTPS data server");
  const pds = endpoint.replace(/\/$/, "");
  let cursor;
  const seen = new Set();
  const papers = [];
  do {
    const params = new URLSearchParams({repo: researcher.did, collection, limit: "100"});
    if (cursor) params.set("cursor", cursor);
    const result = await get(pds + "/xrpc/com.atproto.repo.listRecords?" + params);
    if (!Array.isArray(result.records)) throw new Error("Invalid data server response");
    for (const item of result.records) {
      const paper = normalizeRecord(item, researcher, collection, pds);
      if (paper) papers.push(paper);
    }
    cursor = result.cursor;
    if (cursor && seen.has(cursor)) throw new Error("Data server repeated a page");
    if (cursor) seen.add(cursor);
  } while (cursor);
  return papers;
}

// Keep the latest complete result for each account across public pages and reloads.
const memoryCache = new Map();

export async function refreshPublications(researchers, collection, read = readPublications) {
  const results = await Promise.all(researchers.map(async researcher => {
    const key = `open-archive:publications:v1:${collection}:${researcher.did}`;
    let papers;
    try {
      papers = await read(researcher, collection);
    } catch {
      papers = memoryCache.get(key);
      if (!papers) {
        try {
          papers = JSON.parse(globalThis.localStorage.getItem(key));
        } catch {
          // Storage can be blocked or contain invalid JSON.
        }
      }
      const cached = Array.isArray(papers) ? papers : [];
      return {
        failed: true,
        papers: cached.map(paper => ({...paper, researcherIds: [researcher.id], stale: true})),
      };
    }
    try {
      globalThis.localStorage.setItem(key, JSON.stringify(papers));
      memoryCache.delete(key);
    } catch {
      // Still support Refresh when browser storage is blocked or full.
      memoryCache.set(key, papers);
    }
    return {failed: false, papers: papers.map(paper => ({...paper, stale: false}))};
  }));
  return {
    papers: results.flatMap(result => result.papers),
    failures: results.filter(result => result.failed).length,
  };
}

function element(tag, text, className) {
  const node = document.createElement(tag);
  if (text) node.textContent = text;
  if (className) node.className = className;
  return node;
}

function link(text, url) {
  const node = element("a", text);
  node.href = safeURL(url) || "#";
  return node;
}

function renderPublications(papers, target, failures) {
  target.replaceChildren();
  if (!papers.length) {
    if (!failures) target.append(element("p", "No publications added yet.", "empty"));
    return;
  }
  for (const paper of papers) {
    const article = element("article", null, "publication");
    const heading = element("h3");
    heading.append(link(paper.title, paper.url));
    article.append(heading, element("p", paper.authors.join(", "), "authors"));
    const date = new Date(paper.publishedAt).toLocaleDateString("en-US", {year: "numeric", month: "short", day: "numeric", timeZone: "UTC"});
    const citation = paper.arxivId ? "arXiv:" + paper.arxivId : paper.venue || (paper.doi ? "doi:" + paper.doi : "");
    const meta = element("p", date + (citation ? " · " + citation : "") + (paper.stale ? " · Stale (server unavailable)" : ""), "meta");
    article.append(meta);
    const links = element("p", null, "links");
    links.append(link("Paper", paper.url));
    if (paper.projectURL && safeURL(paper.projectURL)) links.append(link("Project", paper.projectURL));
    if (paper.recordURL && safeURL(paper.recordURL)) links.append(link("ATProto record", paper.recordURL));
    article.append(links);
    if (paper.abstract) {
      const details = element("details");
      const abstract = element("p");
      abstract.append(...abstractParts(paper.abstract).map(part => typeof part === "string" ? part : link(part.text, part.url)));
      details.append(element("summary", "Abstract"), abstract);
      article.append(details);
    }
    target.append(article);
  }
}

function renderPagedPublications(papers, target, failures) {
  const form = document.querySelector("#publication-search");
  const input = document.querySelector("#publication-query");
  const controls = document.querySelector("#publication-pagination");
  const count = document.querySelector("#publication-count");
  const previous = document.querySelector("#publication-previous");
  const next = document.querySelector("#publication-next");
  if (!form || !input || !controls || !count || !previous || !next) {
    renderPublications(papers, target, failures);
    return;
  }
  const pageSize = 50;
  let page = 0;
  let filtered = papers;
  form.hidden = false;
  function renderPage() {
    const totalPages = Math.ceil(filtered.length / pageSize);
    const start = page * pageSize;
    const visible = filtered.slice(start, start + pageSize);
    if (!filtered.length && input.value.trim()) {
      target.replaceChildren(element("p", "No matching publications."));
    } else {
      renderPublications(visible, target, failures);
    }
    const first = filtered.length ? start + 1 : 0;
    const last = start + visible.length;
    count.textContent =
      `Showing ${first.toLocaleString()}–${last.toLocaleString()} ` +
      `of ${filtered.length.toLocaleString()}. ` +
      `Page ${totalPages ? page + 1 : 0} of ${totalPages.toLocaleString()}.`;
    previous.disabled = page === 0;
    next.disabled = page + 1 >= totalPages;
    controls.hidden = filtered.length === 0;
  }

  function applySearch() {
    const query = input.value.normalize("NFC").trim().toLowerCase();
    filtered = query
      ? papers.filter(paper => [
          paper.title,
          ...(paper.authors || []),
          paper.doi,
          paper.arxivId,
          paper.venue,
        ].some(value =>
          String(value || "").normalize("NFC").toLowerCase().includes(query)
        ))
      : papers;
    page = 0;
    renderPage();
  }
  form.onsubmit = event => {
    event.preventDefault();
    applySearch();
  };
  previous.onclick = () => {
    if (page === 0) return;
    page--;
    renderPage();
  };
  next.onclick = () => {
    if ((page + 1) * pageSize >= filtered.length) return;
    page++;
    renderPage();
  };
  applySearch();
}

function hidePublicationControls() {
  const form = document.querySelector("#publication-search");
  const controls = document.querySelector("#publication-pagination");
  if (form) {
    form.hidden = true;
    form.onsubmit = null;
  }
  if (controls) controls.hidden = true;
  for (const id of ["publication-previous", "publication-next"]) {
    const button = document.querySelector("#" + id);
    if (button) button.onclick = null;
  }
}

function renderProfile(config, page, id, root, apiRoot) {
  if (!["researcher", "lab"].includes(page)) return;
  const entry = config[page === "researcher" ? "researchers" : "labs"].find(item => item.id === id);
  if (!entry) throw new Error("Profile not found");
  document.querySelector(".profile h1").textContent = entry.name;
  const institution = document.querySelector(page === "researcher" ? "#researcher-institution" : ".profile .institution");
  institution.textContent = entry.institution || "";
  document.title = entry.name + " · Open Archive";
  const profileLink = (item, kind) => {
    const anchor = element("a", item.name);
    anchor.href = (apiRoot ? apiRoot + "/" : root) + kind + "/" + encodeURIComponent(item.id) + "/";
    return anchor;
  };
  if (page === "researcher") {
    const labs = config.labs.filter(lab => (lab.members || []).includes(id));
    document.querySelector("#affiliations").replaceChildren(...labs.map(lab => {
      const p = element("p");
      p.append(profileLink(lab, "labs"));
      return p;
    }));
    document.querySelector("#researcher-account").replaceChildren(entry.did ?
      link("@" + entry.handle, "https://bsky.app/profile/" + encodeURIComponent(entry.did)) :
      element("span", "No ATProto account linked yet."));
    const orcid = document.querySelector("#researcher-orcid");
    if (orcid) {
      orcid.replaceChildren();
      if (/^\d{4}-\d{4}-\d{4}-\d{3}[\dX]$/.test(entry.orcid || "")) {
        orcid.append("ORCID iD: ", link(entry.orcid, "https://orcid.org/" + entry.orcid), " (self-provided, not verified)");
      }
    }
  } else {
    document.querySelector("#lab-about").textContent = entry.about || "";
    const contact = document.querySelector("#lab-contact");
    contact.replaceChildren();
    if (entry.contactEmail && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(entry.contactEmail)) {
      const email = element("a", entry.contactEmail);
      email.href = "mailto:" + encodeURIComponent(entry.contactEmail);
      contact.append(email);
    }
    const members = config.researchers.filter(researcher => (entry.members || []).includes(researcher.id));
    document.querySelector("#members-heading").textContent = "Researchers (" + members.length + ")";
    const sharedMembers = sharedNames(members);
    const joinDates = entry.memberJoinDates || {};
    document.querySelector("#lab-members").replaceChildren(...members.map(member => {
      const row = element("div", null, "directory-item");
      const heading = element("h3");
      heading.append(profileLink(member, "researchers"));
      row.append(heading, element("p", entryDetail(member, sharedMembers, joinDates[member.id])));
      return row;
    }));
  }
}

const SHORT_MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

function formatJoinedAt(value) {
  if (typeof value !== "string" || !/^(?:19\d{2}|20\d{2}|2100)-(?:0[1-9]|1[0-2])$/.test(value)) return "";
  const [year, month] = value.split("-");
  return "Joined " + SHORT_MONTHS[Number(month) - 1] + " " + year;
}

function normalizeName(value) {
  return typeof value === "string" ? value.normalize("NFC").toLowerCase().split(/\s+/).filter(Boolean).join(" ") : "";
}

// Names used by more than one entry in a list - those entries also show the account handle
function sharedNames(entries) {
  const seen = new Set(), shared = new Set();
  for (const entry of entries) {
    const name = normalizeName(entry.name);
    (seen.has(name) ? shared : seen).add(name);
  }
  return shared;
}

function entryDetail(entry, shared, joinedAt = "") {
  const parts = [entry.institution || ""];
  if (shared.has(normalizeName(entry.name)) && entry.handle) parts.push("@" + entry.handle);
  const formattedJoin = formatJoinedAt(joinedAt);
  if (formattedJoin) parts.push(formattedJoin);
  return parts.filter(Boolean).join(" · ");
}

async function startDirectory() {
  const {root, apiRoot, kind} = document.body.dataset;
  const target = document.querySelector("#directory-list");
  const status = document.querySelector("#directory-status");
  try {
    const config = await getJSON(apiRoot ? apiRoot + "/data/site.json" : root + "data/site.json");
    target.replaceChildren();
    const shared = sharedNames(config[kind]);
    for (const item of config[kind]) {
      const row = element("div", null, "directory-item");
      const heading = element("h3");
      const anchor = element("a", item.name);
      anchor.href = (apiRoot ? apiRoot + "/" : root) + kind + "/" + encodeURIComponent(item.id) + "/";
      heading.append(anchor);
      row.append(heading, element("p", entryDetail(item, shared)));
      target.append(row);
    }
    status.textContent = config[kind].length ? "" : "No " + kind + " added yet.";
  } catch {
    status.textContent = "Could not refresh the directory. Reload to try again.";
  }
}

async function start() {
  const {root, page, id, apiRoot} = document.body.dataset;
  const status = document.querySelector("#sync-status");
  const button = document.querySelector("#refresh");
  const target = document.querySelector("#publication-list");
  try {
    let refreshing = false;
    async function refresh() {
      if (refreshing) return;
      refreshing = true;
      button.disabled = true;
      status.textContent = "Loading…";
      try {
        const config = await getJSON(apiRoot ? apiRoot + "/data/site.json" : root + "data/site.json");
        renderProfile(config, page, id, root, apiRoot);
        const lab = page === "lab" ? config.labs.find(item => item.id === id) : null;
        const memberIds = page === "lab" ? (lab?.members || []) : undefined;
        const memberJoinDates = page === "lab" ? (lab?.memberJoinDates || {}) : undefined;
        const researchers = config.researchers.filter(researcher => researcher.did && (page !== "researcher" || researcher.id === id) && (!memberIds || memberIds.includes(researcher.id)));
        const {papers: accountPapers, failures} = await refreshPublications(researchers, config.collection);
        const papers = mergePublications([], filterPublications(accountPapers, page, id, memberIds, memberJoinDates));
        renderPagedPublications(papers, target, failures);
        if (!researchers.length) status.textContent = "No publications added yet.";
        else if (failures) {
          const unavailable = failures === researchers.length ? "Publication servers unavailable." : "Some accounts unavailable.";
          status.textContent = unavailable + (papers.some(paper => paper.stale) ? " Showing saved publications where available." : " Try Refresh again.");
        } else if (!papers.length) status.textContent = "No ATProto publications added yet.";
        else status.textContent = "";
      } catch {
        hidePublicationControls();
        target.replaceChildren();
        status.textContent = "Publications unavailable. Try Refresh again.";
      } finally {
        button.disabled = false;
        refreshing = false;
      }
    }
    button.addEventListener("click", refresh);
    await refresh();
  } catch {
    hidePublicationControls();
    target.replaceChildren();
    status.textContent = "Publications unavailable. Reload the page to try again.";
    button.disabled = true;
  }
}

if (typeof document !== "undefined") {
  if (document.body.dataset.page === "directory") startDirectory();
  else start();
}
