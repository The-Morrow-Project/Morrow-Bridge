import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdir, mkdtemp, readFile, realpath, rm, symlink, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import {
  classifyWindowsPrivateAccess,
  hardenPrivateDirectory,
  hardenPrivateFile,
  privateDirectoryAccessAccepted,
  privateFileAccessAccepted,
  privateFilesAccessAccepted,
} from "../../packages/gateway-core/dist/private-file-access.js";
import { captureConfiguration } from "../shared/runtime.cjs";

const onWindows = process.platform === "win32";

// Real PowerShell and real access control lists: a question that names
// several paths gives each one the verdict it gets when asked alone.
test("a Windows question about several paths answers each as it would alone: private, shared, missing, and a link",
  { skip: onWindows ? false : "needs a Windows host" }, async (t) => {
    const root = await realpath(await mkdtemp(path.join(os.tmpdir(), "morrow-private-access-")));
    t.after(() => rm(root, { recursive: true, force: true }));
    const directory = path.join(root, "private");
    await mkdir(directory);
    assert.equal(hardenPrivateDirectory(directory), true, "the fixture folder is private");
    const privateFile = path.join(directory, "credential.secret");
    const sharedFile = path.join(directory, "shared.secret");
    const missing = path.join(directory, "missing.secret");
    const link = path.join(root, "linked");
    await writeFile(privateFile, "secret\n");
    await writeFile(sharedFile, "shared\n");
    // Everyone (S-1-1-0) may read the shared file.
    execFileSync("icacls", [sharedFile, "/grant", "*S-1-1-0:(R)"], { stdio: "ignore", windowsHide: true });
    await symlink(directory, link, "junction");

    const paths = [privateFile, sharedFile, missing, directory];
    const alone = paths.map((candidate) => classifyWindowsPrivateAccess([candidate])[0]);
    const together = classifyWindowsPrivateAccess(paths);
    assert.deepEqual(together, alone);
    assert.deepEqual(together, ["private", "additional_principal_access_allow", "unavailable", "private"]);

    assert.equal(privateFileAccessAccepted(privateFile, 0o100600), true);
    assert.equal(privateFileAccessAccepted(sharedFile, 0o100600), false);
    assert.equal(privateFileAccessAccepted(missing, 0o100600), false);
    assert.equal(privateFileAccessAccepted(path.join(link, "credential.secret"), 0o100600), false);
    assert.deepEqual(privateFilesAccessAccepted([
      { path: privateFile, mode: 0o100600 },
      { path: sharedFile, mode: 0o100600 },
      { path: missing, mode: 0o100600 },
    ]), [true, false, false]);
    assert.equal(privateDirectoryAccessAccepted(directory), true);
    assert.equal(privateDirectoryAccessAccepted(link), false);
  });

test("an assistant settings backup is restricted to the current user, SYSTEM, and Administrators",
  { skip: onWindows ? false : "needs a Windows host" }, async (t) => {
    const root = await realpath(await mkdtemp(path.join(os.tmpdir(), "morrow-private-backup-")));
    t.after(() => rm(root, { recursive: true, force: true }));
    const userData = path.join(root, "UserData");
    await mkdir(userData);
    const config = path.join(root, "config.toml");
    await writeFile(config, "model = \"gpt-6\"\n");
    const backups = path.join(userData, "Assistant settings backups");

    const snapshot = await captureConfiguration(config, backups, new Date("2026-09-22T10:11:12.345Z"), {
      platform: "win32",
      hardenPrivateDirectory,
      privateDirectoryAccessAccepted,
      hardenPrivateFile,
      trustedRoot: userData,
    });

    assert.equal(snapshot.present, true);
    assert.equal(await readFile(snapshot.backup, "utf8"), "model = \"gpt-6\"\n");
    assert.equal(hardenPrivateFile(snapshot.backup, { trustedRoot: userData }), true,
      "the backup access list is not private to this account");

    const listing = execFileSync("icacls", [snapshot.backup], { encoding: "utf8", windowsHide: true });
    for (const forbidden of ["BUILTIN\\Users", "Everyone", "S-1-1-0", "Authenticated Users"]) {
      assert.equal(listing.toLowerCase().includes(forbidden.toLowerCase()), false,
        `the backup grants access to ${forbidden}`);
    }
    assert.equal(listing.includes(process.env.USERNAME), true, "the current user has no access");
    assert.match(listing, /NT AUTHORITY\\SYSTEM/i);
    assert.match(listing, /BUILTIN\\Administrators/i);
  });
