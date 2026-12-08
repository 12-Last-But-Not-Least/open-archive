"""Loopback-only MVP test server. Never imported by the production application.

Real routes, cookies, CSRF, SQLite and publication writes; only upstream OAuth,
search and PDS are simulated. Each invocation uses a disposable database.
"""
import importlib
import subprocess
import sys
from html import escape
from pathlib import Path
from tempfile import TemporaryDirectory
from urllib.parse import urlencode

ROOT = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(ROOT))

import httpx
import uvicorn
from fastapi import FastAPI
from fastapi.responses import HTMLResponse
from tests.support import DID, OTHER, FakeOAuth, PAPER

backend = importlib.import_module("backend.app")
ORIGIN = "http://127.0.0.1:8001"
network = {"requests": [], "records": {}, "revoked": []}
network["accounts"] = {"bhackel.bsky.social": DID, "member.bsky.social": OTHER,
                       "papertrail-desktop.test": "did:plc:" + "b" * 24,
                       "papertrail-mobile.test": "did:plc:" + "c" * 24}
paper = {**PAPER, "title": "Shared lab research", "authors": ["Lab Member"]}


class OAuth(FakeOAuth):
    async def start_bluesky_authorization(self):
        _, state = await super().start_bluesky_authorization()
        return ORIGIN + "/__test__/bluesky?" + urlencode({"state": state}), state


class Search:
    async def search_all(self, query):
        return [paper]


async def no_results(*args, **kwargs):
    return []


async def papertrail_page(session, cursor):
    if session.handle.startswith("papertrail-"):
        return [{**PAPER, "id": "doi:10.1234/popup", "doi": "10.1234/popup",
                 "arxivId": "", "source": "papertrail", "title": "PaperTrail sign-in sample"}], None, 0
    return [], None, 0


async def institution_suggestions(query):
    if query == "UC San D":
        return ["University of California San Diego"]
    if query == "Example Univ":
        return ["Example University"]
    if query == "Updated University":
        raise httpx.ConnectError("Test service outage")
    return []


if __name__ == "__main__":
    subprocess.run([sys.executable, "scripts/build.py", "--with-account"], cwd=ROOT, check=True)
    backend.search_crossref = backend.search_openalex = backend.search_datacite = no_results
    backend.search_institutions = institution_suggestions
    backend.read_papertrail_page = papertrail_page
    with TemporaryDirectory(prefix="open-archive-mvp-") as directory:
        app = FastAPI()

        @app.get("/__test__/records")
        async def records(repo: str):
            return {"records": network["records"].get(repo, [])}

        @app.get("/__test__/bluesky", response_class=HTMLResponse)
        async def bluesky(state: str):
            options = "".join(f"<option>{escape(handle)}</option>" for handle in network["accounts"])
            return f"""<!doctype html><title>Test Bluesky sign-in</title>
            <form action="/auth/callback">
              <input type="hidden" name="state" value="{escape(state, quote=True)}">
              <input type="hidden" name="iss" value="https://bsky.social">
              <label>Bluesky account <select name="code">{options}</select></label>
              <button type="submit">Authorize</button>
            </form>"""

        app.mount("/", backend.create_app(directory=directory, origin=ORIGIN,
            oauth_factory=lambda *args: OAuth(*args, network), searcher=Search()))
        uvicorn.run(app, host="127.0.0.1", port=8001, access_log=False)
