// Two pages for the end-to-end run to capture.
//
// Served over HTTP on the loopback interface rather than opened from disk,
// because the thing under test is keyed on a URL: `normalizeUrl` refuses any
// scheme that is not http(s), so a `file://` page cannot be saved, found again
// or deduplicated, and the ✓ badge would never appear on it. This is the test
// browser reaching its own fixture — Recall itself still makes no request of
// any kind.
import { createServer } from "node:http";

const PORT = Number(process.env.RECALL_FIXTURE_PORT ?? 5473);

const pages = {
  "/shadow-dom": {
    title: "Shadow DOM and how to pierce it",
    description: "Why a selector stops at a shadow boundary, and what to do about it.",
    body: "A shadow root hides its children from document.querySelector, which is the whole point of it.",
  },
  "/postgres-rows": {
    title: "Counting rows in Postgres",
    description: "Why count(*) is slower than you expect on a large table.",
    body: "An exact count has to visit every visible row, so it costs what a sequential scan costs.",
  },
};

const html = ({ title, description, body }) => `<!doctype html>
<html lang="en">
  <head>
    <meta charset="utf-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1" />
    <meta name="description" content="${description}" />
    <title>${title}</title>
  </head>
  <body>
    <h1>${title}</h1>
    <p>${body}</p>
  </body>
</html>
`;

createServer((request, response) => {
  const { pathname } = new URL(request.url, "http://127.0.0.1");
  const page = pages[pathname];

  if (!page) {
    response.writeHead(404, { "content-type": "text/plain; charset=utf-8" });
    response.end("Not a fixture page.");
    return;
  }

  response.writeHead(200, { "content-type": "text/html; charset=utf-8" });
  response.end(html(page));
}).listen(PORT, "127.0.0.1", () => {
  // Playwright's `webServer` waits for this port to accept connections.
  console.log(`Fixture pages on http://127.0.0.1:${PORT}`);
});
