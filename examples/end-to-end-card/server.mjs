// Serves the built dist/ folder on 127.0.0.1 for local browsing and browser tests.
import { realpathSync } from 'node:fs'
import { readFile } from "node:fs/promises"
import { createServer } from "node:http"

const TYPES = {
  html: "text/html; charset=utf-8",
  js: "text/javascript; charset=utf-8",
  css: "text/css; charset=utf-8",
  svg: "image/svg+xml",
  woff2: "font/woff2",
  json: "application/json",
}

export async function serve({ port = 0, root = new URL("dist/", import.meta.url) } = {}) {
  const server = createServer(async (request, response) => {
    const { pathname } = new URL(request.url ?? "/", "http://127.0.0.1")
    if (pathname === "/favicon.ico") {
      response.writeHead(204).end()
      return
    }
    const name = pathname === "/" ? "index.html" : pathname.slice(1)
    if (!/^[\w.-]+(\/[\w.-]+)*$/.test(name)) {
      response.writeHead(404).end()
      return
    }
    const body = await readFile(new URL(name, root)).catch(() => undefined)
    if (!body) {
      response.writeHead(404).end()
      return
    }
    const ext = name.split(".").at(-1) ?? ""
    response.writeHead(200, { "content-type": TYPES[ext] ?? "application/octet-stream", "cache-control": "no-cache" }).end(body)
  })

  await new Promise((resolve, reject) => server.once("error", reject).listen(port, "127.0.0.1", resolve))
  const address = server.address()
  return {
    url: `http://127.0.0.1:${address.port}/`,
    close() {
      server.closeAllConnections()
      server.close()
    },
  }
}

if (realpathSync(process.argv[1] || '.') === import.meta.filename) {
  const { url } = await serve({ port: 5185 })
  console.log(`Open ${url}`)
}
