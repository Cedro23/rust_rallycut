// Fetches the two libraries that let RallyCut use the graphics card, for the Windows
// app: ONNX Runtime and DirectML, both from Microsoft. They come from the official
// Python package, and only exactly these files are accepted.
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { inflateRawSync } from "node:zlib";

const URL = "https://files.pythonhosted.org/packages/60/53/2bd2696fac19cf8ca55496a0bcfe431f3aff9579eabbb0e231dc238acf6f/onnxruntime_directml-1.24.4-cp313-cp313-win_amd64.whl";
const SHA = "2f1031cb2281e5b27cca9efe0b9399317c7286e4d226f7a79d4ab79bbd94d19e";
const FILES = {
  "onnxruntime/capi/onnxruntime.dll": "onnxruntime.dll",
  "onnxruntime/capi/DirectML.dll": "DirectML.dll",
  "onnxruntime/LICENSE": "ONNX Runtime license.txt",
  "onnxruntime/ThirdPartyNotices.txt": "ONNX Runtime notices.txt",
};
const folder = new globalThis.URL("../src-tauri/graphics/", import.meta.url);
const stamp = new globalThis.URL("version.txt", folder);

if (process.platform !== "win32" && !process.argv.includes("--force")) process.exit(0);
if (existsSync(stamp) && readFileSync(stamp, "utf8") === SHA && Object.values(FILES).every((f) => existsSync(new globalThis.URL(encodeURIComponent(f), folder)))) process.exit(0);

console.log("Fetching the libraries for the graphics card…");
const answer = await fetch(URL);
if (!answer.ok) throw new Error(`Download failed: ${answer.status}`);
const zip = Buffer.from(await answer.arrayBuffer());
const sha = createHash("sha256").update(zip).digest("hex");
if (sha !== SHA) throw new Error(`Unexpected file: ${sha}`);

mkdirSync(folder, { recursive: true });
// The list of files is at the end of the archive.
const end = zip.lastIndexOf(Buffer.from([0x50, 0x4b, 5, 6]));
let at = zip.readUInt32LE(end + 16);
let found = 0;
for (let i = zip.readUInt16LE(end + 10); i > 0; i--) {
  const [method, size, name, extra, comment, start] = [zip.readUInt16LE(at + 10), zip.readUInt32LE(at + 20), zip.readUInt16LE(at + 28), zip.readUInt16LE(at + 30), zip.readUInt16LE(at + 32), zip.readUInt32LE(at + 42)];
  const file = FILES[zip.toString("utf8", at + 46, at + 46 + name)];
  if (file) {
    const data = start + 30 + zip.readUInt16LE(start + 26) + zip.readUInt16LE(start + 28);
    const packed = zip.subarray(data, data + size);
    writeFileSync(new globalThis.URL(encodeURIComponent(file), folder), method === 8 ? inflateRawSync(packed) : packed);
    found++;
  }
  at += 46 + name + extra + comment;
}
if (found !== Object.keys(FILES).length) throw new Error("Some files are missing in the package.");
writeFileSync(stamp, SHA);
