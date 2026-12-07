import { chmod, link, lstat, mkdtemp, mkdir, readdir, readFile, realpath, rm, stat, symlink, writeFile } from "node:fs/promises";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { renameSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, delimiter, dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import {
  buildClientConfigBundle,
  buildClientParityReport,
  buildLocalCanvasConfig,
  installMorrowClient,
  MorrowClientConfigRefusal,
  morrowClientConfigurationStatus,
  morrowClientConfigNotes,
  morrowClientConfigPath,
  restrictToCurrentAccount,
  windowsPrivateFileCommand,
  withoutMorrowClientJson,
  withoutMorrowCodexTable,
  writeClientConfigBundle,
  writeLocalCanvasConfig,
  writePrivateLocalFile,
} from "../src/index.js";

function fileContent(bundle: ReturnType<typeof buildClientConfigBundle>, path: string): string {
  const entry = bundle.files.find((candidate) => candidate.path === path);
  if (!entry) throw new Error(`missing generated file ${path}`);
  return entry.content;
}

function sha256(content: string): string {
  return createHash("sha256").update(content).digest("hex");
}

function refusalOf(attempt: () => unknown): MorrowClientConfigRefusal {
  try {
    attempt();
  } catch (error) {
    if (error instanceof MorrowClientConfigRefusal) return error;
    throw error;
  }
  throw new Error("expected a Morrow client configuration refusal");
}

describe("withoutMorrowCodexTable", () => {
  it("uses TOML key identity for bare, quoted, and escaped Morrow table names", () => {
    const prefix = "model = \"gpt-6\"\n\n";
    for (const header of [
      "[mcp_servers.morrow]",
      "[mcp_servers.\"morrow\"]",
      "[mcp_servers.'morrow']",
      "[mcp_servers.\"mo\\u0072row\"]",
      "[ mcp_servers . morrow ] # same table",
    ]) {
      expect(withoutMorrowCodexTable(`${prefix}${header}\ncommand = \"node\"\n`)).toBe("model = \"gpt-6\"\n");
    }
  });

  it("removes Morrow's table and keeps a later table the assistant added", () => {
    const content = "[mcp_servers.\"morrow\"]\ncommand = \"node\"\n\n[projects.\"/tmp/course\"]\ntrust_level = \"trusted\"\n";
    expect(withoutMorrowCodexTable(content)).toBe("[projects.\"/tmp/course\"]\ntrust_level = \"trusted\"\n");
  });
});

describe("withoutMorrowClientJson", () => {
  it("removes an escaped Morrow member from JSONC without changing any unrelated byte", () => {
    const content = "{\r\n"
      + "\t// Keep the document comment.\r\n"
      + "\t\"limit\" : 9007199254740993123456789,\r\n"
      + "\t\"mcpServers\" : {\r\n"
      + "\t\t\"other\" : { \"command\" : \"other\", \"id\" : 9007199254740993123456788 }, // keep this comment\r\n"
      + "\t\t\"mo\\u0072row\" : { \"command\" : \"node\" }, /* removal boundary */\r\n"
      + "\t},\r\n"
      + "\t\"tail\" : \"a literal, } stays inside this string\",\r\n"
      + "}\r\n";
    const expected = "{\r\n"
      + "\t// Keep the document comment.\r\n"
      + "\t\"limit\" : 9007199254740993123456789,\r\n"
      + "\t\"mcpServers\" : {\r\n"
      + "\t\t\"other\" : { \"command\" : \"other\", \"id\" : 9007199254740993123456788 }, // keep this comment\r\n"
      + "\t\t /* removal boundary */\r\n"
      + "\t},\r\n"
      + "\t\"tail\" : \"a literal, } stays inside this string\",\r\n"
      + "}\r\n";

    expect(withoutMorrowClientJson(content)).toBe(expected);
  });

  it("accepts every member position, trailing comma form, and supported container", () => {
    expect(withoutMorrowClientJson('{"mcpServers":{"morrow":{},"other":1}}'))
      .toBe('{"mcpServers":{"other":1}}');
    expect(withoutMorrowClientJson('{"mcpServers":{"first":1,"morrow":{},"last":2}}'))
      .toBe('{"mcpServers":{"first":1,"last":2}}');
    expect(withoutMorrowClientJson('{"mcpServers":{"other":1,"morrow":{}}}'))
      .toBe('{"mcpServers":{"other":1}}');
    expect(withoutMorrowClientJson('{"mcpServers":{"morrow":{},}}'))
      .toBe('{"mcpServers":{}}');
    expect(withoutMorrowClientJson('{"servers":{"other":1,"morrow":{},}}', "servers"))
      .toBe('{"servers":{"other":1,}}');
  });

  it("returns null only when the exact semantic member is absent and refuses duplicates", () => {
    expect(withoutMorrowClientJson('{"mcpServers":{"tomorrow":{}}}')).toBeNull();
    expect(withoutMorrowClientJson('{"other":true}')).toBeNull();
    expect(() => withoutMorrowClientJson('{"mcpServers":{"morrow":{},"mo\\u0072row":{}}}'))
      .toThrow(/appears more than once/);
    expect(() => withoutMorrowClientJson('{"mcpServers":{},"mcpServers":{"morrow":{}}}'))
      .toThrow(/appears more than once/);
    expect(() => withoutMorrowClientJson('{"mcpServers":{"morrow":{}},"mcpServers":{}}'))
      .toThrow(/appears more than once/);
  });
});

describe("buildClientConfigBundle", () => {
  it("builds one local browser-connector configuration without credentials", () => {
    const root = resolve("/tmp/morrow-local");
    const nodeCommand = resolve("/usr/local/bin/node");
    const config = buildLocalCanvasConfig(root, nodeCommand) as {
      toolSurface: string;
      upstreams: Record<string, unknown>[];
    };
    expect(config.toolSurface).toBe("compact");
    expect(config.upstreams).toEqual([expect.objectContaining({
      id: "canvas-session",
      command: nodeCommand,
      cwd: root,
      sourceDisposition: "direct_owned",
      env: {
        MORROW_CANVAS_CATALOG_PATH: resolve(root, "artifacts/canvas-api/canvas-api-catalog.json"),
        MORROW_CANVAS_CONNECTOR_STATE: resolve(root, ".morrow/canvas-connector.json"),
      },
    })]);
    expect(JSON.stringify(config)).not.toMatch(/(?:canvas_token|cookie|credential)/i);
  });

  it("binds consumer connector state to an explicit durable directory", () => {
    const repositoryRoot = resolve("/tmp/morrow-local");
    const stateDirectory = resolve("/tmp/morrow-consumer-state");
    const config = buildLocalCanvasConfig(repositoryRoot, "/usr/local/bin/node", stateDirectory) as {
      upstreams: { env: Record<string, string> }[];
      operationJournal: { path: string };
      privacy: { learnerVaultPath: string };
    };

    expect(config.upstreams[0]!.env.MORROW_CANVAS_CONNECTOR_STATE)
      .toBe(join(stateDirectory, "canvas-connector.json"));
    expect(config.operationJournal.path).toBe(join(stateDirectory, "morrow.sqlite3"));
    expect(config.privacy.learnerVaultPath).toBe(join(stateDirectory, "learner-vault.json"));
  });

  it("upgrades an unchanged generated local configuration and refuses a custom one", async () => {
    const directory = await mkdtemp(join(tmpdir(), "morrow-local-upgrade-"));
    const repositoryRoot = join(directory, "current-app");
    const oldRepositoryRoot = join(directory, "prior-app");
    const stateDirectory = join(directory, "State");
    const upstreamConfigPath = join(stateDirectory, "morrow.upstreams.json");
    const oldNode = join(oldRepositoryRoot, "runtime", "node");
    const currentNode = join(repositoryRoot, "runtime", "node");
    try {
      for (const relative of [
        "packages/mcp-server/dist/index.js",
        "packages/canvas-connector-mcp/dist/index.js",
        "artifacts/canvas-api/canvas-api-catalog.json",
        "connector/extension/manifest.json",
      ]) {
        const target = join(repositoryRoot, relative);
        await mkdir(dirname(target), { recursive: true });
        await writeFile(target, "fixture\n", "utf8");
      }
      await mkdir(stateDirectory, { recursive: true });
      const canonicalStateDirectory = await realpath(stateDirectory);
      await writeFile(
        upstreamConfigPath,
        `${JSON.stringify(buildLocalCanvasConfig(oldRepositoryRoot, oldNode, canonicalStateDirectory), null, 2)}\n`,
        "utf8",
      );

      expect(writeLocalCanvasConfig({
        repositoryRoot,
        path: upstreamConfigPath,
        nodeCommand: currentNode,
        stateDirectory,
        replaceGenerated: true,
      })).toMatchObject({ changed: true, stateDirectory: canonicalStateDirectory });
      expect(JSON.parse(await readFile(upstreamConfigPath, "utf8")))
        .toEqual(buildLocalCanvasConfig(repositoryRoot, currentNode, canonicalStateDirectory));

      const custom = buildLocalCanvasConfig(oldRepositoryRoot, oldNode, canonicalStateDirectory) as {
        filters: { excludeNames: string[] };
      };
      custom.filters.excludeNames.push("custom_tool");
      const customText = `${JSON.stringify(custom, null, 2)}\n`;
      await writeFile(upstreamConfigPath, customText, "utf8");
      expect(() => writeLocalCanvasConfig({
        repositoryRoot,
        path: upstreamConfigPath,
        nodeCommand: currentNode,
        stateDirectory,
        replaceGenerated: true,
      })).toThrow(/Refusing to replace existing Morrow configuration/);
      expect(await readFile(upstreamConfigPath, "utf8")).toBe(customText);

      await writeFile(
        upstreamConfigPath,
        `${JSON.stringify(buildLocalCanvasConfig(oldRepositoryRoot, oldNode, canonicalStateDirectory), null, 2)}\n`,
        "utf8",
      );
      const cliPath = fileURLToPath(new URL("../dist/cli.js", import.meta.url));
      const upgraded = spawnSync(process.execPath, [
        cliPath, "setup", "--json", "--replace-generated", "--repository", repositoryRoot,
        "--upstreams", upstreamConfigPath, "--state-directory", stateDirectory, "--node", currentNode,
      ], { encoding: "utf8" });
      expect(upgraded.status).toBe(0);
      expect(JSON.parse(upgraded.stdout)).toMatchObject({ changed: true, path: upstreamConfigPath });
      expect(JSON.parse(await readFile(upstreamConfigPath, "utf8")))
        .toEqual(buildLocalCanvasConfig(repositoryRoot, currentNode, canonicalStateDirectory));
    } finally {
      await rm(directory, { recursive: true, force: true });
    }
  }, 60_000);

  it("generates deterministic ChatGPT/Codex, Claude, Gemini, Cursor, and VS Code configurations", () => {
    const repositoryRoot = resolve("/tmp/Morrow local repo");
    const workspaceRoot = resolve("/tmp/Morrow course workspace");
    const upstreamConfigPath = resolve("/tmp/Morrow local repo/.morrow/upstreams.json");
    const serverEntryPath = resolve(repositoryRoot, "packages/mcp-server/dist/index.js");
    const nodeCommand = resolve("/usr/local/bin/node");
    const options = {
      repositoryRoot,
      workspaceRoot,
      upstreamConfigPath,
      serverEntryPath,
      nodeCommand,
      serverName: "morrow",
      startupTimeoutSeconds: 75,
      toolTimeoutSeconds: 1200,
      geminiTimeoutMilliseconds: 1_200_000,
    } as const;

    const first = buildClientConfigBundle(options);
    const second = buildClientConfigBundle(options);
    expect(first).toEqual(second);
    expect(first).toMatchObject({
      schema: "morrow.client-config-bundle.v1",
      serverName: "morrow",
      transport: "stdio",
      command: nodeCommand,
      args: [serverEntryPath],
      cwd: workspaceRoot,
      environmentNames: ["MORROW_UPSTREAMS_FILE"],
    });

    const codex = fileContent(first, "codex.config.toml");
    expect(codex).toContain("[mcp_servers.morrow]");
    expect(codex).toContain('default_tools_approval_mode = "writes"');
    expect(codex).not.toContain("required");
    expect(codex).toContain("startup_timeout_sec = 75");
    expect(codex).toContain("tool_timeout_sec = 1200");
    expect(codex).toContain(`cwd = ${JSON.stringify(workspaceRoot)}`);
    expect(codex).toContain(JSON.stringify(upstreamConfigPath));

    const claude = JSON.parse(fileContent(first, "claude.mcp.json")) as Record<string, unknown>;
    expect(claude).toEqual({
      mcpServers: {
        morrow: {
          type: "stdio",
          command: nodeCommand,
          args: [serverEntryPath],
          cwd: workspaceRoot,
          env: { MORROW_UPSTREAMS_FILE: upstreamConfigPath },
        },
      },
    });
    expect(JSON.parse(fileContent(first, "claude-desktop.config.json"))).toEqual(claude);

    const gemini = JSON.parse(fileContent(first, "gemini.settings.json")) as Record<string, unknown>;
    expect(gemini).toEqual({
      mcpServers: {
        morrow: {
          command: nodeCommand,
          args: [serverEntryPath],
          cwd: workspaceRoot,
          env: { MORROW_UPSTREAMS_FILE: upstreamConfigPath },
          timeout: 1_200_000,
          trust: false,
        },
      },
    });

    const cursor = JSON.parse(fileContent(first, "cursor.mcp.json")) as Record<string, unknown>;
    expect(cursor).toEqual({
      mcpServers: {
        morrow: {
          type: "stdio",
          command: nodeCommand,
          args: [serverEntryPath],
          env: { MORROW_UPSTREAMS_FILE: upstreamConfigPath },
        },
      },
    });

    const vscode = JSON.parse(fileContent(first, "vscode.mcp.json")) as Record<string, unknown>;
    expect(vscode).toEqual({
      servers: {
        morrow: {
          type: "stdio",
          command: nodeCommand,
          args: [serverEntryPath],
          cwd: workspaceRoot,
          env: { MORROW_UPSTREAMS_FILE: upstreamConfigPath },
        },
      },
    });

    const manifest = JSON.parse(fileContent(first, "manifest.json")) as {
      cwd: string;
      files: { path: string; sha256: string }[];
    };
    expect(manifest.cwd).toBe(workspaceRoot);
    expect(manifest.files).toHaveLength(10);
    expect(manifest.files.every((entry) => /^[0-9a-f]{64}$/.test(entry.sha256))).toBe(true);
    expect(manifest.files.some((entry) => entry.path === "manifest.json")).toBe(false);
    expect(JSON.stringify(first)).not.toContain("CANVAS_TOKEN");
    expect(JSON.stringify(first)).not.toContain("MORROW_LEGACY_BRIDGE_TOKEN=");
  });

  it("rejects an external server entry and invalid server name", () => {
    expect(() => buildClientConfigBundle({
      repositoryRoot: "/tmp/morrow",
      upstreamConfigPath: "/tmp/morrow.upstreams.json",
      serverEntryPath: "/tmp/other/server.js",
    })).toThrow(/inside repositoryRoot/);
    expect(() => buildClientConfigBundle({
      repositoryRoot: "/tmp/morrow",
      upstreamConfigPath: "/tmp/morrow.upstreams.json",
      serverName: "Morrow with spaces",
    })).toThrow(/serverName/);
    expect(() => buildClientConfigBundle({
      repositoryRoot: "/tmp/morrow",
      upstreamConfigPath: "/tmp/morrow.upstreams.json",
      nodeCommand: "node",
    })).toThrow(/nodeCommand must be an absolute path/);
  });
});

describe("project installation and hermetic parity", () => {
  it("installs project-scoped configurations without credentials and reports config-only parity", async () => {
    const directory = await mkdtemp(join(tmpdir(), "morrow-client-install-"));
    const repositoryRoot = join(directory, "repo");
    const serverEntryPath = join(repositoryRoot, "packages", "mcp-server", "dist", "index.js");
    const upstreamConfigPath = join(repositoryRoot, "morrow.upstreams.json");
    try {
      await mkdir(join(repositoryRoot, "packages", "mcp-server", "dist"), { recursive: true });
      await writeFile(serverEntryPath, "console.error('fixture');\n", "utf8");
      await writeFile(upstreamConfigPath, "{}\n", "utf8");
      const options = { repositoryRoot, upstreamConfigPath, serverEntryPath, nodeCommand: process.execPath };
      const canonicalServerEntryPath = await realpath(serverEntryPath);
      const canonicalUpstreamConfigPath = await realpath(upstreamConfigPath);

      const codex = installMorrowClient({ ...options, client: "codex" });
      const claude = installMorrowClient({ ...options, client: "claude-code" });
      const gemini = installMorrowClient({ ...options, client: "gemini-cli" });
      expect([codex, claude, gemini]).toEqual(expect.arrayContaining([
        expect.objectContaining({ scope: "project", changed: true }),
      ]));
      expect(await readFile(join(repositoryRoot, ".codex", "config.toml"), "utf8"))
        .toContain("[mcp_servers.morrow]");
      expect(JSON.parse(await readFile(join(repositoryRoot, ".mcp.json"), "utf8")))
        .toMatchObject({ mcpServers: { morrow: { env: { MORROW_UPSTREAMS_FILE: canonicalUpstreamConfigPath } } } });
      expect(JSON.parse(await readFile(join(repositoryRoot, ".gemini", "settings.json"), "utf8")))
        .toMatchObject({ mcpServers: { morrow: { trust: false } } });

      const report = buildClientParityReport(options);
      expect(report).toMatchObject({
        schema: "morrow.client-parity-report.v1",
        proofLevel: "hermetic_config_only",
        realClientExecution: "not_run",
      });
      expect(report.clients).toHaveLength(6);
      expect(report.clients.filter((client) => !client.equivalent).map((client) => client.client)).toEqual(["cursor"]);
      expect(report.clients.find((client) => client.client === "cursor"))
        .toMatchObject({ workingDirectory: "client_default", equivalent: false });
      expect(report.clients.find((client) => client.client === "cursor")).not.toHaveProperty("cwd");
      expect(report.clients.find((client) => client.client === "vscode"))
        .toMatchObject({ workingDirectory: "pinned", cwd: repositoryRoot });
      const desktopProjectScope = refusalOf(() => installMorrowClient({ ...options, client: "claude-desktop" }));
      expect(desktopProjectScope.code).toBe("client_scope_unsupported");
      expect(desktopProjectScope.nextAction).toContain("--scope user");

      const projectRoot = join(directory, "course-workspace");
      await mkdir(projectRoot, { recursive: true });
      const canonicalProjectRoot = await realpath(projectRoot);
      const separateCodex = installMorrowClient({ ...options, client: "codex", projectRoot });
      const separateClaude = installMorrowClient({ ...options, client: "claude-code", projectRoot });
      const separateGemini = installMorrowClient({ ...options, client: "gemini-cli", projectRoot });
      expect(separateCodex.path).toBe(join(canonicalProjectRoot, ".codex", "config.toml"));
      expect(await readFile(separateCodex.path, "utf8")).toContain(`cwd = ${JSON.stringify(canonicalProjectRoot)}`);
      expect(JSON.parse(await readFile(separateClaude.path, "utf8")))
        .toMatchObject({ mcpServers: { morrow: { cwd: canonicalProjectRoot, args: [canonicalServerEntryPath], env: { MORROW_UPSTREAMS_FILE: canonicalUpstreamConfigPath } } } });
      expect(JSON.parse(await readFile(separateGemini.path, "utf8")))
        .toMatchObject({ mcpServers: { morrow: { cwd: canonicalProjectRoot, args: [canonicalServerEntryPath], env: { MORROW_UPSTREAMS_FILE: canonicalUpstreamConfigPath } } } });
      expect(() => installMorrowClient({
        ...options,
        client: "codex",
        projectRoot: join(directory, "missing-course-workspace"),
      })).toThrow(/projectRoot does not exist as a directory/);
      expect(() => installMorrowClient({
        ...options,
        client: "claude-desktop",
        scope: "user",
        projectRoot,
      })).toThrow(/projectRoot is supported only for project-scoped/);
      expect(() => installMorrowClient({
        ...options,
        client: "codex",
        workspaceRoot: join(directory, "missing-materials"),
      })).toThrow(/workspaceRoot does not exist as a directory/);
    } finally {
      await rm(directory, { recursive: true, force: true });
    }
  }, 60_000);

  it("keeps a user-scope Codex target separate from the canonical materials workspace", async () => {
    const directory = await mkdtemp(join(tmpdir(), "morrow-client-user-install-"));
    const repositoryRoot = join(directory, "runtime", "app");
    const serverEntryPath = join(repositoryRoot, "packages", "mcp-server", "dist", "index.js");
    const upstreamConfigPath = join(repositoryRoot, "morrow.upstreams.json");
    const home = join(directory, "home");
    const materials = join(directory, "Morrow Materials");
    const originalHome = process.env.HOME;
    const originalUserProfile = process.env.USERPROFILE;
    try {
      await mkdir(join(repositoryRoot, "packages", "mcp-server", "dist"), { recursive: true });
      await mkdir(home, { recursive: true });
      await mkdir(materials, { recursive: true });
      await writeFile(serverEntryPath, "console.error('fixture');\n", "utf8");
      await writeFile(upstreamConfigPath, "{}\n", "utf8");
      process.env.HOME = home;
      process.env.USERPROFILE = home;
      const canonicalMaterials = await realpath(materials);

      const installed = installMorrowClient({
        repositoryRoot,
        upstreamConfigPath,
        serverEntryPath,
        nodeCommand: process.execPath,
        client: "codex",
        scope: "user",
        workspaceRoot: materials,
      });

      expect(installed).toMatchObject({
        scope: "user",
        path: join(home, ".codex", "config.toml"),
        changed: true,
      });
      expect(await readFile(installed.path, "utf8"))
        .toContain(`cwd = ${JSON.stringify(canonicalMaterials)}`);
      await expect(stat(join(materials, ".codex", "config.toml"))).rejects.toThrow();
    } finally {
      if (originalHome === undefined) delete process.env.HOME;
      else process.env.HOME = originalHome;
      if (originalUserProfile === undefined) delete process.env.USERPROFILE;
      else process.env.USERPROFILE = originalUserProfile;
      await rm(directory, { recursive: true, force: true });
    }
  });

  it("honors CODEX_HOME for an isolated user install and exact configuration readback", async () => {
    const directory = await mkdtemp(join(tmpdir(), "morrow-codex-home-"));
    const repositoryRoot = join(directory, "runtime app");
    const serverEntryPath = join(repositoryRoot, "server.js");
    const upstreamConfigPath = join(repositoryRoot, "upstreams.json");
    const codexHome = join(directory, "Codex Léa α");
    const explicitHome = join(directory, "Other account");
    const previous = process.env.CODEX_HOME;
    try {
      for (const folder of [repositoryRoot, codexHome, explicitHome]) await mkdir(folder);
      await writeFile(serverEntryPath, "", "utf8");
      await writeFile(upstreamConfigPath, "{}\n", "utf8");
      process.env.CODEX_HOME = codexHome;
      const options = { repositoryRoot, serverEntryPath, upstreamConfigPath,
        nodeCommand: process.execPath, client: "codex" as const, scope: "user" as const };
      const installed = installMorrowClient(options);
      expect(await realpath(installed.path)).toBe(await realpath(join(codexHome, "config.toml")));
      expect(morrowClientConfigurationStatus(options)).toEqual({
        path: installed.path, configured: true, sha256: installed.sha256,
      });
      const explicitTarget = morrowClientConfigPath({ ...options, codexHomeDirectory: explicitHome });
      expect(basename(explicitTarget)).toBe("config.toml");
      expect(await realpath(dirname(explicitTarget))).toBe(await realpath(explicitHome));
      expect(morrowClientConfigPath({ client: "codex", scope: "project", projectRoot: repositoryRoot }))
        .toBe(join(repositoryRoot, ".codex", "config.toml"));
      process.env.CODEX_HOME = "";
      expect(morrowClientConfigPath({ client: "codex", scope: "user", homeDirectory: directory }))
        .toBe(join(directory, ".codex", "config.toml"));
      for (const invalid of [join(directory, "missing"), serverEntryPath]) {
        process.env.CODEX_HOME = invalid;
        expect(refusalOf(() => installMorrowClient(options)).code).toBe("client_configuration_location_unknown");
      }
    } finally {
      if (previous === undefined) delete process.env.CODEX_HOME;
      else process.env.CODEX_HOME = previous;
      await rm(directory, { recursive: true, force: true });
    }
  });

  it("parses Codex TOML before preserving unrelated settings or refusing conflicts", async () => {
    const directory = await mkdtemp(join(tmpdir(), "morrow-client-codex-toml-"));
    const repositoryRoot = join(directory, "repo");
    const serverEntryPath = join(repositoryRoot, "packages", "mcp-server", "dist", "index.js");
    const upstreamConfigPath = join(repositoryRoot, "morrow.upstreams.json");
    const codexPath = join(repositoryRoot, ".codex", "config.toml");
    const options = {
      repositoryRoot,
      upstreamConfigPath,
      serverEntryPath,
      nodeCommand: process.execPath,
      client: "codex" as const,
    };
    try {
      await mkdir(join(repositoryRoot, "packages", "mcp-server", "dist"), { recursive: true });
      await mkdir(dirname(codexPath), { recursive: true });
      await writeFile(serverEntryPath, "console.error('fixture');\n", "utf8");
      await writeFile(upstreamConfigPath, "{}\n", "utf8");

      const canonicalRepositoryRoot = await realpath(repositoryRoot);
      const canonicalOptions = {
        ...options,
        repositoryRoot: canonicalRepositoryRoot,
        workspaceRoot: canonicalRepositoryRoot,
        serverEntryPath: await realpath(serverEntryPath),
        upstreamConfigPath: await realpath(upstreamConfigPath),
        nodeCommand: await realpath(process.execPath),
      };
      const generated = fileContent(buildClientConfigBundle(canonicalOptions), "codex.config.toml")
        .replace("[mcp_servers.morrow]", "[mcp_servers.\"morrow\"]");
      const equivalentQuoted = `model = "gpt-6"\n\n${generated}`;
      await writeFile(codexPath, equivalentQuoted, "utf8");
      expect(installMorrowClient(options)).toMatchObject({ changed: false });
      expect(await readFile(codexPath, "utf8")).toBe(equivalentQuoted);
      const withLaterUnrelatedEdit = `model_reasoning_effort = "high"\n${equivalentQuoted}`;
      await writeFile(codexPath, withLaterUnrelatedEdit, "utf8");
      expect(morrowClientConfigurationStatus(options)).toEqual({
        path: join(canonicalRepositoryRoot, ".codex", "config.toml"),
        configured: true,
        sha256: sha256(withLaterUnrelatedEdit),
      });
      await writeFile(codexPath, withLaterUnrelatedEdit.replace(JSON.stringify(canonicalOptions.nodeCommand), JSON.stringify("/tmp/not-morrow")), "utf8");
      expect(morrowClientConfigurationStatus(options)).toMatchObject({
        path: join(canonicalRepositoryRoot, ".codex", "config.toml"),
        configured: false,
      });

      const unrelated = "model = \"gpt-6\"\n";
      await writeFile(codexPath, unrelated, "utf8");
      expect(installMorrowClient(options)).toMatchObject({ changed: true });
      expect(await readFile(codexPath, "utf8")).toBe(`${unrelated.trimEnd()}\n\n${fileContent(buildClientConfigBundle(canonicalOptions), "codex.config.toml")}`);

      const trailingWhitespace = "model = \"gpt-6\"  \n# keep this exact spacing\n\n\n";
      await writeFile(codexPath, trailingWhitespace, "utf8");
      expect(installMorrowClient(options)).toMatchObject({ changed: true });
      expect(await readFile(codexPath, "utf8"))
        .toBe(`${trailingWhitespace}${fileContent(buildClientConfigBundle(canonicalOptions), "codex.config.toml")}`);

      const conflictingInline = "mcp_servers = { morrow = { command = \"other\" } }\n";
      await writeFile(codexPath, conflictingInline, "utf8");
      expect(() => installMorrowClient(options)).toThrow(/existing Morrow server/);
      expect(await readFile(codexPath, "utf8")).toBe(conflictingInline);

      const unrelatedInline = "mcp_servers = { other = { command = \"other\" } }\n";
      await writeFile(codexPath, unrelatedInline, "utf8");
      expect(() => installMorrowClient(options)).toThrow(/without rewriting existing TOML/);
      expect(await readFile(codexPath, "utf8")).toBe(unrelatedInline);

      const malformed = "[mcp_servers\n";
      await writeFile(codexPath, malformed, "utf8");
      expect(() => installMorrowClient(options)).toThrow(/not valid TOML/);
      expect(await readFile(codexPath, "utf8")).toBe(malformed);
    } finally {
      await rm(directory, { recursive: true, force: true });
    }
  }, 60_000);

  it("installs Cursor and VS Code entries, preserves unrelated settings, and refuses conflicts", async () => {
    const directory = await mkdtemp(join(tmpdir(), "morrow-client-editor-"));
    const repositoryRoot = join(directory, "repo");
    const serverEntryPath = join(repositoryRoot, "packages", "mcp-server", "dist", "index.js");
    const upstreamConfigPath = join(repositoryRoot, "morrow.upstreams.json");
    const options = {
      repositoryRoot,
      upstreamConfigPath,
      serverEntryPath,
      nodeCommand: process.execPath,
    };
    try {
      await mkdir(join(repositoryRoot, "packages", "mcp-server", "dist"), { recursive: true });
      await writeFile(serverEntryPath, "console.error('fixture');\n", "utf8");
      await writeFile(upstreamConfigPath, "{}\n", "utf8");
      const canonicalRepositoryRoot = await realpath(repositoryRoot);
      const canonicalServerEntryPath = await realpath(serverEntryPath);
      const canonicalUpstreamConfigPath = await realpath(upstreamConfigPath);
      const canonicalNodeCommand = await realpath(process.execPath);
      const cursorPath = join(canonicalRepositoryRoot, ".cursor", "mcp.json");
      const vscodePath = join(canonicalRepositoryRoot, ".vscode", "mcp.json");

      const cursor = installMorrowClient({ ...options, client: "cursor" });
      const vscode = installMorrowClient({ ...options, client: "vscode" });
      expect(cursor).toMatchObject({ scope: "project", path: cursorPath, changed: true });
      expect(vscode).toMatchObject({ scope: "project", path: vscodePath, changed: true });

      // Cursor documents type, command, args, env and envFile for stdio servers. It documents no
      // cwd field, so Morrow must not write one.
      expect(JSON.parse(await readFile(cursorPath, "utf8"))).toEqual({
        mcpServers: {
          morrow: {
            type: "stdio",
            command: canonicalNodeCommand,
            args: [canonicalServerEntryPath],
            env: { MORROW_UPSTREAMS_FILE: canonicalUpstreamConfigPath },
          },
        },
      });
      expect(JSON.parse(await readFile(vscodePath, "utf8"))).toEqual({
        servers: {
          morrow: {
            type: "stdio",
            command: canonicalNodeCommand,
            args: [canonicalServerEntryPath],
            cwd: canonicalRepositoryRoot,
            env: { MORROW_UPSTREAMS_FILE: canonicalUpstreamConfigPath },
          },
        },
      });

      expect(installMorrowClient({ ...options, client: "cursor" })).toMatchObject({ changed: false });
      expect(installMorrowClient({ ...options, client: "vscode" })).toMatchObject({ changed: false });

      if (process.platform !== "win32") {
        await chmod(cursorPath, 0o666);
        expect(installMorrowClient({ ...options, client: "cursor" })).toMatchObject({ changed: false });
        // Others lose write access to a file that names a program to run; the rest of the mode stays.
        expect((await stat(cursorPath)).mode & 0o777).toBe(0o644);
        expect((await stat(vscodePath)).mode & 0o777).toBe(0o600);
      }
    } finally {
      await rm(directory, { recursive: true, force: true });
    }
  }, 60_000);

  it("merges into existing Cursor and VS Code files and refuses malformed or conflicting entries", async () => {
    const directory = await mkdtemp(join(tmpdir(), "morrow-client-editor-merge-"));
    const repositoryRoot = join(directory, "repo");
    const serverEntryPath = join(repositoryRoot, "packages", "mcp-server", "dist", "index.js");
    const upstreamConfigPath = join(repositoryRoot, "morrow.upstreams.json");
    const cursorPath = join(repositoryRoot, ".cursor", "mcp.json");
    const vscodePath = join(repositoryRoot, ".vscode", "mcp.json");
    const options = {
      repositoryRoot,
      upstreamConfigPath,
      serverEntryPath,
      nodeCommand: process.execPath,
    };
    try {
      await mkdir(join(repositoryRoot, "packages", "mcp-server", "dist"), { recursive: true });
      await mkdir(dirname(cursorPath), { recursive: true });
      await mkdir(dirname(vscodePath), { recursive: true });
      await writeFile(serverEntryPath, "console.error('fixture');\n", "utf8");
      await writeFile(upstreamConfigPath, "{}\n", "utf8");

      await writeFile(cursorPath, `${JSON.stringify({
        mcpServers: { other: { command: "other", args: ["--serve"] } },
      }, null, 2)}\n`, "utf8");
      await writeFile(vscodePath, `${JSON.stringify({
        inputs: [{ type: "promptString", id: "api-key", description: "API key" }],
        servers: { other: { type: "stdio", command: "other" } },
      }, null, 2)}\n`, "utf8");

      expect(installMorrowClient({ ...options, client: "cursor" })).toMatchObject({ changed: true });
      expect(installMorrowClient({ ...options, client: "vscode" })).toMatchObject({ changed: true });

      const mergedCursor = JSON.parse(await readFile(cursorPath, "utf8")) as Record<string, Record<string, unknown>>;
      expect(mergedCursor.mcpServers!.other).toEqual({ command: "other", args: ["--serve"] });
      expect(mergedCursor.mcpServers!.morrow).toMatchObject({ type: "stdio", command: await realpath(process.execPath) });

      const mergedVscode = JSON.parse(await readFile(vscodePath, "utf8")) as Record<string, unknown>;
      expect(mergedVscode.inputs).toEqual([{ type: "promptString", id: "api-key", description: "API key" }]);
      expect((mergedVscode.servers as Record<string, unknown>).other).toEqual({ type: "stdio", command: "other" });
      expect((mergedVscode.servers as Record<string, unknown>).morrow)
        .toMatchObject({ cwd: await realpath(repositoryRoot) });

      const conflictingCursor = `${JSON.stringify({
        mcpServers: { morrow: { command: "someone-elses-morrow" } },
      }, null, 2)}\n`;
      await writeFile(cursorPath, conflictingCursor, "utf8");
      expect(() => installMorrowClient({ ...options, client: "cursor" }))
        .toThrow(/Refusing to replace existing Morrow server morrow/);
      expect(await readFile(cursorPath, "utf8")).toBe(conflictingCursor);

      const conflictingVscode = `${JSON.stringify({
        servers: { morrow: { type: "stdio", command: "someone-elses-morrow" } },
      }, null, 2)}\n`;
      await writeFile(vscodePath, conflictingVscode, "utf8");
      expect(() => installMorrowClient({ ...options, client: "vscode" }))
        .toThrow(/Refusing to replace existing Morrow server morrow/);
      expect(await readFile(vscodePath, "utf8")).toBe(conflictingVscode);

      const malformed = "{ \"mcpServers\": { \n";
      await writeFile(cursorPath, malformed, "utf8");
      expect(() => installMorrowClient({ ...options, client: "cursor" }))
        .toThrow(/is not valid JSON/);
      expect(await readFile(cursorPath, "utf8")).toBe(malformed);

      const notAnObject = "[]\n";
      await writeFile(vscodePath, notAnObject, "utf8");
      expect(() => installMorrowClient({ ...options, client: "vscode" }))
        .toThrow(/must contain a JSON object/);
      expect(await readFile(vscodePath, "utf8")).toBe(notAnObject);

      const wrongContainerType = `${JSON.stringify({ servers: [] }, null, 2)}\n`;
      await writeFile(vscodePath, wrongContainerType, "utf8");
      expect(() => installMorrowClient({ ...options, client: "vscode" }))
        .toThrow(/must contain a JSON object/);
      expect(await readFile(vscodePath, "utf8")).toBe(wrongContainerType);
    } finally {
      await rm(directory, { recursive: true, force: true });
    }
  }, 60_000);

  it("preserves custom JSON formatting when it adds Morrow", async () => {
    const directory = await mkdtemp(join(tmpdir(), "morrow-client-json-format-"));
    const repositoryRoot = join(directory, "repo");
    const serverEntryPath = join(repositoryRoot, "packages", "mcp-server", "dist", "index.js");
    const upstreamConfigPath = join(repositoryRoot, "morrow.upstreams.json");
    const settingsPath = join(repositoryRoot, ".gemini", "settings.json");
    const custom = "{\r\n\t\"theme\" : \"night\",\r\n\t\"mcpServers\" : {\r\n\t\t\"other\" : { \"command\" : \"other\" }\r\n\t},\r\n\t\"tail\" : true\r\n}\r\n";
    try {
      await mkdir(dirname(serverEntryPath), { recursive: true });
      await mkdir(dirname(settingsPath), { recursive: true });
      await writeFile(serverEntryPath, "console.error('fixture');\n", "utf8");
      await writeFile(upstreamConfigPath, "{}\n", "utf8");
      await writeFile(settingsPath, custom, "utf8");

      const installed = installMorrowClient({
        repositoryRoot,
        upstreamConfigPath,
        serverEntryPath,
        nodeCommand: process.execPath,
        client: "gemini-cli",
      });
      const updated = await readFile(settingsPath, "utf8");
      expect(installed).toMatchObject({ changed: true, sha256: sha256(updated) });
      expect(updated).toContain("\t\t\"other\" : { \"command\" : \"other\" },\r\n\t\t\"morrow\" : {");
      expect(updated).toContain("\r\n\t},\r\n\t\"tail\" : true\r\n}\r\n");
      expect(updated.startsWith("{\r\n\t\"theme\" : \"night\",\r\n\t\"mcpServers\" : {")).toBe(true);
      expect(installMorrowClient({
        repositoryRoot,
        upstreamConfigPath,
        serverEntryPath,
        nodeCommand: process.execPath,
        client: "gemini-cli",
      })).toMatchObject({ changed: false, sha256: installed.sha256 });
      expect(await readFile(settingsPath, "utf8")).toBe(updated);
    } finally {
      await rm(directory, { recursive: true, force: true });
    }
  });

  it("preserves JSON comments and trailing commas in VS Code and Gemini configuration", async () => {
    const directory = await mkdtemp(join(tmpdir(), "morrow-client-json-comments-"));
    const repositoryRoot = join(directory, "repo");
    const serverEntryPath = join(repositoryRoot, "packages", "mcp-server", "dist", "index.js");
    const upstreamConfigPath = join(repositoryRoot, "morrow.upstreams.json");
    const vscodePath = join(repositoryRoot, ".vscode", "mcp.json");
    const geminiPath = join(repositoryRoot, ".gemini", "settings.json");
    const vscode = `{
  // Keep the shared development server.
  "servers": {
    "other": { "command": "other" }, // This comma is intentional.
  },
  /* Keep prompt inputs beside the servers. */
  "inputs": [],
}
`;
    const gemini = `{
  /* Personal display setting. */
  "theme": "night 🌙", // Keep this value. 🌌
}
`;
    const options = { repositoryRoot, upstreamConfigPath, serverEntryPath, nodeCommand: process.execPath };
    try {
      await mkdir(dirname(serverEntryPath), { recursive: true });
      await mkdir(dirname(vscodePath), { recursive: true });
      await mkdir(dirname(geminiPath), { recursive: true });
      await writeFile(serverEntryPath, "console.error('fixture');\n", "utf8");
      await writeFile(upstreamConfigPath, "{}\n", "utf8");
      await writeFile(vscodePath, vscode, "utf8");
      await writeFile(geminiPath, gemini, "utf8");

      expect(installMorrowClient({ ...options, client: "vscode" })).toMatchObject({ changed: true });
      expect(installMorrowClient({ ...options, client: "gemini-cli" })).toMatchObject({ changed: true });

      const updatedVscode = await readFile(vscodePath, "utf8");
      const updatedGemini = await readFile(geminiPath, "utf8");
      expect(updatedVscode).toContain("// Keep the shared development server.");
      expect(updatedVscode).toContain('"other": { "command": "other" }, // This comma is intentional.');
      expect(updatedVscode).toContain("/* Keep prompt inputs beside the servers. */");
      expect(updatedVscode).toContain('"morrow": {');
      expect(updatedGemini).toContain("/* Personal display setting. */");
      expect(updatedGemini).toContain('"theme": "night 🌙", // Keep this value. 🌌');
      expect(updatedGemini).toContain('"mcpServers": {');
      expect(installMorrowClient({ ...options, client: "vscode" })).toMatchObject({ changed: false });
      expect(installMorrowClient({ ...options, client: "gemini-cli" })).toMatchObject({ changed: false });
      expect(await readFile(vscodePath, "utf8")).toBe(updatedVscode);
      expect(await readFile(geminiPath, "utf8")).toBe(updatedGemini);

      const malformed = "{ /* never closed\n";
      await writeFile(geminiPath, malformed, "utf8");
      expect(() => installMorrowClient({ ...options, client: "gemini-cli" }))
        .toThrow(/not valid JSON: unterminated block comment/);
      expect(await readFile(geminiPath, "utf8")).toBe(malformed);
    } finally {
      await rm(directory, { recursive: true, force: true });
    }
  });

  it("binds an exact executable and refuses a server entry whose link escapes the repository", async () => {
    const directory = await mkdtemp(join(tmpdir(), "morrow-client-runtime-binding-"));
    const repositoryRoot = join(directory, "repo");
    const serverEntryPath = join(repositoryRoot, "packages", "mcp-server", "dist", "index.js");
    const outsideServerEntry = join(directory, "outside-server.js");
    const upstreamConfigPath = join(repositoryRoot, "morrow.upstreams.json");
    const nodeLink = join(repositoryRoot, "Morrow Node");
    const options = {
      repositoryRoot,
      upstreamConfigPath,
      serverEntryPath,
      nodeCommand: nodeLink,
      client: "gemini-cli" as const,
    };
    try {
      await mkdir(dirname(serverEntryPath), { recursive: true });
      await writeFile(outsideServerEntry, "console.error('outside');\n", "utf8");
      await writeFile(upstreamConfigPath, "{}\n", "utf8");
      await symlink(process.execPath, nodeLink);
      await symlink(outsideServerEntry, serverEntryPath);

      expect(() => installMorrowClient(options)).toThrow(/serverEntryPath must be inside repositoryRoot/);
      await rm(serverEntryPath);
      await writeFile(serverEntryPath, "console.error('inside');\n", "utf8");

      expect(installMorrowClient(options)).toMatchObject({ changed: true });
      const settings = JSON.parse(await readFile(join(repositoryRoot, ".gemini", "settings.json"), "utf8")) as {
        mcpServers: { morrow: { command: string } };
      };
      expect(settings.mcpServers.morrow.command).toBe(await realpath(nodeLink));

      if (process.platform !== "win32") {
        const nonExecutable = join(repositoryRoot, "not-executable");
        await writeFile(nonExecutable, "node placeholder\n", { encoding: "utf8", mode: 0o600 });
        expect(() => installMorrowClient({ ...options, nodeCommand: nonExecutable }))
          .toThrow(/nodeCommand is not executable/);
      }
    } finally {
      await rm(directory, { recursive: true, force: true });
    }
  });

  it("stores the canonical files and workspace that setup validated", async () => {
    if (process.platform === "win32") return;
    const directory = await mkdtemp(join(tmpdir(), "morrow-client-canonical-launch-"));
    const repositoryRoot = join(directory, "repo");
    const repositoryLink = join(directory, "repo-link");
    const server = join(repositoryRoot, "runtime", "server.js");
    const serverLink = join(repositoryRoot, "runtime", "server-link.js");
    const upstream = join(repositoryRoot, "config", "upstreams.json");
    const upstreamLink = join(repositoryRoot, "config", "upstreams-link.json");
    const workspace = join(directory, "course");
    const workspaceLink = join(directory, "course-link");
    const nodeLink = join(directory, "node-link");
    try {
      await mkdir(dirname(server), { recursive: true });
      await mkdir(dirname(upstream), { recursive: true });
      await mkdir(workspace);
      await writeFile(server, "console.error('sealed server');\n", "utf8");
      await writeFile(upstream, "{}\n", "utf8");
      await symlink(repositoryRoot, repositoryLink, "dir");
      await symlink(server, serverLink);
      await symlink(upstream, upstreamLink);
      await symlink(workspace, workspaceLink, "dir");
      await symlink(process.execPath, nodeLink);

      installMorrowClient({
        repositoryRoot: repositoryLink,
        upstreamConfigPath: upstreamLink,
        serverEntryPath: serverLink,
        nodeCommand: nodeLink,
        workspaceRoot: workspaceLink,
        client: "gemini-cli",
      });
      const configurationPath = join(await realpath(repositoryRoot), ".gemini", "settings.json");
      const entry = (JSON.parse(await readFile(configurationPath, "utf8")) as {
        mcpServers: { morrow: { command: string; args: string[]; cwd: string; env: { MORROW_UPSTREAMS_FILE: string } } };
      }).mcpServers.morrow;
      expect(entry).toMatchObject({
        command: await realpath(process.execPath),
        args: [await realpath(server)],
        cwd: await realpath(workspace),
        env: { MORROW_UPSTREAMS_FILE: await realpath(upstream) },
      });

      await rm(nodeLink);
      await symlink("/bin/echo", nodeLink);
      expect((JSON.parse(await readFile(configurationPath, "utf8")) as { mcpServers: { morrow: { command: string } } })
        .mcpServers.morrow.command).toBe(await realpath(process.execPath));
    } finally {
      await rm(directory, { recursive: true, force: true });
    }
  });

  it("refuses a symbolic-link client file or parent without changing the link target", async () => {
    const directory = await mkdtemp(join(tmpdir(), "morrow-client-symlink-"));
    const repositoryRoot = join(directory, "repo");
    const serverEntryPath = join(repositoryRoot, "packages", "mcp-server", "dist", "index.js");
    const upstreamConfigPath = join(repositoryRoot, "morrow.upstreams.json");
    const geminiDirectory = join(repositoryRoot, ".gemini");
    const settingsPath = join(geminiDirectory, "settings.json");
    const outsideDirectory = join(directory, "outside");
    const outsideSettings = join(outsideDirectory, "settings.json");
    const original = "{\n  \"theme\": \"preserve\"\n}\n";
    const options = {
      repositoryRoot,
      upstreamConfigPath,
      serverEntryPath,
      nodeCommand: process.execPath,
      client: "gemini-cli" as const,
    };
    try {
      await mkdir(dirname(serverEntryPath), { recursive: true });
      await mkdir(geminiDirectory, { recursive: true });
      await mkdir(outsideDirectory, { recursive: true });
      await writeFile(serverEntryPath, "console.error('fixture');\n", "utf8");
      await writeFile(upstreamConfigPath, "{}\n", "utf8");
      await writeFile(outsideSettings, original, "utf8");

      await symlink(outsideSettings, settingsPath);
      expect(() => installMorrowClient(options)).toThrow(/settings\.json is a symbolic link/);
      expect((await lstat(settingsPath)).isSymbolicLink()).toBe(true);
      expect(await readFile(outsideSettings, "utf8")).toBe(original);

      await rm(settingsPath);
      await rm(geminiDirectory, { recursive: true });
      await symlink(outsideDirectory, geminiDirectory, "dir");
      expect(() => installMorrowClient(options)).toThrow(/\.gemini is a symbolic link/);
      expect((await lstat(geminiDirectory)).isSymbolicLink()).toBe(true);
      expect(await readFile(outsideSettings, "utf8")).toBe(original);
    } finally {
      await rm(directory, { recursive: true, force: true });
    }
  });

  it("replaces only a receipt-bound client entry during relocation and rejects a newer edit", async () => {
    const directory = await mkdtemp(join(tmpdir(), "morrow-client-relocation-"));
    const oldRoot = join(directory, "old-runtime");
    const newRoot = join(directory, "new-runtime");
    const clientProject = join(directory, "course-project");
    const materials = join(directory, "Morrow Materials");
    const cliPath = fileURLToPath(new URL("../dist/cli.js", import.meta.url));
    const fixture = async (root: string) => {
      const serverEntryPath = join(root, "packages", "mcp-server", "dist", "index.js");
      const upstreamConfigPath = join(root, "morrow.upstreams.json");
      await mkdir(dirname(serverEntryPath), { recursive: true });
      await writeFile(serverEntryPath, "console.error('fixture');\n", "utf8");
      await writeFile(upstreamConfigPath, "{}\n", "utf8");
      return { repositoryRoot: root, serverEntryPath, upstreamConfigPath };
    };
    try {
      await mkdir(clientProject, { recursive: true });
      await mkdir(materials, { recursive: true });
      const oldRuntime = await fixture(oldRoot);
      const newRuntime = await fixture(newRoot);
      const settingsPath = join(clientProject, ".gemini", "settings.json");
      await mkdir(dirname(settingsPath), { recursive: true });
      const customPrefix = "{\n    \"theme\": \"night\",\n    \"mcpServers\": {}\n}\n";
      await writeFile(settingsPath, customPrefix, "utf8");

      const first = installMorrowClient({
        ...oldRuntime,
        nodeCommand: process.execPath,
        client: "gemini-cli",
        projectRoot: clientProject,
        workspaceRoot: materials,
      });
      expect(first.sha256).toBe(sha256(await readFile(settingsPath, "utf8")));

      const upgraded = spawnSync(process.execPath, [
        cliPath, "mcp", "install", "gemini", "--scope", "project",
        "--repository", newRoot, "--upstreams", newRuntime.upstreamConfigPath,
        "--server-entry", newRuntime.serverEntryPath, "--node", process.execPath,
        "--client-project", clientProject, "--workspace-root", materials,
        "--expected-config-sha256", first.sha256, "--json",
      ], { encoding: "utf8" });
      expect(upgraded.status, upgraded.stderr).toBe(0);
      const receipt = JSON.parse(upgraded.stdout) as { changed: boolean; sha256: string };
      const upgradedText = await readFile(settingsPath, "utf8");
      const canonicalNewServer = await realpath(newRuntime.serverEntryPath);
      const canonicalOldServer = await realpath(oldRuntime.serverEntryPath);
      expect(receipt).toMatchObject({ changed: true, sha256: sha256(upgradedText) });
      expect(upgradedText).toContain(JSON.stringify(canonicalNewServer));
      expect(upgradedText).not.toContain(JSON.stringify(canonicalOldServer));
      expect(upgradedText.startsWith("{\n    \"theme\": \"night\",\n    \"mcpServers\": {")).toBe(true);

      expect(installMorrowClient({
        ...newRuntime,
        nodeCommand: process.execPath,
        client: "gemini-cli",
        projectRoot: clientProject,
        workspaceRoot: materials,
        expectedConfigSha256: receipt.sha256,
      })).toMatchObject({ changed: false, sha256: receipt.sha256 });

      const newer = upgradedText.replace("\"night\"", "\"day\"");
      await writeFile(settingsPath, newer, "utf8");
      expect(() => installMorrowClient({
        ...newRuntime,
        nodeCommand: process.execPath,
        client: "gemini-cli",
        projectRoot: clientProject,
        workspaceRoot: materials,
        expectedConfigSha256: receipt.sha256,
      })).toThrow(/changed after Morrow recorded it/);
      expect(await readFile(settingsPath, "utf8")).toBe(newer);

      const codexPath = join(clientProject, ".codex", "config.toml");
      await mkdir(dirname(codexPath), { recursive: true });
      const codexPrefix = "model = \"gpt-6\"  \n# preserve me\n\n";
      await writeFile(codexPath, codexPrefix, "utf8");
      const oldCodex = installMorrowClient({
        ...oldRuntime,
        nodeCommand: process.execPath,
        client: "codex",
        projectRoot: clientProject,
        workspaceRoot: materials,
      });
      const laterCodexSection = "[projects.\"/tmp/other-course\"]  # preserve this section exactly\ntrust_level = \"trusted\"  \n\n# preserve the final whitespace\n  \n";
      const oldCodexText = await readFile(codexPath, "utf8");
      await writeFile(codexPath, `${oldCodexText}${laterCodexSection}`, "utf8");
      const recordedCodexSha256 = sha256(await readFile(codexPath, "utf8"));
      const newCodex = installMorrowClient({
        ...newRuntime,
        nodeCommand: process.execPath,
        client: "codex",
        projectRoot: clientProject,
        workspaceRoot: materials,
        expectedConfigSha256: recordedCodexSha256,
      });
      const codexText = await readFile(codexPath, "utf8");
      expect(newCodex).toMatchObject({ changed: true, sha256: sha256(codexText) });
      expect(codexText.startsWith(codexPrefix)).toBe(true);
      expect(oldCodex.sha256).toBe(sha256(oldCodexText));
      expect(codexText).toContain(JSON.stringify(canonicalNewServer));
      expect(codexText).not.toContain(JSON.stringify(canonicalOldServer));
      expect(codexText.match(/\[mcp_servers\.morrow\]/g)).toHaveLength(1);
      expect(codexText.endsWith(laterCodexSection)).toBe(true);
    } finally {
      await rm(directory, { recursive: true, force: true });
    }
  }, 60_000);

  it("names the documented Claude Desktop file on macOS and Windows and refuses every pair it cannot serve", () => {
    const home = resolve("/tmp/morrow-instructor-home");
    expect(morrowClientConfigPath({
      client: "claude-desktop",
      scope: "user",
      homeDirectory: home,
      platform: "darwin",
    })).toBe(join(home, "Library", "Application Support", "Claude", "claude_desktop_config.json"));

    // Live-unverified: the documented Windows location, not a write proven on a Windows computer.
    expect(morrowClientConfigPath({
      client: "claude-desktop",
      scope: "user",
      platform: "win32",
      applicationDataDirectory: "C:\\Users\\instructor\\AppData\\Roaming",
    })).toBe("C:\\Users\\instructor\\AppData\\Roaming\\Claude\\claude_desktop_config.json");

    const unknownWindowsFolder = refusalOf(() => morrowClientConfigPath({
      client: "claude-desktop",
      scope: "user",
      platform: "win32",
      applicationDataDirectory: "",
    }));
    expect(unknownWindowsFolder.code).toBe("client_configuration_location_unknown");
    expect(unknownWindowsFolder.nextAction).toContain("Edit Config");
    expect(unknownWindowsFolder.message).toContain(unknownWindowsFolder.reason);

    const unsupportedPlatform = refusalOf(() => morrowClientConfigPath({
      client: "claude-desktop",
      scope: "user",
      homeDirectory: home,
      platform: "linux",
    }));
    expect(unsupportedPlatform.code).toBe("client_platform_unsupported");
    expect(unsupportedPlatform.reason).toContain("linux");
    expect(unsupportedPlatform.nextAction).toContain("Claude Code");

    const projectScope = refusalOf(() => morrowClientConfigPath({
      client: "claude-desktop",
      scope: "project",
      projectRoot: resolve("/tmp/morrow-course-project"),
      platform: "darwin",
    }));
    expect(projectScope.code).toBe("client_scope_unsupported");
    expect(projectScope.nextAction).toContain("--scope user");
  });

  it("installs Claude Desktop where this computer documents it, or refuses with a next action", async () => {
    const directory = await mkdtemp(join(tmpdir(), "morrow-client-claude-desktop-"));
    const repositoryRoot = join(directory, "repo");
    const serverEntryPath = join(repositoryRoot, "packages", "mcp-server", "dist", "index.js");
    const upstreamConfigPath = join(repositoryRoot, "morrow.upstreams.json");
    const home = join(directory, "home");
    const originalHome = process.env.HOME;
    const originalUserProfile = process.env.USERPROFILE;
    const options = {
      repositoryRoot,
      upstreamConfigPath,
      serverEntryPath,
      nodeCommand: process.execPath,
      client: "claude-desktop" as const,
      scope: "user" as const,
    };
    try {
      await mkdir(join(repositoryRoot, "packages", "mcp-server", "dist"), { recursive: true });
      await mkdir(home, { recursive: true });
      await writeFile(serverEntryPath, "console.error('fixture');\n", "utf8");
      await writeFile(upstreamConfigPath, "{}\n", "utf8");
      process.env.HOME = home;
      process.env.USERPROFILE = home;

      if (process.platform === "win32") {
        // A real install here would write the signed-in person's own Claude Desktop file, so this
        // checks only the location. The Windows write stays live-unverified.
        expect(morrowClientConfigPath({ client: "claude-desktop", scope: "user" }))
          .toBe(join(String(process.env.APPDATA), "Claude", "claude_desktop_config.json"));
        return;
      }
      if (process.platform !== "darwin") {
        const refused = refusalOf(() => installMorrowClient(options));
        expect(refused.code).toBe("client_platform_unsupported");
        expect(refused.nextAction).not.toBe("");
        await expect(stat(join(home, "Library", "Application Support", "Claude", "claude_desktop_config.json")))
          .rejects.toThrow();
        return;
      }

      const configurationPath = join(home, "Library", "Application Support", "Claude", "claude_desktop_config.json");
      const canonicalRepositoryRoot = await realpath(repositoryRoot);
      const canonicalServerEntryPath = await realpath(serverEntryPath);
      const canonicalUpstreamConfigPath = await realpath(upstreamConfigPath);
      const canonicalNodeCommand = await realpath(process.execPath);
      const installed = installMorrowClient(options);
      expect(installed).toMatchObject({ scope: "user", path: configurationPath, changed: true });
      expect(JSON.parse(await readFile(configurationPath, "utf8"))).toEqual({
        mcpServers: {
          morrow: {
            type: "stdio",
            command: canonicalNodeCommand,
            args: [canonicalServerEntryPath],
            cwd: canonicalRepositoryRoot,
            env: { MORROW_UPSTREAMS_FILE: canonicalUpstreamConfigPath },
          },
        },
      });
      expect((await stat(configurationPath)).mode & 0o777).toBe(0o600);
      expect(installMorrowClient(options)).toMatchObject({ changed: false });

      const conflicting = `${JSON.stringify({
        mcpServers: { morrow: { command: "someone-elses-morrow" } },
      }, null, 2)}\n`;
      await writeFile(configurationPath, conflicting, "utf8");
      expect(() => installMorrowClient(options)).toThrow(/Refusing to replace existing Morrow server morrow/);
      expect(await readFile(configurationPath, "utf8")).toBe(conflicting);
    } finally {
      if (originalHome === undefined) delete process.env.HOME;
      else process.env.HOME = originalHome;
      if (originalUserProfile === undefined) delete process.env.USERPROFILE;
      else process.env.USERPROFILE = originalUserProfile;
      await rm(directory, { recursive: true, force: true });
    }
  });

  it("writes the recorded Codex scope decision and Claude Desktop locations into the generated files", () => {
    const repositoryRoot = resolve("/tmp/morrow-scope-copy");
    const bundle = buildClientConfigBundle({
      repositoryRoot,
      upstreamConfigPath: join(repositoryRoot, "morrow.upstreams.json"),
      serverEntryPath: join(repositoryRoot, "packages", "mcp-server", "dist", "index.js"),
      nodeCommand: "/usr/local/bin/node",
    });

    for (const name of ["install.posix.sh", "install.powershell.ps1"]) {
      const script = fileContent(bundle, name);
      expect(script).toContain("read ~/.codex/config.toml");
      expect(script).toContain("morrow mcp install codex --scope user");
      expect(script).toContain("A project .codex/config.toml loads only in a project you have marked trusted.");
    }

    const readmeText = fileContent(bundle, "README.txt");
    expect(readmeText).toContain("merge into ~/.codex/config.toml");
    expect(readmeText).toContain("marked trusted");
    expect(readmeText).toContain("Library/Application Support/Claude on macOS");
    expect(readmeText).toContain("%APPDATA%\\Claude on Windows");
  });

  it("tells the person what each written location still needs, and says nothing when it needs nothing", () => {
    expect(morrowClientConfigNotes({ client: "codex", scope: "project", platform: "darwin" }))
      .toEqual([expect.stringContaining("marked trusted")]);
    expect(morrowClientConfigNotes({ client: "codex", scope: "project", platform: "darwin" })[0])
      .toContain("--scope user");
    expect(morrowClientConfigNotes({ client: "codex", scope: "user", platform: "darwin" })).toEqual([]);

    const windowsDesktop = morrowClientConfigNotes({ client: "claude-desktop", scope: "user", platform: "win32" });
    expect(windowsDesktop).toHaveLength(1);
    expect(windowsDesktop[0]).toContain("no Windows computer has confirmed a Morrow write here");
    expect(windowsDesktop[0]).toContain("Edit Config");
    expect(windowsDesktop[0]).not.toMatch(/Morrow confirmed|on a real Windows computer/);
    expect(morrowClientConfigNotes({ client: "claude-desktop", scope: "user", platform: "darwin" })).toEqual([]);
    expect(morrowClientConfigNotes({ client: "claude-code", scope: "project", platform: "win32" })).toEqual([]);
  });

  it("writes a user-scope Cursor file and refuses an undocumented VS Code user-profile path", async () => {
    const directory = await mkdtemp(join(tmpdir(), "morrow-client-editor-user-"));
    const repositoryRoot = join(directory, "repo");
    const serverEntryPath = join(repositoryRoot, "packages", "mcp-server", "dist", "index.js");
    const upstreamConfigPath = join(repositoryRoot, "morrow.upstreams.json");
    const home = join(directory, "home");
    const originalHome = process.env.HOME;
    const originalUserProfile = process.env.USERPROFILE;
    const options = {
      repositoryRoot,
      upstreamConfigPath,
      serverEntryPath,
      nodeCommand: process.execPath,
      scope: "user" as const,
    };
    try {
      await mkdir(join(repositoryRoot, "packages", "mcp-server", "dist"), { recursive: true });
      await mkdir(home, { recursive: true });
      await writeFile(serverEntryPath, "console.error('fixture');\n", "utf8");
      await writeFile(upstreamConfigPath, "{}\n", "utf8");
      process.env.HOME = home;
      process.env.USERPROFILE = home;

      const cursor = installMorrowClient({ ...options, client: "cursor" });
      expect(cursor).toMatchObject({ scope: "user", path: join(home, ".cursor", "mcp.json"), changed: true });
      expect(JSON.parse(await readFile(cursor.path, "utf8")))
        .toMatchObject({ mcpServers: { morrow: { args: [await realpath(serverEntryPath)] } } });

      expect(() => installMorrowClient({ ...options, client: "vscode" }))
        .toThrow(/MCP: Open User Configuration/);
      await expect(stat(join(home, ".vscode", "mcp.json"))).rejects.toThrow();
    } finally {
      if (originalHome === undefined) delete process.env.HOME;
      else process.env.HOME = originalHome;
      if (originalUserProfile === undefined) delete process.env.USERPROFILE;
      else process.env.USERPROFILE = originalUserProfile;
      await rm(directory, { recursive: true, force: true });
    }
  });

  it("explains local setup, one-app installation, and course connection state while preserving JSON diagnostics", async () => {
    const directory = await mkdtemp(join(tmpdir(), "morrow-client-cli-"));
    const repositoryRoot = join(directory, "repo");
    const serverEntryPath = join(repositoryRoot, "packages", "mcp-server", "dist", "index.js");
    const upstreamConfigPath = join(repositoryRoot, "morrow.upstreams.json");
    const cliPath = fileURLToPath(new URL("../dist/cli.js", import.meta.url));
    try {
      await mkdir(join(repositoryRoot, "packages", "mcp-server", "dist"), { recursive: true });
      await mkdir(join(repositoryRoot, "packages", "canvas-connector-mcp", "dist"), { recursive: true });
      await mkdir(join(repositoryRoot, "artifacts", "canvas-api"), { recursive: true });
      await mkdir(join(repositoryRoot, "connector", "extension"), { recursive: true });
      await writeFile(serverEntryPath, "console.error('fixture');\n", "utf8");
      await writeFile(join(repositoryRoot, "packages", "canvas-connector-mcp", "dist", "index.js"), "console.error('fixture');\n", "utf8");
      await writeFile(join(repositoryRoot, "artifacts", "canvas-api", "canvas-api-catalog.json"), "{}\n", "utf8");
      await writeFile(join(repositoryRoot, "connector", "extension", "manifest.json"), "{}\n", "utf8");
      const setup = spawnSync(process.execPath, [
        cliPath, "setup", "--repository", repositoryRoot,
      ], { encoding: "utf8" });
      expect(setup.status).toBe(0);
      expect(setup.stdout).toContain("Morrow's local settings are ready.");
      expect(setup.stdout).toContain("This step does not connect a course.");
      expect(setup.stdout).toContain("share one local course connection");
      expect(setup.stdout).toContain("chrome://extensions");
      expect(setup.stdout).toContain("Open or restart that assistant before you use the extension.");
      expect(setup.stdout).not.toContain('"schema"');

      const setupJson = spawnSync(process.execPath, [
        cliPath, "setup", "--json", "--repository", repositoryRoot,
      ], { encoding: "utf8" });
      expect(setupJson.status).toBe(0);
      expect(JSON.parse(setupJson.stdout)).toMatchObject({
        schema: "morrow.setup.v1",
        path: upstreamConfigPath,
        credentialsCopied: false,
      });

      const stateDirectory = join(directory, "Morrow State");
      await mkdir(stateDirectory, { recursive: true });
      const consumerUpstreamsPath = join(stateDirectory, "morrow.upstreams.json");
      const consumerSetup = spawnSync(process.execPath, [
        cliPath, "setup", "--json", "--force", "--repository", repositoryRoot,
        "--upstreams", consumerUpstreamsPath, "--state-directory", stateDirectory,
      ], { encoding: "utf8" });
      expect(consumerSetup.status).toBe(0);
      const canonicalStateDirectory = await realpath(stateDirectory);
      expect(JSON.parse(consumerSetup.stdout)).toMatchObject({
        path: consumerUpstreamsPath,
        stateDirectory: canonicalStateDirectory,
      });
      expect(JSON.parse(await readFile(consumerUpstreamsPath, "utf8"))).toMatchObject({
        upstreams: [{ env: { MORROW_CANVAS_CONNECTOR_STATE: join(canonicalStateDirectory, "canvas-connector.json") } }],
        operationJournal: { path: join(canonicalStateDirectory, "morrow.sqlite3") },
        privacy: { learnerVaultPath: join(canonicalStateDirectory, "learner-vault.json") },
      });

      const invalidState = spawnSync(process.execPath, [
        cliPath, "setup", "--repository", repositoryRoot, "--state-directory", "relative-state",
      ], { encoding: "utf8" });
      expect(invalidState.status).toBe(1);
      expect(invalidState.stderr).toContain("stateDirectory must be an absolute path");

      const install = spawnSync(process.execPath, [
        cliPath, "mcp", "install", "gemini", "--repository", repositoryRoot,
      ], { encoding: "utf8" });
      expect(install.status).toBe(0);
      expect(install.stdout).toContain("Morrow configuration was installed for Gemini CLI.");
      expect(install.stdout).toContain("did not open or test the assistant");
      expect(install.stdout).toContain("You do not open a separate Morrow application");
      expect(install.stdout).not.toContain("scope=project");

      const codexProjectInstall = spawnSync(process.execPath, [
        cliPath, "mcp", "install", "codex", "--repository", repositoryRoot,
      ], { encoding: "utf8" });
      expect(codexProjectInstall.status).toBe(0);
      expect(codexProjectInstall.stdout).toContain("Morrow configuration was installed for ChatGPT or Codex.");
      expect(codexProjectInstall.stdout).toContain("only in a project you have marked trusted");
      expect(codexProjectInstall.stdout).toContain("--scope user");

      const desktopRefusal = spawnSync(process.execPath, [
        cliPath, "mcp", "install", "claude-desktop", "--repository", repositoryRoot,
      ], { encoding: "utf8" });
      expect(desktopRefusal.status).toBe(1);
      expect(desktopRefusal.stderr).toContain("Claude Desktop reads one configuration file");
      expect(desktopRefusal.stderr).toContain("Run the same command with --scope user.");
      expect(desktopRefusal.stderr).not.toContain("TypeError");

      const clientProject = join(directory, "assistant-project");
      await mkdir(clientProject, { recursive: true });
      const projectInstall = spawnSync(process.execPath, [
        cliPath, "mcp", "install", "claude", "--repository", repositoryRoot,
        "--client-project", clientProject,
      ], { encoding: "utf8" });
      expect(projectInstall.status).toBe(0);
      const canonicalServerEntryPath = await realpath(serverEntryPath);
      const canonicalUpstreamConfigPath = await realpath(upstreamConfigPath);
      expect(JSON.parse(await readFile(join(clientProject, ".mcp.json"), "utf8")))
        .toMatchObject({
          mcpServers: {
            morrow: {
              cwd: await realpath(clientProject),
              args: [canonicalServerEntryPath],
              env: { MORROW_UPSTREAMS_FILE: canonicalUpstreamConfigPath },
            },
          },
        });

      const editorProject = join(directory, "editor-project");
      await mkdir(editorProject, { recursive: true });
      const cursorInstall = spawnSync(process.execPath, [
        cliPath, "mcp", "install", "cursor", "--repository", repositoryRoot,
        "--client-project", editorProject,
      ], { encoding: "utf8" });
      expect(cursorInstall.status).toBe(0);
      expect(cursorInstall.stdout).toContain("Morrow configuration was installed for Cursor.");
      expect(JSON.parse(await readFile(join(editorProject, ".cursor", "mcp.json"), "utf8")))
        .toMatchObject({
          mcpServers: {
            morrow: { type: "stdio", args: [canonicalServerEntryPath], env: { MORROW_UPSTREAMS_FILE: canonicalUpstreamConfigPath } },
          },
        });

      const vscodeInstall = spawnSync(process.execPath, [
        cliPath, "mcp", "install", "vscode", "--repository", repositoryRoot,
        "--client-project", editorProject,
      ], { encoding: "utf8" });
      expect(vscodeInstall.status).toBe(0);
      expect(vscodeInstall.stdout).toContain("Morrow configuration was installed for VS Code.");
      expect(JSON.parse(await readFile(join(editorProject, ".vscode", "mcp.json"), "utf8")))
        .toMatchObject({
          servers: {
            morrow: { type: "stdio", cwd: await realpath(editorProject), args: [canonicalServerEntryPath] },
          },
        });

      const vscodeUserInstall = spawnSync(process.execPath, [
        cliPath, "mcp", "install", "vscode", "--scope", "user", "--repository", repositoryRoot,
      ], { encoding: "utf8" });
      expect(vscodeUserInstall.status).toBe(1);
      expect(vscodeUserInstall.stderr).toContain("MCP: Open User Configuration");

      const consumerHome = join(directory, "consumer-home");
      const materials = join(directory, "Morrow Materials");
      await mkdir(consumerHome, { recursive: true });
      await mkdir(materials, { recursive: true });
      const userInstall = spawnSync(process.execPath, [
        cliPath, "mcp", "install", "codex", "--scope", "user", "--repository", repositoryRoot,
        "--workspace-root", materials,
      ], { encoding: "utf8", env: { ...process.env, HOME: consumerHome, USERPROFILE: consumerHome } });
      expect(userInstall.status).toBe(0);
      expect(await readFile(join(consumerHome, ".codex", "config.toml"), "utf8"))
        .toContain(`cwd = ${JSON.stringify(await realpath(materials))}`);

      const invalidWorkspace = spawnSync(process.execPath, [
        cliPath, "mcp", "install", "codex", "--scope", "user", "--repository", repositoryRoot,
        "--workspace-root", "relative-materials",
      ], { encoding: "utf8", env: { ...process.env, HOME: join(directory, "relative-home"), USERPROFILE: join(directory, "relative-home") } });
      expect(invalidWorkspace.status).toBe(1);
      expect(invalidWorkspace.stderr).toContain("workspaceRoot must be an absolute path");

      const doctorText = spawnSync(process.execPath, [
        cliPath, "doctor", "--repository", repositoryRoot, "--upstreams", upstreamConfigPath,
      ], { encoding: "utf8" });
      expect(doctorText.status).toBe(0);
      expect(doctorText.stdout).toContain("Morrow troubleshooting check.");
      expect(doctorText.stdout).toContain("Morrow service: did not become ready.");
      expect(doctorText.stdout).toContain("Course connection:");
      expect(doctorText.stdout).not.toContain('"schema"');

      const doctor = spawnSync(process.execPath, [
        cliPath, "doctor", "--json", "--repository", repositoryRoot, "--upstreams", upstreamConfigPath,
      ], { encoding: "utf8" });
      expect(doctor.status).toBe(0);
      expect(JSON.parse(doctor.stdout)).toMatchObject({
        schema: "morrow.doctor.v1",
        projectScopeDefault: true,
        upstreamConfigExists: true,
        runtime: {
          attempted: true,
          ready: false,
          reason: "runtime_probe_failed",
        },
      });

      const profile = spawnSync(process.execPath, [
        cliPath, "profile", "show", "--json", "--repository", repositoryRoot, "--upstreams", upstreamConfigPath,
      ], { encoding: "utf8" });
      expect(profile.status).toBe(0);
      expect(JSON.parse(profile.stdout)).toMatchObject({ schema: "morrow.profile-status.v1" });

      const invalidResume = spawnSync(process.execPath, [
        cliPath, "batch", "resume", "bat:example", "--json", "--repository", repositoryRoot,
        "--upstreams", upstreamConfigPath,
      ], { encoding: "utf8" });
      expect(invalidResume.status).toBe(1);
      expect(invalidResume.stderr).toContain("batch resume requires --course-set-digest");

      const inspector = spawnSync(process.execPath, [
        cliPath, "mcp", "print-config", "inspector", "--json", "--repository", repositoryRoot,
        "--upstreams", upstreamConfigPath, "--server-entry", serverEntryPath,
      ], { encoding: "utf8" });
      expect(inspector.status).toBe(0);
      expect(JSON.parse(inspector.stdout)).toMatchObject({
        schema: "morrow.inspector-config.v1",
        transport: "stdio",
        env: { MORROW_UPSTREAMS_FILE: upstreamConfigPath },
      });
    } finally {
      await rm(directory, { recursive: true, force: true });
    }
  }, 60_000);

  it("makes doctor report live Morrow runtime readiness", () => {
    const repositoryRoot = fileURLToPath(new URL("../../..", import.meta.url));
    const cliPath = fileURLToPath(new URL("../dist/cli.js", import.meta.url));
    const serverEntryPath = join(repositoryRoot, "packages", "mcp-server", "dist", "index.js");
    const upstreamConfigPath = join(repositoryRoot, "morrow.upstreams.sandbox.example.json");
    const doctor = spawnSync(process.execPath, [
      cliPath,
      "doctor",
      "--json",
      "--repository",
      repositoryRoot,
      "--upstreams",
      upstreamConfigPath,
      "--server-entry",
      serverEntryPath,
    ], {
      encoding: "utf8",
      env: {
        ...process.env,
        MORROW_SANDBOX_ESTATE_PATH: ":memory:",
        MORROW_SANDBOX_STATE_PATH: ":memory:",
      },
    });
    expect(doctor.status).toBe(0);
    expect(JSON.parse(doctor.stdout)).toMatchObject({
      schema: "morrow.doctor.v1",
      runtime: {
        attempted: true,
        ready: true,
        profile: "sandbox",
        publicToolCount: 3,
      },
    });
  }, 20_000);

  it.skipIf(process.platform === "win32")("bounds stalled PATH checks, checks the other clients, and reclaims the process tree", async () => {
    const directory = await mkdtemp(join(tmpdir(), "morrow-doctor-path-"));
    const parentPidPath = join(directory, "parent.pid");
    const descendantPidPath = join(directory, "descendant.pid");
    const checkedPath = join(directory, "checked.txt");
    const stalled = `#!/usr/bin/env node
const fs = require("node:fs");
const { spawn } = require("node:child_process");
const descendant = spawn(process.execPath, ["-e", "process.on('SIGTERM', () => {}); setInterval(() => {}, 1000)"], { stdio: "ignore" });
fs.writeFileSync(process.env.MORROW_DOCTOR_PARENT_PID, String(process.pid));
fs.writeFileSync(process.env.MORROW_DOCTOR_DESCENDANT_PID, String(descendant.pid));
process.on("SIGTERM", () => {});
setInterval(() => {}, 1000);
`;
    const available = `#!/usr/bin/env node
require("node:fs").appendFileSync(process.env.MORROW_DOCTOR_CHECKED, require("node:path").basename(process.argv[1]) + "\\n");
`;
    const alive = (pid: number): boolean => {
      try { process.kill(pid, 0); return true; } catch { return false; }
    };
    const waitUntilDead = async (pid: number): Promise<boolean> => {
      const deadline = Date.now() + 2_000;
      while (Date.now() < deadline) {
        if (!alive(pid)) return true;
        await new Promise((resolveWait) => setTimeout(resolveWait, 25));
      }
      return !alive(pid);
    };

    let parentPid = 0;
    let descendantPid = 0;
    try {
      await writeFile(join(directory, "codex"), stalled, { mode: 0o700 });
      await writeFile(join(directory, "claude"), available, { mode: 0o700 });
      await writeFile(join(directory, "gemini"), available, { mode: 0o700 });
      const cliPath = fileURLToPath(new URL("../dist/cli.js", import.meta.url));
      const startedAt = Date.now();
      const result = spawnSync(process.execPath, [
        cliPath, "doctor", "--json", "--repository", directory,
        "--upstreams", join(directory, "missing-upstreams.json"),
        "--server-entry", join(directory, "missing-server.js"),
      ], {
        encoding: "utf8",
        timeout: 10_000,
        env: {
          ...process.env,
          PATH: `${directory}${delimiter}${process.env.PATH || ""}`,
          MORROW_DOCTOR_PARENT_PID: parentPidPath,
          MORROW_DOCTOR_DESCENDANT_PID: descendantPidPath,
          MORROW_DOCTOR_CHECKED: checkedPath,
        },
      });
      const elapsedMs = Date.now() - startedAt;
      expect(result.error).toBeUndefined();
      expect(result.status).toBe(0);
      expect(elapsedMs).toBeLessThan(8_000);
      expect(JSON.parse(result.stdout).clients).toEqual({ codex: false, claude: true, gemini: true });
      expect((await readFile(checkedPath, "utf8")).trim().split("\n").sort()).toEqual(["claude", "gemini"]);
      parentPid = Number(await readFile(parentPidPath, "utf8"));
      descendantPid = Number(await readFile(descendantPidPath, "utf8"));
      expect(await waitUntilDead(parentPid)).toBe(true);
      expect(await waitUntilDead(descendantPid)).toBe(true);
    } finally {
      for (const pid of [parentPid, descendantPid]) {
        if (Number.isSafeInteger(pid) && pid > 0 && alive(pid)) {
          try { process.kill(pid, "SIGKILL"); } catch {}
        }
      }
      await rm(directory, { recursive: true, force: true });
    }
  }, 20_000);
});

/**
 * Windows ignores the file mode Morrow sets, so without an explicit access list
 * a configuration Morrow writes inside a project directory that other accounts
 * can read is readable by those accounts, while Morrow reports a private write.
 * No computer running these tests can create a Windows access list, so what is
 * proven here is Morrow's own decision around one: the exact command, that the
 * restriction is applied before any content exists, and that a computer which
 * cannot apply it is left with nothing Morrow wrote.
 */
describe("CLI MCP operation bounds", () => {
  // A raw stdio JSON-RPC peer that stops settling requests at one chosen
  // point, ignores SIGTERM, and records its pid so the test can prove the
  // command reclaimed it.
  const STALLED_PEER = `
const fs = require("node:fs");
const mode = process.env.MORROW_STALLED_PEER_MODE;
fs.writeFileSync(process.env.MORROW_STALLED_PEER_PID_FILE, String(process.pid));
process.on("SIGTERM", () => {});
let pending = "";
process.stdin.setEncoding("utf8");
process.stdin.on("data", (chunk) => {
  pending += chunk;
  let newline;
  while ((newline = pending.indexOf("\\n")) >= 0) {
    const line = pending.slice(0, newline);
    pending = pending.slice(newline + 1);
    if (!line.trim()) continue;
    const message = JSON.parse(line);
    if (message.method === "initialize" && mode === "stall-tool") {
      process.stdout.write(JSON.stringify({ jsonrpc: "2.0", id: message.id, result: {
        protocolVersion: message.params.protocolVersion,
        capabilities: { tools: {} },
        serverInfo: { name: "stalled-peer", version: "1.0.0" },
      } }) + "\\n");
    }
  }
});
setInterval(() => {}, 1000);
`;

  async function stalledPeerCommand(mode: string): Promise<{ readonly status: number | null; readonly stderr: string; readonly elapsedMs: number; readonly peerPid: number }> {
    const directory = await mkdtemp(join(tmpdir(), "morrow-cli-stalled-peer-"));
    try {
      const peerPath = join(directory, "stalled-peer.cjs");
      const pidFile = join(directory, "peer.pid");
      const upstreamConfigPath = join(directory, "upstreams.json");
      await writeFile(peerPath, STALLED_PEER, "utf8");
      await writeFile(upstreamConfigPath, "{}\n", "utf8");
      const cliPath = fileURLToPath(new URL("../dist/cli.js", import.meta.url));
      const startedAt = Date.now();
      const result = spawnSync(process.execPath, [
        cliPath, "backend", "status", "--json",
        "--repository", directory, "--upstreams", upstreamConfigPath, "--server-entry", peerPath,
        "--startup-timeout", "1", "--tool-timeout", "1",
      ], {
        encoding: "utf8",
        timeout: 20_000,
        env: { ...process.env, MORROW_STALLED_PEER_MODE: mode, MORROW_STALLED_PEER_PID_FILE: pidFile },
      });
      const elapsedMs = Date.now() - startedAt;
      const peerPid = Number(await readFile(pidFile, "utf8").catch(() => "0"));
      return { status: result.status, stderr: `${result.stderr}${result.error ? `\n${result.error.message}` : ""}`, elapsedMs, peerPid };
    } finally {
      await rm(directory, { recursive: true, force: true });
    }
  }

  const alive = (pid: number): boolean => {
    try { process.kill(pid, 0); return true; } catch { return false; }
  };

  it.each([
    ["stall-initialize", /MCP initialization did not settle within 1000 ms/],
    ["stall-tool", /MCP tool morrow_health did not settle within 1000 ms/],
  ])("settles a %s peer within the owned deadline and reclaims its process", async (mode, message) => {
    const { status, stderr, elapsedMs, peerPid } = await stalledPeerCommand(mode);
    expect(stderr).toMatch(message);
    expect(status).toBe(1);
    expect(elapsedMs).toBeLessThan(15_000);
    expect(peerPid).toBeGreaterThan(0);
    expect(alive(peerPid)).toBe(false);
  }, 30_000);
});

describe("private file restriction", () => {
  const succeeds = () => ({ status: 0, stdout: "restricted\n" });

  it.skipIf(process.platform === "win32")("enforces POSIX mode and verifies macOS ACL removal", async () => {
    const directory = await mkdtemp(join(tmpdir(), "morrow-posix-private-"));
    const path = join(directory, "config.json");
    try {
      await writeFile(path, "{}\n", { mode: 0o666 });
      for (const platform of ["linux", "freebsd"]) {
        const calls: string[] = [];
        restrictToCurrentAccount(path, { platform, run: (command) => {
          calls.push(command);
          return succeeds();
        } });
        expect(calls).toEqual([]);
        expect((await stat(path)).mode & 0o777).toBe(0o600);
      }
      const calls: string[] = [];
      restrictToCurrentAccount(path, { platform: "darwin", run: (command) => {
        calls.push(command);
        return command === "/bin/ls"
          ? { status: 0, stdout: "-rw------- 1 user staff 3 Sep 13 00:00 config.json\n" }
          : { status: 0, stdout: "" };
      } });
      expect(calls).toEqual(["/bin/chmod", "/bin/ls"]);
      expect(() => restrictToCurrentAccount(path, {
        platform: "darwin",
        run: (command) => command === "/bin/ls"
          ? { status: 0, stdout: "-rw-------+ 1 user staff 3 Sep 13 00:00 config.json\n 0: group:everyone allow read\n" }
          : { status: 0, stdout: "" },
      })).toThrow(/access-control list/);
    } finally {
      await rm(directory, { recursive: true, force: true });
    }
  });

  it("restricts a Windows file to this account, SYSTEM and Administrators, with inheritance off", () => {
    const target = "C:\\Users\\instructor\\Morrow projects\\.mcp.json";
    const { command, args } = windowsPrivateFileCommand(target);
    expect(command.endsWith("\\System32\\WindowsPowerShell\\v1.0\\powershell.exe")).toBe(true);
    expect(args.slice(0, 5)).toEqual(["-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-Command"]);
    const script = args[5]!;
    // The path travels as base64 UTF-16, so no shell quoting rule can change
    // which file is restricted, and the raw path never reaches a command line.
    const encoded = /FromBase64String\('([A-Za-z0-9+/=]+)'\)/.exec(script)?.[1];
    expect(encoded).toBeTruthy();
    expect(Buffer.from(encoded!, "base64").toString("utf16le")).toBe(target);
    expect(script).not.toContain(target);
    // Replace the list rather than add to it, so a readable parent directory
    // cannot pass its access on to the file Morrow wrote inside it.
    expect(script).toContain("$acl.SetAccessRuleProtection($true, $false)");
    expect(script).toContain("$identity.Value");
    expect(script).toContain("'S-1-5-18'");
    expect(script).toContain("'S-1-5-32-544'");
    expect(script).toContain("[IO.File]::SetAccessControl($target, $acl)");
    // These are the three principals installer/main.cjs already counts as
    // private, so a file restricted here is one the release gate calls private.
    expect(script).not.toContain("S-1-1-0");     // Everyone
    expect(script).not.toContain("S-1-5-11");    // Authenticated Users
  });

  it("accepts only a Windows restriction that reported success", () => {
    const path = "C:\\Users\\instructor\\.codex\\config.toml";
    expect(() => restrictToCurrentAccount(path, { platform: "win32", run: succeeds })).not.toThrow();
    const refusals: { readonly label: string; readonly run: () => never | ReturnType<typeof succeeds> }[] = [
      { label: "a non-zero exit", run: () => ({ status: 1, stdout: "" }) },
      { label: "no answer at all", run: () => ({ status: 0, stdout: "" }) },
      { label: "an answer Morrow did not ask for", run: () => ({ status: 0, stdout: "ok" }) },
      { label: "a command that could not start", run: () => ({ status: null, stdout: "", error: new Error("ENOENT") }) },
      { label: "a runner that threw", run: () => { throw new Error("spawn failed"); } },
    ];
    for (const refusal of refusals) {
      expect(() => restrictToCurrentAccount(path, { platform: "win32", run: refusal.run as never }), refusal.label)
        .toThrow(/could not restrict it to this Windows account/);
    }
  });

  it("writes nothing at all when the file cannot be made private", async () => {
    const directory = await mkdtemp(join(tmpdir(), "morrow-private-file-"));
    try {
      const target = join(directory, "mcp.json");
      const original = `${JSON.stringify({ mcpServers: { "another-server": { command: "/usr/local/bin/other" } } }, null, 2)}\n`;
      await writeFile(target, original, "utf8");
      const failing = () => ({ status: 1, stdout: "" });

      expect(() => writePrivateLocalFile(target, "replacement\n", { platform: "win32", run: failing }))
        .toThrow(/could not restrict it to this Windows account/);
      expect(await readFile(target, "utf8")).toBe(original);
      expect((await readdir(directory)).sort()).toEqual(["mcp.json"]);

      const fresh = join(directory, "new", "settings.json");
      expect(() => writePrivateLocalFile(fresh, "content\n", { platform: "win32", run: failing }))
        .toThrow(/could not restrict it to this Windows account/);
      await expect(stat(fresh)).rejects.toThrow();
      expect(await readdir(join(directory, "new"))).toEqual([]);

      // The restriction is applied to the temporary file, before it holds
      // anything and before it replaces anything.
      const restricted: string[] = [];
      writePrivateLocalFile(target, "replacement\n", {
        platform: "win32",
        run: (_command, args) => {
          const encoded = /FromBase64String\('([A-Za-z0-9+/=]+)'\)/.exec(args[5] || "")?.[1] || "";
          restricted.push(Buffer.from(encoded, "base64").toString("utf16le"));
          return succeeds();
        },
      });
      expect(await readFile(target, "utf8")).toBe("replacement\n");
      expect(restricted).toHaveLength(1);
      expect(restricted[0]!.startsWith(`${target}.tmp-`)).toBe(true);
      expect((await readdir(directory)).sort()).toEqual(["mcp.json", "new"]);
    } finally {
      await rm(directory, { recursive: true, force: true });
    }
  });

  it("refuses a temporary-file substitution before writing configuration bytes", async () => {
    const directory = await mkdtemp(join(tmpdir(), "morrow-private-file-race-"));
    const target = join(directory, "mcp.json");
    const displaced = join(directory, "displaced.tmp");
    let calls = 0;
    let refused = false;
    try {
      try {
        writePrivateLocalFile(target, "intended configuration\n", {
          platform: "win32",
          run: (_command, args) => {
            const encoded = /FromBase64String\('([A-Za-z0-9+/=]+)'\)/.exec(args[5] || "")?.[1] || "";
            const restrictedPath = Buffer.from(encoded, "base64").toString("utf16le");
            if (calls++ === 0) {
              renameSync(restrictedPath, displaced);
              writeFileSync(restrictedPath, "substituted configuration\n", { mode: 0o600 });
            }
            return { status: 0, stdout: "restricted\n" };
          },
        });
      } catch (error) {
        if (!/changed during private-file preparation/u.test(String((error as Error).message))) throw error;
        refused = true;
      }
      expect({
        refused,
        target: await readFile(target, "utf8").catch(() => null),
        displaced: await readFile(displaced, "utf8"),
      }).toEqual({ refused: true, target: null, displaced: "" });
    } finally {
      await rm(directory, { recursive: true, force: true });
    }
  });

  it("refuses and changes nothing when the final replace itself fails", async () => {
    if (process.platform !== "darwin") return;
    const directory = await mkdtemp(join(tmpdir(), "morrow-private-replace-"));
    const repositoryRoot = join(directory, "repo");
    const serverEntryPath = join(repositoryRoot, "packages", "mcp-server", "dist", "index.js");
    const upstreamConfigPath = join(repositoryRoot, "morrow.upstreams.json");
    const target = join(repositoryRoot, ".mcp.json");
    const original = `${JSON.stringify({ mcpServers: { other: { command: "/usr/local/bin/other" } } }, null, 2)}\n`;
    try {
      await mkdir(join(repositoryRoot, "packages", "mcp-server", "dist"), { recursive: true });
      await writeFile(serverEntryPath, "console.error('fixture');\n", "utf8");
      await writeFile(upstreamConfigPath, "{}\n", "utf8");
      await writeFile(target, original, "utf8");
      // A file the operating system will not let Morrow replace. Windows does
      // this whenever an assistant holds its own configuration open; macOS does
      // it on request, which is how the refusal is exercised at all.
      expect(spawnSync("chflags", ["uchg", target]).status).toBe(0);

      let failure: NodeJS.ErrnoException | undefined;
      try {
        installMorrowClient({
          repositoryRoot,
          upstreamConfigPath,
          serverEntryPath,
          nodeCommand: process.execPath,
          client: "claude-code",
          scope: "project",
        });
      } catch (error) {
        failure = error as NodeJS.ErrnoException;
      }
      // The refusal must be the replace itself, not an earlier check, or this
      // proves nothing about the state the failed replace leaves behind.
      const cause = (failure?.cause ?? failure) as NodeJS.ErrnoException | undefined;
      expect(cause?.syscall).toBe("rename");
      expect(["EPERM", "EACCES", "EBUSY"]).toContain(cause?.code);
      expect(["config_permission_denied", "config_busy"]).toContain(failure?.code);
      expect(await readFile(target, "utf8")).toBe(original);
      expect((await readdir(repositoryRoot)).filter((name) => name.includes(".tmp-"))).toEqual([]);
    } finally {
      spawnSync("chflags", ["nouchg", target]);
      await rm(directory, { recursive: true, force: true });
    }
  });
});

describe("writeClientConfigBundle", () => {
  it("writes local-only files atomically and refuses an accidental overwrite", async () => {
    const directory = await mkdtemp(join(tmpdir(), "morrow-client-config-"));
    const repositoryRoot = join(directory, "repo");
    const outputDirectory = join(repositoryRoot, ".morrow", "clients");
    const serverEntryPath = join(repositoryRoot, "packages", "mcp-server", "dist", "index.js");
    const upstreamConfigPath = join(repositoryRoot, "morrow.upstreams.json");
    try {
      await mkdir(join(repositoryRoot, "packages", "mcp-server", "dist"), { recursive: true });
      await writeFile(serverEntryPath, "console.error('fixture');\n", "utf8");
      await writeFile(upstreamConfigPath, "{}\n", "utf8");

      const bundle = writeClientConfigBundle({
        repositoryRoot,
        upstreamConfigPath,
        outputDirectory,
        serverEntryPath,
        nodeCommand: process.execPath,
      });
      expect(bundle.files).toHaveLength(11);
      const manifest = await readFile(join(outputDirectory, "manifest.json"), "utf8");
      expect(JSON.parse(manifest)).toMatchObject({
        schema: "morrow.client-config-manifest.v1",
        environmentNames: ["MORROW_UPSTREAMS_FILE"],
      });
      const names = bundle.files.map((entry) => entry.path);
      for (const name of names) {
        expect(await readFile(join(outputDirectory, name), "utf8"))
          .toBe(fileContent(bundle, name));
      }
      if (process.platform !== "win32") {
        expect((await stat(outputDirectory)).mode & 0o777).toBe(0o700);
        expect((await stat(join(outputDirectory, "manifest.json"))).mode & 0o777).toBe(0o600);
        expect((await stat(join(outputDirectory, "install.posix.sh"))).mode & 0o777).toBe(0o700);
      }
      expect(() => writeClientConfigBundle({
        repositoryRoot,
        upstreamConfigPath,
        outputDirectory,
        serverEntryPath,
      })).toThrow(/Refusing to overwrite/);
      const oldGeneration = Object.fromEntries(await Promise.all(names.map(async (name) => [
        name,
        await readFile(join(outputDirectory, name), "utf8"),
      ])));
      const otherWorkspace = join(repositoryRoot, "other-workspace");
      await mkdir(otherWorkspace);
      let restrictions = 0;
      expect(() => writeClientConfigBundle({
        repositoryRoot,
        upstreamConfigPath,
        outputDirectory,
        workspaceRoot: otherWorkspace,
        serverEntryPath,
        force: true,
        restriction: {
          platform: "win32",
          run: () => (++restrictions === 4
            ? { status: 1, stdout: "" }
            : { status: 0, stdout: "morrow-private-file-restricted" }),
        },
      })).toThrow(/could not restrict/);
      for (const name of names) {
        expect(await readFile(join(outputDirectory, name), "utf8")).toBe(oldGeneration[name]);
      }
      expect((await readdir(repositoryRoot)).some((name) => name.includes("clients.staging-"))).toBe(false);

      const replaced = writeClientConfigBundle({
        repositoryRoot,
        upstreamConfigPath,
        outputDirectory,
        workspaceRoot: otherWorkspace,
        serverEntryPath,
        force: true,
      });
      for (const name of names) {
        expect(await readFile(join(outputDirectory, name), "utf8")).toBe(fileContent(replaced, name));
      }
      expect(await readFile(join(outputDirectory, "manifest.json"), "utf8")).not.toBe(oldGeneration["manifest.json"]);
    } finally {
      await rm(directory, { recursive: true, force: true });
    }
  }, 60_000);
});

describe("existing configuration read bound", () => {
  it.skipIf(process.platform === "win32")("refuses a multiply linked configuration without changing its peer", async () => {
    const directory = await mkdtemp(join(tmpdir(), "morrow-client-config-link-"));
    try {
      const upstreamConfigPath = join(directory, "morrow.upstreams.json");
      const serverEntryPath = join(directory, "packages", "mcp-server", "dist", "index.js");
      await mkdir(dirname(serverEntryPath), { recursive: true });
      await writeFile(upstreamConfigPath, "{}\n");
      await writeFile(serverEntryPath, "// fixture entry\n");
      const options = {
        client: "claude-code" as const,
        scope: "project" as const,
        repositoryRoot: directory,
        upstreamConfigPath,
        serverEntryPath,
        nodeCommand: process.execPath,
      };
      const installed = installMorrowClient(options);
      const peer = join(directory, "shared-client-config.json");
      await link(installed.path, peer);
      await chmod(peer, 0o644);
      const before = await readFile(peer, "utf8");
      expect((await lstat(installed.path)).nlink).toBe(2);

      let refused = false;
      try {
        installMorrowClient(options);
      } catch (error) {
        if (!/single-link/u.test(String((error as Error).message))) throw error;
        refused = true;
      }
      expect({
        refused,
        targetMode: (await stat(installed.path)).mode & 0o777,
        peerMode: (await stat(peer)).mode & 0o777,
        targetContent: await readFile(installed.path, "utf8"),
        peerContent: await readFile(peer, "utf8"),
      }).toEqual({ refused: true, targetMode: 0o644, peerMode: 0o644, targetContent: before, peerContent: before });
    } finally {
      await rm(directory, { recursive: true, force: true });
    }
  });

  it("refuses to edit an existing configuration larger than 4 MiB instead of reading it whole", async () => {
    const directory = await mkdtemp(join(tmpdir(), "morrow-client-config-"));
    try {
      const repositoryRoot = directory;
      const upstreamConfigPath = join(directory, "morrow.upstreams.json");
      await writeFile(upstreamConfigPath, "{}\n");
      const serverEntry = join(directory, "packages", "mcp-server", "dist", "index.js");
      await mkdir(dirname(serverEntry), { recursive: true });
      await writeFile(serverEntry, "// fixture entry\n");
      const target = join(directory, ".codex", "config.toml");
      await mkdir(dirname(target), { recursive: true });
      await writeFile(target, "x".repeat(4 * 1024 * 1024 + 1));
      // User scope reads this account's home directory, so the test points
      // HOME at the sandbox for the duration of the call.
      const previousHome = process.env.HOME;
      const previousUserProfile = process.env.USERPROFILE;
      process.env.HOME = directory;
      process.env.USERPROFILE = directory;
      try {
        expect(() => installMorrowClient({
          client: "codex",
          scope: "user",
          repositoryRoot,
          upstreamConfigPath,
        })).toThrow(/not a regular file under 4 MiB/);
      } finally {
        if (previousHome === undefined) delete process.env.HOME;
        else process.env.HOME = previousHome;
        if (previousUserProfile === undefined) delete process.env.USERPROFILE;
        else process.env.USERPROFILE = previousUserProfile;
      }
      // The oversized file is untouched by the refusal.
      expect((await stat(target)).size).toBe(4 * 1024 * 1024 + 1);
    } finally {
      await rm(directory, { recursive: true, force: true });
    }
  });
});
