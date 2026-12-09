import { createServer, type IncomingMessage, type Server } from "node:http";
import { readFile } from "node:fs/promises";
import { extname, join, normalize, sep } from "node:path";

const PUBLIC_DIR = join(import.meta.dirname, "../../public");
const TYPES: Record<string, string> = {
  ".css": "text/css",
  ".js": "text/javascript",
  ".svg": "image/svg+xml",
  ".woff2": "font/woff2",
};

/** A page or an answer that a test site serves itself, instead of a file of `public/`. */
export type Served = { type: string; body: string };

/**
 * The file in `public/` that a request path names, or null for a path that leaves the folder. The
 * page links its files under /v/<build>/ (assetPath); the files themselves sit in public/.
 */
export function publicFile(pathname: string): string | null {
  const file = normalize(join(PUBLIC_DIR, pathname.replace(/^\/v\/[^/]+/, "")));
  // With a trailing separator, a sibling folder such as public2 is outside.
  return file.startsWith(PUBLIC_DIR + sep) ? file : null;
}

/**
 * Serves the files of `public/` on a local port, and what `serve` returns for a path before that.
 * The layout checks load the real style sheets and scripts through it.
 */
export async function startSite(
  serve: (url: URL, request: IncomingMessage) => Promise<Served | null>,
): Promise<{ origin: string; stop: () => Promise<void> }> {
  const server: Server = createServer(async (request, response) => {
    const url = new URL(request.url ?? "/", "http://localhost");
    const served = await serve(url, request);
    if (served) {
      response.setHeader("content-type", served.type);
      response.end(served.body);
      return;
    }
    const file = publicFile(url.pathname);
    if (file === null) {
      response.statusCode = 403;
      response.end();
      return;
    }
    try {
      response.setHeader("content-type", TYPES[extname(file)] ?? "application/octet-stream");
      response.end(await readFile(file));
    } catch {
      response.statusCode = 404;
      response.end();
    }
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  const port = typeof address === "object" && address ? address.port : 0;
  return {
    origin: `http://127.0.0.1:${port}`,
    stop: () => new Promise((resolve) => server.close(() => resolve())),
  };
}
