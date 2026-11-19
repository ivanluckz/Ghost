// Each profile has its own sidebar chats (electron/chats.js profileChatsDir); the old shared chats go to the default profile, once.
//   node test/profile-chats.js
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { ChatStore, profileChatsDir } from "../electron/chats.js";

const base = fs.mkdtempSync(path.join(os.tmpdir(), "gp-pchats-"));
const shared = path.join(base, "ghost-prime-agent");
fs.mkdirSync(path.join(shared, "chats"), { recursive: true });
fs.writeFileSync(path.join(shared, "chats", "old1.json"), JSON.stringify({ id: "old1", title: "From before", created: 1, updated: 1, events: [{ type: "user", text: "hi" }] }));
const work = path.join(base, "Profiles", "pwork");

const personal = new ChatStore(profileChatsDir(base, { isDefault: true, sharedDir: shared }));
assert.deepEqual(personal.list().map((c) => c.id), ["old1"], "the default profile keeps the chats from before");
assert.ok(!fs.existsSync(path.join(shared, "chats")), "the shared folder no longer holds them");

const workStore = new ChatStore(profileChatsDir(work, { isDefault: false, sharedDir: shared }));
assert.deepEqual(workStore.list(), [], "another profile starts with no chats");
workStore.record({ type: "user", text: "work question" }); workStore.save(true);
assert.equal(workStore.list().length, 1);
assert.deepEqual(new ChatStore(profileChatsDir(base, { isDefault: true, sharedDir: shared })).list().map((c) => c.id), ["old1"], "…and its chats don't show in the default profile");
assert.equal(new ChatStore(profileChatsDir(work, { sharedDir: shared })).list().length, 1, "…but stay in its own");
fs.rmSync(base, { recursive: true, force: true });
console.log("profile-chats: all checks passed");
