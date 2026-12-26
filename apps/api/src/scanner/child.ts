// One scan: started by server.ts as a fresh process for every connection.
// Reads the request line and the archive from standard input, writes the
// result lines to standard output and exits. It holds no secret, reads no
// file and opens no connection. JavaScript and TypeScript sources go to a
// parser process of its own (parsing.ts).
import { once } from "node:events";
import { ScanError } from "./errors.js";
import { Linker, linkDeadline } from "./link.js";
import { type FileParser, createFileParser } from "./parsing.js";
import { MAX_REQUEST_LINE_BYTES, encodeLinks, encodeMessage, parseRequest } from "./protocol.js";
import { scanArchive } from "./scan.js";

async function write(line: string): Promise<void> {
  if (!process.stdout.write(line)) {
    await once(process.stdout, "drain");
  }
}

let parser: FileParser | undefined;

async function main(): Promise<void> {
  const input = process.stdin[Symbol.asyncIterator]() as AsyncIterator<Buffer>;
  let head = Buffer.alloc(0);
  let newline = -1;

  while (newline === -1) {
    const next = await input.next();

    if (next.done || head.length > MAX_REQUEST_LINE_BYTES) {
      throw new ScanError("SCANNER_BAD_REQUEST");
    }

    head = Buffer.concat([head, next.value]);
    newline = head.indexOf(10);
  }

  const request =
    newline <= MAX_REQUEST_LINE_BYTES ? parseRequest(head.toString("utf8", 0, newline)) : undefined;

  if (request === undefined) {
    throw new ScanError("SCANNER_BAD_REQUEST");
  }

  const rest = head.subarray(newline + 1);

  async function* archive(): AsyncGenerator<Buffer> {
    if (rest.length > 0) {
      yield rest;
    }

    for (let next = await input.next(); !next.done; next = await input.next()) {
      yield next.value;
    }
  }

  parser = createFileParser(request.limits);
  const linker = new Linker(request.limits);
  const result = await scanArchive(
    archive(),
    request,
    parser,
    async (file) => {
      await write(encodeMessage({ t: "file", file }));

      for (const symbol of file.symbols) {
        await write(encodeMessage({ t: "symbol", symbol }));
      }
    },
    linker,
  );
  // Its memory is needed now.
  parser.close();
  const deadline = linkDeadline(performance.now(), request.limits.maxResolveMs);
  const links = linker.link(() => performance.now() > deadline);

  for (const line of encodeLinks(links)) {
    await write(line);
  }

  const { packages, routes, relations } = links;
  await write(
    encodeMessage({
      t: "done",
      ...result,
      links: {
        packages: packages.length,
        routes: routes.length,
        relations: relations.length,
      },
    }),
  );
}

let finalLine = "";

try {
  await main();
} catch (error) {
  finalLine = encodeMessage({
    t: "error",
    code: error instanceof ScanError ? error.code : "SCANNER_FAILED",
  });
}

parser?.close();
// Exit even if the worker is still sending: the answer is complete.
process.stdout.write(finalLine, () => process.exit(0));
