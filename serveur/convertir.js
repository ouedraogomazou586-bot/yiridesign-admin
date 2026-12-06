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


// Excel : les feuilles larges ne doivent pas être coupées en plusieurs pages ; on règle « ajuster à la largeur d'une page » dans chaque feuille (python3 est présent sur Ubuntu)
const AJUSTER = String.raw`
import sys, zipfile, re
src, dst = sys.argv[1], sys.argv[2]
strip = len(sys.argv) > 3
zi = zipfile.ZipFile(src); zo = zipfile.ZipFile(dst, "w", zipfile.ZIP_DEFLATED)
PS = '<pageSetup paperSize="9" fitToWidth="1" fitToHeight="0" orientation="landscape"/>'
for it in zi.infolist():
    data = zi.read(it.filename)
    if re.match(r"xl/worksheets/[^/]+\.xml$", it.filename):
        x = data.decode("utf-8")
        if "fitToPage" not in x:
            if re.search(r"<sheetPr\b[^>]*/>", x): x = re.sub(r"<sheetPr\b([^>]*?)/>", r'<sheetPr\1><pageSetUpPr fitToPage="1"/></sheetPr>', x, 1)
            elif "<pageSetUpPr" in x: x = x.replace("<pageSetUpPr", '<pageSetUpPr fitToPage="1"', 1)
            elif re.search(r"<sheetPr\b[^>]*>", x): x = re.sub(r"(<sheetPr\b[^>]*>)", r'\1<pageSetUpPr fitToPage="1"/>', x, 1)
            else: x = re.sub(r"(<worksheet\b[^>]*>)", r'\1<sheetPr><pageSetUpPr fitToPage="1"/></sheetPr>', x, 1)
        x = re.sub(r"<pageSetup\b[^>]*/>", "", x)
        if strip: x = re.sub(r"<headerFooter\b[^>]*/>|<headerFooter\b.*?</headerFooter>", "", x, flags=re.S)
        if "<pageMargins" in x: x = re.sub(r"(<pageMargins\b[^>]*/>)", lambda m: m.group(1) + PS, x, 1)
        else:
            pm = '<pageMargins left="0.5" right="0.5" top="0.6" bottom="0.6" header="0.3" footer="0.3"/>' + PS
            m = re.search(r"<(headerFooter|rowBreaks|colBreaks|drawing|legacyDrawing|tableParts|extLst)\b", x)
            x = x[:m.start()] + pm + x[m.start():] if m else x.replace("</worksheet>", pm + "</worksheet>")
        data = x.encode("utf-8")
    zo.writestr(it, data)
zo.close()
`;
async function ajusterXlsx(src, sansEntete) { const dst = src + ".fit.xlsx"; try { await new Promise((res, rej) => execFile("python3", ["-I", "-c", AJUSTER, src, dst, ...(sansEntete ? ["strip"] : [])], { timeout: 20000 }, (e) => e ? rej(e) : res())); fs.renameSync(dst, src); } catch (_) { try { fs.unlinkSync(dst); } catch (__) {} } }

async function enPdf(buf, ext, ms) {
  ext = String(ext || "").toLowerCase().replace(/^\./, "");
  if (!EXT.includes(ext)) throw new Error("format_non_gere");
  if (!Buffer.isBuffer(buf) || buf.length < (ext === "txt" || ext === "csv" ? 2 : 100) || !typeOk(ext, buf)) throw new Error("fichier_invalide");
  const id = crypto.randomBytes(8).toString("hex"), dir = path.join(TMP, "yiri-pdf-" + id), prof = path.join(TMP, "yiri-lo-" + id);
  fs.mkdirSync(dir, { recursive: true });
  try {
    const src = path.join(dir, "document." + ext);
    fs.writeFileSync(src, buf);
    const base = ["-env:UserInstallation=file://" + prof, "--headless", "--norestore", "--nolockcheck", "--nodefault", "--nologo"];
    let from = src;
    if (["csv", "xls", "ods"].includes(ext)) { // tableurs : d'abord en .xlsx (séparateur et accents bien lus), pour pouvoir ajuster la largeur de page
      let inf = [];
      if (ext === "csv") { const t = buf.slice(0, 4000).toString("utf8").split("\n")[0] || "", n = (c) => t.split(c).length - 1, sep = n("\t") > n(";") && n("\t") > n(",") ? "9" : n(";") > n(",") ? "59" : "44"; inf = ["--infilter=CSV:" + sep + ",34,76,1,,0,false,true,false,false"]; }
      const conv = path.join(dir, "conv"); fs.mkdirSync(conv, { recursive: true });
      try { await run([...base, ...inf, "--convert-to", "xlsx", "--outdir", conv, src], ms || 90000, {}); const x = path.join(conv, "document.xlsx"); if (fs.existsSync(x) && fs.statSync(x).size > 100) { from = path.join(dir, "tableur.xlsx"); fs.renameSync(x, from); } } catch (_) {}
    }
    if (from.endsWith(".xlsx")) await ajusterXlsx(from, from !== src && from.endsWith("tableur.xlsx"));
    await run([...base, "--convert-to", "pdf", "--outdir", dir, from], ms || 90000, {});
    const out = path.join(dir, path.basename(from).replace(/\.[^.]+$/, "") + ".pdf");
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
