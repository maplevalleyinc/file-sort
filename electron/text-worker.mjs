// Reads the text out of PDFs (the words ScanSnap recognised, or typed text) for "search inside PDFs".
// Runs in its own thread so the program stays quick while it works through a big folder.
import { parentPort } from "node:worker_threads";
import fs from "node:fs/promises";

const MAX_PAGES = 60, MAX_CHARS = 120000;
let pdfjs = null;

parentPort.on("message", async job => {
  try {
    pdfjs ??= await import("pdfjs-dist/legacy/build/pdf.mjs");
    const data = new Uint8Array(await fs.readFile(job.abs));
    const task = pdfjs.getDocument({ data, isEvalSupported: false, disableFontFace: true, useSystemFonts: false, verbosity: 0 });
    const doc = await task.promise;
    let text = "";
    const n = Math.min(doc.numPages, MAX_PAGES);
    for (let i = 1; i <= n && text.length < MAX_CHARS; i++) {
      const page = await doc.getPage(i);
      const tc = await page.getTextContent();
      text += tc.items.map(it => it.str || "").join(" ") + "\n";
      page.cleanup();
    }
    await task.destroy();
    parentPort.postMessage({ id: job.id, text: text.replace(/[ \t]+/g, " ").slice(0, MAX_CHARS) });
  } catch (e) {
    parentPort.postMessage({ id: job.id, text: "", error: String(e && e.message || e) });
  }
});
