const form = document.querySelector("#controls");
const preview = document.querySelector("#preview");
const result = document.querySelector("#result");
let activeRun = 0;

form.addEventListener("submit", event => {
  event.preventDefault();

  const count = Number(document.querySelector("#count").value);
  const page = document.querySelector("#page").value;
  const run = ++activeRun;
  result.textContent = `Loading ${count.toLocaleString()} synthetic papers…`;

  preview.srcdoc = `
    <!doctype html>
    <html lang="en">
    <head>
      <meta charset="utf-8">
      <link rel="stylesheet" href="/web/style.css">
    </head>
    <body
      data-page="${page}"
      data-root="/"
      data-id="test-lab"
      data-api-root=""
    >
      <section class="profile">
        <h1>Test Lab</h1>
        <p class="institution"></p>
        <p id="lab-about"></p>
        <p id="lab-contact"></p>
      </section>
      <h2 id="members-heading"></h2>
      <div id="lab-members"></div>
      <h2>Publications</h2>
      <button id="refresh" type="button">Refresh</button>
      <p id="sync-status" role="status"></p>
      <form id="publication-search" hidden>
      <label for="publication-query">Search publications</label>
      <input
          id="publication-query"
          type="search"
          placeholder="Title, author, or DOI"
      >
      <button type="submit">Search</button>
      </form>
      <div id="publication-list" aria-live="polite"></div>
      <div id="publication-pagination" hidden>
      <p id="publication-count" role="status"></p>
      <button id="publication-previous" type="button">Previous</button>
      <button id="publication-next" type="button">Next</button>
      </div>
      <script type="module">
        (${runPreview.toString()})(${count}, ${run});
      </script>
    </body>
    </html>
  `;
});

window.addEventListener("message", event => {
  if (event.source !== preview.contentWindow) return;
  const data = event.data;
  if (data?.type !== "publication-load-result" || data.run !== activeRun) return;

  result.textContent = data.error
    ? `Test failed: ${data.error}`
    : `${data.count.toLocaleString()} papers displayed. ` +
      `${data.requests} simulated record requests. ` +
      `Time: ${data.ms.toFixed(0)} ms.`;
});

async function runPreview(count, run) {
  const started = performance.now();
  const collection = "io.github.12-last-but-not-least.publication";
  const did = "did:plc:aaaaaaaaaaaaaaaaaaaaaaaa";
  const researcher = {
    id: "test-author",
    name: "Test Author",
    did,
    handle: "test.bsky.social",
  };
  const config = {
    collection,
    researchers: [researcher],
    labs: [{
      id: "test-lab",
      name: "Test Lab",
      institution: "Test University",
      about: "Synthetic publication load test",
      members: ["test-author"],
    }],
  };
  let requests = 0;

  Object.defineProperty(window, "localStorage", {
    value: {getItem: () => null, setItem: () => {}},
  });

  window.fetch = async input => {
    const url = new URL(input, document.baseURI)
    let data;

    if (url.pathname === "/data/site.json") {
      data = config;
    } else if (url.hostname === "plc.directory") {
      data = {
        id: did,
        service: [{
          type: "AtprotoPersonalDataServer",
          serviceEndpoint: "https://synthetic.example",
        }],
      };
    } else if (
      url.hostname === "synthetic.example" &&
      url.pathname === "/xrpc/com.atproto.repo.listRecords"
    ) {
      requests++;
      const offset = Number(url.searchParams.get("cursor") || 0);
      const end = Math.min(offset + 100, count);
      const records = [];

      for (let i = offset; i < end; i++) {
        records.push({
          uri: `at://${did}/${collection}/paper-${i}`,
          value: {
            $type: collection,
            title: `Synthetic Computer Science paper ${i}`,
            authors: ["Test Author", `Coauthor ${i % 20}`],
            publishedAt: new Date(Date.UTC(2020 + i % 7, i % 12, 1))
              .toISOString(),
            doi: `10.99999/test-${i}`,
            url: `https://example.org/papers/${i}`,
            abstract: `Synthetic abstract for paper ${i}. `.repeat(10),
          },
        });
      }

      data = {records};
      if (end < count) data.cursor = String(end);
    } else {
      throw new Error("Unexpected test request: " + url.href);
    }

    return {ok: true, status: 200, json: async () => data};
  };

  const report = data => parent.postMessage({
    type: "publication-load-result", run, ...data,
  }, new URL(document.baseURI).origin);

  const target = document.querySelector("#publication-list");
  const observer = new MutationObserver(() => {
    observer.disconnect();

    requestAnimationFrame(() => requestAnimationFrame(() => {
      const error = document.querySelector("#sync-status").textContent;
      if (!target.children.length || target.children[0].tagName !== "ARTICLE") {
        report({error: error || "No publications rendered."});
        return;
      }

      report({count: target.querySelectorAll("article.publication").length, requests, ms: performance.now() - started});
    }));
  });
  observer.observe(target, {childList: true});

  try {
    await import("/web/app.js");
  } catch (error) {
    observer.disconnect();
    report({error: error.message});
  }
}