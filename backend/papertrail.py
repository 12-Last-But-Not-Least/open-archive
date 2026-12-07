"""Read publication metadata from the signed-in researcher's public PaperTrail collection."""

import re
from datetime import datetime, timezone
from urllib.parse import quote, urlsplit

from .network import get_json
from .papers import metadata_paper, normalize_doi, paper_key

COLLECTION = "app.papertrail.paper"
SITE = "https://12-last-but-not-least.github.io/PaperTrail/"
PAGE_SIZE = 20  # Matches the maximum number of selections in one import.


def parse_record(item, did):
    prefix = f"at://{did}/{COLLECTION}/"
    uri = item["uri"]
    value = item["value"]
    if not uri.startswith(prefix) or value["$type"] != COLLECTION:
        raise ValueError("Unexpected publication identity")
    rkey = uri[len(prefix):]
    if not re.fullmatch(r"[a-zA-Z0-9._~:-]{1,512}", rkey) or rkey in {".", ".."}:
        raise ValueError("Invalid record key")
    if value["pdf"]["$type"] != "blob" or value["pdf"]["mimeType"] != "application/pdf":
        raise ValueError("Expected a published PDF")
    authors = value["authors"]
    if (not isinstance(authors, list) or not 1 <= len(authors) <= 50
            or not all(isinstance(a, str) and a.strip() and len(a) <= 300 for a in authors)
            or not isinstance(value["title"], str) or len(value["title"]) > 1000):
        raise ValueError("Invalid title or author list")
    source = f"{SITE}#/publications/{quote(did, safe='')}/{quote(rkey, safe='')}"
    doi = normalize_doi(value["doi"]) if value.get("doi") else ""
    if len(doi) > 300:
        raise ValueError("DOI exceeds the publication schema")
    url = value.get("url") or ""
    parsed = urlsplit(url)
    if (parsed.scheme != "https" or not parsed.hostname or parsed.username or parsed.password
            or "\\" in url or any(ord(c) < 33 for c in url) or len(url) > 2000):
        url = "https://doi.org/" + quote(doi, safe="/") if doi else source
    date = value.get("publicationDate")
    date_note = ""
    if not date:
        if type(value.get("year")) is int:
            date = f"{value['year']:04d}-01-01"
            date_note = "Only the year is known. The saved date uses January 1."
        else:
            uploaded = datetime.fromisoformat(value["createdAt"])
            if uploaded.tzinfo is None:
                raise ValueError("Missing upload timezone")
            date = uploaded.astimezone(timezone.utc).date().isoformat()
            date_note = "No publication date supplied. The saved date uses the PaperTrail upload date."
    paper = metadata_paper(value["title"], [a.strip() for a in authors], date, url, "papertrail", doi)
    if "arxivId" not in paper and (match := re.fullmatch(r"10\.48550/arxiv\.(\d{4}\.\d{4,5})(?:v\d+)?", doi)):
        paper["arxivId"] = match[1]
    paper["id"] = paper_key(paper)
    paper["papertrailUrl"] = source
    if date_note:
        paper["dateNote"] = date_note
    if isinstance(value.get("abstract"), str):
        paper["abstract"] = value["abstract"][:10000]
    return paper


async def read_page(session, cursor):
    params = {"repo": session.did, "collection": COLLECTION, "limit": PAGE_SIZE}
    if cursor:
        params["cursor"] = cursor
    page = await get_json(session.pds_url.rstrip("/") + "/xrpc/com.atproto.repo.listRecords", params=params)
    records, next_cursor = page["records"], page.get("cursor")
    if (not isinstance(records, list) or len(records) > PAGE_SIZE or
            (next_cursor and (not isinstance(next_cursor, str) or len(next_cursor) > 2048 or next_cursor == cursor))):
        raise ValueError("Invalid PaperTrail page")
    papers, skipped = {}, 0
    for item in records:
        try:
            paper = parse_record(item, session.did)
            papers.setdefault(paper["id"], paper)
        except (KeyError, TypeError, ValueError, AttributeError, OverflowError):
            skipped += 1
    return list(papers.values()), next_cursor or None, skipped
