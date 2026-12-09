import test from "node:test";
import assert from "node:assert/strict";
import {abstractParts, safeURL, normalizeRecord, mergePublications, filterPublications, publicationMonth, readPublications, refreshPublications} from "../web/app.js";

const researcher = {id: "bryce-hackel", did: "did:plc:rqu4asr46qcalfx5b2mxqzvx"};
const collection = "io.github.12-last-but-not-least.publication";
const pds = "https://example.test";
const record = (overrides = {}) => ({
  uri: `at://${researcher.did}/${collection}/paper-one`,
  value: {$type: collection, title: "New paper", authors: ["Bryce Hackel"], url: "https://arxiv.org/abs/2606.14083", arxivId: "2606.14083", publishedAt: "2026-06-12T00:00:00Z", labIds: ["ucsd-arc"], ...overrides},
});

test("a new PDS record renders without being in the imported catalog", () => {
  const paper = normalizeRecord(record(), researcher, collection, pds);
  assert.equal(mergePublications([], [paper])[0].title, "New paper");
  assert.equal(paper.source, "atproto");
});

test("coauthors and versioned arXiv records merge into one publication", () => {
  const paper = normalizeRecord(record(), researcher, collection, pds);
  const imported = {...paper, source: "arxiv", arxivId: "2606.14083v1", researcherIds: ["coauthor"]};
  const merged = mergePublications([imported], [paper]);
  assert.equal(merged.length, 1);
  assert.deepEqual(merged[0].researcherIds, ["coauthor", "bryce-hackel"]);
  assert.equal(merged[0].source, "atproto");
});

test("a fresh coauthor record takes precedence over a cached duplicate in either order", () => {
  const fresh = normalizeRecord(record(), researcher, collection, pds);
  const stale = {...fresh, title: "Old title", researcherIds: ["coauthor"], stale: true};
  for (const copies of [[fresh, stale], [stale, fresh]]) {
    const [paper] = mergePublications([], copies);
    assert.equal(paper.title, fresh.title);
    assert.equal(paper.stale, false);
    assert.deepEqual(new Set(paper.researcherIds), new Set([researcher.id, "coauthor"]));
  }
});

test("a lab without a membership list cannot expose publications by old tags", () => {
  const paper = normalizeRecord(record({title: "Skill Tests", arxivId: undefined, doi: "10.1145/3770762.3772518", labIds: []}), researcher, collection, pds);
  assert.equal(filterPublications([paper], "lab", "ucsd-arc").length, 0);
  assert.equal(filterPublications([paper], "researcher", "bryce-hackel").length, 1);
});

test("unsafe links and malformed records are ignored", () => {
  assert.equal(safeURL("javascript:alert(1)"), null);
  assert.equal(safeURL("https://user:secret@example.com"), null);
  assert.equal(normalizeRecord(record({url: "javascript:alert(1)"}), researcher, collection, pds), null);
  assert.equal(normalizeRecord(record({publishedAt: "invalid"}), researcher, collection, pds), null);
  assert.equal(normalizeRecord(record({authors: [null]}), researcher, collection, pds), null);
  assert.equal(normalizeRecord({...record(), uri: "at://someone-else/collection/key"}, researcher, collection, pds), null);
});

test("the reader follows pagination and resolves the current PDS from a DID", async () => {
  const calls = [];
  const get = async url => {
    calls.push(url);
    if (url.startsWith("https://plc.directory/")) return {id: researcher.did, service: [{type: "AtprotoPersonalDataServer", serviceEndpoint: pds}]};
    if (url.includes("cursor=next")) return {records: [{...record({arxivId: "2606.99999"}), uri: `at://${researcher.did}/${collection}/paper-two`}]};
    return {records: [record()], cursor: "next"};
  };
  assert.equal((await readPublications(researcher, collection, get)).length, 2);
  assert.ok(calls[2].includes("cursor=next"));
});

test("a PDS outage rejects cleanly", async () => {
  await assert.rejects(readPublications(researcher, collection, async () => {throw new Error("offline");}), /offline/);
});

test("a failed later page keeps the last complete account snapshot", async () => {
  let failing = false;
  const get = async url => {
    if (url.startsWith("https://plc.directory/")) return {id: researcher.did, service: [{type: "AtprotoPersonalDataServer", serviceEndpoint: pds}]};
    if (!failing) return {records: [record()]};
    if (url.includes("cursor=next")) throw new Error("offline");
    return {records: [record({title: "Incomplete refresh"})], cursor: "next"};
  };
  const refresh = () => refreshPublications([researcher], collection, (account, nsid) => readPublications(account, nsid, get));
  const fresh = await refresh();
  assert.equal(fresh.failures, 0);
  failing = true;
  const fallback = await refresh();
  assert.equal(fallback.failures, 1);
  assert.deepEqual(fallback.papers, [{...fresh.papers[0], stale: true}]);
});

test("the reader rejects a mismatched DID document", async () => {
  await assert.rejects(readPublications(researcher, collection, async () => ({id: "did:plc:someoneelse"})), /identity mismatch/);
});

test("lab feed follows membership, ignores old tags, and merges coauthor duplicates", () => {
  const papers = [
    {doi: "10.1234/shared", publishedAt: "2024-01-01", researcherIds: ["one"], labIds: []},
    {doi: "10.1234/shared", publishedAt: "2024-01-01", researcherIds: ["two"], labIds: []},
    {doi: "10.1234/outside", publishedAt: "2024-01-01", researcherIds: ["outside"], labIds: ["lab"]},
  ];
  assert.equal(mergePublications([], filterPublications(papers, "lab", "lab", ["one", "two"])).length, 1);
  assert.equal(filterPublications(papers, "lab", "lab", []).length, 0);
  assert.equal(filterPublications(papers, "lab", "lab", ["two"])[0].researcherIds[0], "two");
});

test("lab feed includes only publications strictly after a member's join month and year", () => {
  assert.equal(publicationMonth("2024-09-15T00:00:00Z"), "2024-09");
  const papers = [
    {doi: "10.1234/before", publishedAt: "2024-08-31T23:59:59Z", researcherIds: ["alice"], labIds: []},
    {doi: "10.1234/same-month", publishedAt: "2024-09-20T00:00:00Z", researcherIds: ["alice"], labIds: []},
    {doi: "10.1234/after", publishedAt: "2024-10-01T00:00:00Z", researcherIds: ["alice"], labIds: []},
    {doi: "10.1234/coauthored", publishedAt: "2024-05-01T00:00:00Z", researcherIds: ["alice"], labIds: []},
    {doi: "10.1234/coauthored", publishedAt: "2024-05-01T00:00:00Z", researcherIds: ["bob"], labIds: []},
    {doi: "10.1234/legacy", publishedAt: "2020-01-01T00:00:00Z", researcherIds: ["legacy"], labIds: []},
  ];
  const joinDates = {alice: "2024-09", bob: "2024-01"};
  const filtered = filterPublications(papers, "lab", "lab", ["alice", "bob", "legacy"], joinDates);
  const merged = mergePublications([], filtered);
  assert.deepEqual(merged.map(paper => paper.doi), ["10.1234/after", "10.1234/coauthored", "10.1234/legacy"]);
  // Personal researcher profile still shows all of Alice's papers.
  assert.equal(filterPublications(papers, "researcher", "alice", ["alice", "bob", "legacy"], joinDates).length, 4);
});

test("LaTeX links in an arXiv abstract become links", () => {
  const abstract = "will be fully open-sourced at \\href{https://ucsdarclab.github.io/n2d-glove/}{this https URL}.";
  assert.deepEqual(abstractParts(abstract), [
    "will be fully open-sourced at ",
    {text: "this https URL", url: "https://ucsdarclab.github.io/n2d-glove/"},
    ".",
  ]);
  assert.deepEqual(abstractParts("Code: \\url{https://example.com/a\\_b\\#c} and more"), [
    "Code: ", {text: "https://example.com/a_b#c", url: "https://example.com/a_b#c"}, " and more",
  ]);
});

test("abstract links that are not public HTTPS stay as plain text", () => {
  assert.deepEqual(abstractParts("See \\href{http://example.com}{this http URL}."), ["See ", "http://example.com", "."]);
  assert.deepEqual(abstractParts("\\href{javascript:alert(1)}{click}"), ["javascript:alert(1)"]);
  assert.deepEqual(abstractParts("No links here."), ["No links here."]);
});
