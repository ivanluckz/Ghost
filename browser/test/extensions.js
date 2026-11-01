// Checks the extension installer's file handling without Electron: .crx (v2 and v3) and .zip
// unpacking, keeping Chrome's extension id, Web Store addresses, and refusing archives that
// try to write outside their folder.
import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import zlib from "node:zlib";
import { crxToZip, unzip, storeId, crxPublicKey, idForKey } from "../electron/extensions.js";

// A minimal zip writer (deflated entries) for the fixtures.
function makeZip(files) {
  const locals = [], centrals = [];
  let offset = 0;
  for (const [name, content] of Object.entries(files)) {
    const data = Buffer.from(content);
    const comp = zlib.deflateRawSync(data);
    const n = Buffer.from(name);
    const lh = Buffer.alloc(30);
    lh.writeUInt32LE(0x04034b50, 0); lh.writeUInt16LE(20, 4); lh.writeUInt16LE(8, 8);
    lh.writeUInt32LE(comp.length, 18); lh.writeUInt32LE(data.length, 22); lh.writeUInt16LE(n.length, 26);
    const ch = Buffer.alloc(46);
    ch.writeUInt32LE(0x02014b50, 0); ch.writeUInt16LE(20, 4); ch.writeUInt16LE(20, 6); ch.writeUInt16LE(8, 10);
    ch.writeUInt32LE(comp.length, 20); ch.writeUInt32LE(data.length, 24); ch.writeUInt16LE(n.length, 28); ch.writeUInt32LE(offset, 42);
    locals.push(lh, n, comp);
    centrals.push(ch, n);
    offset += lh.length + n.length + comp.length;
  }
  const cd = Buffer.concat(centrals);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0); end.writeUInt16LE(Object.keys(files).length, 8); end.writeUInt16LE(Object.keys(files).length, 10);
  end.writeUInt32LE(cd.length, 12); end.writeUInt32LE(offset, 16);
  return Buffer.concat([...locals, cd, end]);
}

const varint = (n) => { const out = []; do { let b = n & 0x7f; n >>>= 7; if (n) b |= 0x80; out.push(b); } while (n); return Buffer.from(out); };
const field = (num, bytes) => Buffer.concat([varint((num << 3) | 2), varint(bytes.length), bytes]);

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "gp-ext-"));
const manifest = JSON.stringify({ manifest_version: 3, name: "__MSG_name__", version: "1.2.3", default_locale: "en", action: { default_popup: "popup.html" } });
const zip = makeZip({ "manifest.json": manifest, "popup.html": "<p>hi</p>", "_locales/en/messages.json": '{"name":{"message":"Test Ext"}}', "_metadata/verified_contents.json": "[]" });

// A plain zip passes through; it unpacks with its folders.
assert.equal(crxToZip(zip), zip);
unzip(zip, path.join(tmp, "a"));
assert.equal(fs.readFileSync(path.join(tmp, "a/popup.html"), "utf8"), "<p>hi</p>");
assert.ok(fs.existsSync(path.join(tmp, "a/_locales/en/messages.json")));

// CRX3: the zip after the header, and the key whose id matches.
const { publicKey } = crypto.generateKeyPairSync("rsa", { modulusLength: 2048 });
const der = publicKey.export({ type: "spki", format: "der" });
const other = crypto.generateKeyPairSync("rsa", { modulusLength: 2048 }).publicKey.export({ type: "spki", format: "der" });
const header = Buffer.concat([field(2, Buffer.concat([field(1, other), field(2, Buffer.from("sig"))])), field(2, Buffer.concat([field(1, der), field(2, Buffer.from("sig"))]))]);
const pre = Buffer.alloc(12);
pre.write("Cr24", 0, "latin1"); pre.writeUInt32LE(3, 4); pre.writeUInt32LE(header.length, 8);
const crx3 = Buffer.concat([pre, header, zip]);
assert.deepEqual(crxToZip(crx3), zip);
const id = idForKey(der);
assert.match(id, /^[a-p]{32}$/);
assert.equal(crxPublicKey(crx3, id), der.toString("base64"), "picks the key for the store id");
assert.equal(crxPublicKey(crx3, idForKey(other)), other.toString("base64"));
assert.equal(crxPublicKey(crx3, "a".repeat(32)), null);

// CRX2: key and signature lengths, then the zip.
const pre2 = Buffer.alloc(16);
pre2.write("Cr24", 0, "latin1"); pre2.writeUInt32LE(2, 4); pre2.writeUInt32LE(der.length, 8); pre2.writeUInt32LE(3, 12);
const crx2 = Buffer.concat([pre2, der, Buffer.from("sig"), zip]);
assert.deepEqual(crxToZip(crx2), zip);
assert.equal(crxPublicKey(crx2), der.toString("base64"));

assert.throws(() => crxToZip(Buffer.from("not an extension at all")), /isn't a \.crx or \.zip/);

// Zip slip: an entry that climbs out of the folder is refused.
assert.throws(() => unzip(makeZip({ "../evil.txt": "x" }), path.join(tmp, "b")), /outside its folder/);
assert.ok(!fs.existsSync(path.join(tmp, "evil.txt")));

// Web Store addresses and ids.
const ub = "cjpalhdlnbpafiamejdnhcphjbkeiagm";
assert.equal(storeId(ub), ub);
assert.equal(storeId(`https://chromewebstore.google.com/detail/ublock-origin/${ub}`), ub);
assert.equal(storeId(`https://chromewebstore.google.com/detail/${ub}?hl=en`), ub);
assert.equal(storeId(`https://chrome.google.com/webstore/detail/ublock-origin/${ub}`), ub);
assert.equal(storeId(`https://evil.example/detail/${ub}`), null);
assert.equal(storeId("https://chromewebstore.google.com/"), null);

fs.rmSync(tmp, { recursive: true, force: true });
console.log("extensions: all checks passed");
