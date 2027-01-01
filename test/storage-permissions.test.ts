import assert from "node:assert/strict";
import { promises as fs } from "node:fs";
import os from "node:os";
import path from "node:path";
import { after, mock, test } from "node:test";

// Synthetic values. The storage modules read HOME once, when they are imported.
const TOKENS = {
  accessToken: "synthetic-access",
  refreshToken: "synthetic-refresh",
  expiresAt: 0,
  userId: "SYNTH1",
  scopes: ["activity"],
};
const home = await fs.mkdtemp(path.join(os.tmpdir(), "fitbit-test-"));
process.env.HOME = home;
const { writeTokens, getTokensPath } = await import("../src/storage/tokens.js");
const { writeConfig } = await import("../src/storage/config.js");

const tokensPath = getTokensPath();
assert.ok(tokensPath.startsWith(home) || process.platform === "win32", "must not touch the real HOME");
const tempPath = `${tokensPath}.tmp`;
const configDir = path.dirname(tokensPath);
const modeOf = async (target: string) => ((await fs.stat(target)).mode & 0o777).toString(8);

after(() => fs.rm(home, { recursive: true, force: true }));

for (const umask of [0o022, 0o000]) {
  const label = `umask ${umask.toString(8).padStart(3, "0")}`;
  test(label, { skip: process.platform === "win32" }, async (t) => {
    const originalUmask = process.umask(umask);
    try {
      const reset = () => fs.rm(path.join(home, ".config"), { recursive: true, force: true });

      await t.test("new token file and folder are private", async () => {
        await reset();
        await writeTokens(TOKENS);
        assert.equal(await modeOf(tokensPath), "600");
        assert.equal(await modeOf(configDir), "700");
        assert.deepEqual(JSON.parse(await fs.readFile(tokensPath, "utf8")), TOKENS);
      });

      await t.test("configure also creates a private folder", async () => {
        await reset();
        await writeConfig({ clientId: "SYNTH", callbackPort: 18787 });
        assert.equal(await modeOf(configDir), "700");
      });

      await t.test("an interrupted write leaves only a private file", async () => {
        await reset();
        await fs.mkdir(configDir, { recursive: true });
        await fs.writeFile(tempPath, "leftover");
        await fs.chmod(tempPath, 0o666);
        const rename = mock.method(fs, "rename", async () => {
          throw new Error("stopped before rename");
        });
        try {
          await assert.rejects(writeTokens(TOKENS), /stopped before rename/);
        } finally {
          rename.mock.restore();
        }
        assert.equal(await modeOf(tempPath), "600");
        await writeTokens(TOKENS);
        assert.equal(await modeOf(tokensPath), "600");
        await assert.rejects(fs.stat(tempPath), { code: "ENOENT" });
      });

      await t.test("an existing folder keeps its mode", async () => {
        await reset();
        await fs.mkdir(configDir, { recursive: true });
        await fs.chmod(configDir, 0o755);
        await writeTokens(TOKENS);
        assert.equal(await modeOf(configDir), "755");
      });
    } finally {
      process.umask(originalUmask);
    }
  });
}
