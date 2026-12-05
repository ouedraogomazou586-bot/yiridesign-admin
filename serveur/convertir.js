// ===== Word / Excel / PowerPoint → PDF avec LibreOffice (sur ton serveur) =====
"use strict";
const { execFile } = require("child_process");
const fs = require("fs");
const os = require("os");
const path = require("path");
const crypto = require("crypto");

const SOFFICE = process.env.SOFFICE || "soffice";
const TMP = process.env.SCAN_TMP || os.tmpdir();
const EXT = ["docx", "doc", "odt", "rtf", "txt", "xlsx", "xls", "ods", "csv", "pptx", "ppt", "odp"];
const MAGIC = { // signature des fichiers : on refuse tout ce qui n'est pas un vrai document
  zip: (b) => b.length > 4 && b[0] === 0x50 && b[1] === 0x4b, ole: (b) => b.length > 8 && b[0] === 0xd0 && b[1] === 0xcf && b[2] === 0x11 && b[3] === 0xe0,
  rtf: (b) => b.slice(0, 5).toString("latin1") === "{\\rtf",
};
function typeOk(ext, b) {
  if (["docx", "xlsx", "pptx", "odt", "ods", "odp"].includes(ext)) return MAGIC.zip(b);
  if (["doc", "xls", "ppt"].includes(ext)) return MAGIC.ole(b);
  if (ext === "rtf") return MAGIC.rtf(b);
  return !b.slice(0, 4096).includes(0);                                  // txt, csv : du texte, pas du binaire
}
function run(args, ms, env) {
  return new Promise((res, rej) => execFile(SOFFICE, args, { timeout: ms, maxBuffer: 4 * 1024 * 1024, env: { ...process.env, ...env, HOME: TMP } }, (e, so, se) => e ? rej(new Error(e.killed ? "delai" : "echec")) : res(so)));
}

async function enPdf(buf, ext, ms) {
  ext = String(ext || "").toLowerCase().replace(/^\./, "");
  if (!EXT.includes(ext)) throw new Error("format_non_gere");
  if (!Buffer.isBuffer(buf) || buf.length < 100 || !typeOk(ext, buf)) throw new Error("fichier_invalide");
  const id = crypto.randomBytes(8).toString("hex"), dir = path.join(TMP, "yiri-pdf-" + id), prof = path.join(TMP, "yiri-lo-" + id);
  fs.mkdirSync(dir, { recursive: true });
  try {
    const src = path.join(dir, "document." + ext);
    fs.writeFileSync(src, buf);
    await run(["-env:UserInstallation=file://" + prof, "--headless", "--norestore", "--nolockcheck", "--nodefault", "--nologo", "--convert-to", "pdf", "--outdir", dir, src], ms || 90000, {});
    const out = path.join(dir, "document.pdf");
    if (!fs.existsSync(out)) throw new Error("echec");
    const pdf = fs.readFileSync(out);
    if (pdf.length < 200 || pdf.slice(0, 4).toString("latin1") !== "%PDF") throw new Error("echec");
    return pdf;
  } finally {
    fs.rm(dir, { recursive: true, force: true }, () => {}); fs.rm(prof, { recursive: true, force: true }, () => {});
  }
}
async function sante() { return new Promise((res) => execFile(SOFFICE, ["--version"], { timeout: 15000 }, (e) => res(!e))); }
module.exports = { enPdf, sante, EXT };
