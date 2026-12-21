import { afterAll, beforeAll, expect, it, describe } from "vitest";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
// `resolve` from pathe (as used in src/_utils.ts) so the expectations match on Windows too.
import { isAbsolute, resolve } from "pathe";
import {
  doesDependencyExist,
  getWorkspaceArgs,
  parseDevEnginesPackageManager,
  parsePackageManagerField,
  readInstalledPackageJSON,
  readPackageJSONFromResolver,
  resolveOperationOptions,
} from "../src/_utils.ts";

describe("internal utils", () => {
  let root!: string;

  beforeAll(() => {
    root = realpathSync(mkdtempSync(join(tmpdir(), "nypm-test-")));
    mkdirSync(join(root, "project", "src"), { recursive: true });

    // scoped pure-ESM package whose `exports` only defines an `import`
    // condition - `ERR_PACKAGE_PATH_NOT_EXPORTED` from require.resolve
    const esmOnlyPkgDir = join(root, "project", "node_modules", "@scope", "esm-only");
    mkdirSync(esmOnlyPkgDir, { recursive: true });
    writeFileSync(
      join(esmOnlyPkgDir, "package.json"),
      JSON.stringify({
        name: "@scope/esm-only",
        version: "1.0.0",
        type: "module",
        exports: {
          ".": {
            types: "./dist/index.d.mts",
            import: "./dist/index.mjs",
          },
        },
        peerDependencies: { vue: "^3.0.0" },
      }),
    );

    // regular package - unscoped, with a plain main - installed higher up
    // in the tree to cover the parent-dir walk.
    const plainPkgDir = join(root, "node_modules", "plain-pkg");
    mkdirSync(plainPkgDir, { recursive: true });
    writeFileSync(
      join(plainPkgDir, "package.json"),
      JSON.stringify({ name: "plain-pkg", version: "2.0.0", main: "./index.js" }),
    );
    writeFileSync(join(plainPkgDir, "index.js"), "module.exports = {};");

    // package with a nested `cjs/package.json` type stub (as emitted by
    // tshy and similar dual-build tools). `require.resolve` lands on the
    // cjs entry, and a naive walk-up finds the stub before the real root.
    const stubbedPkgDir = join(root, "project", "node_modules", "stubbed-pkg");
    mkdirSync(join(stubbedPkgDir, "cjs"), { recursive: true });
    writeFileSync(
      join(stubbedPkgDir, "package.json"),
      JSON.stringify({
        name: "stubbed-pkg",
        version: "1.0.0",
        main: "./cjs/index.js",
        peerDependencies: { react: "^18.0.0" },
      }),
    );
    writeFileSync(join(stubbedPkgDir, "cjs", "package.json"), `{"type":"commonjs"}`);
    writeFileSync(join(stubbedPkgDir, "cjs", "index.js"), "module.exports = {};");
  });

  afterAll(() => {
    rmSync(root, { recursive: true, force: true });
  });

  describe("readInstalledPackageJSON", () => {
    it("reads package.json of a pure-ESM package without tripping on exports", async () => {
      const pkg = await readInstalledPackageJSON("@scope/esm-only", join(root, "project", "src"));
      expect(pkg?.name).toBe("@scope/esm-only");
      expect(pkg?.peerDependencies).toEqual({ vue: "^3.0.0" });
    });

    it("walks parent directories to locate a hoisted package", async () => {
      const pkg = await readInstalledPackageJSON("plain-pkg", join(root, "project", "src"));
      expect(pkg?.name).toBe("plain-pkg");
      expect(pkg?.version).toBe("2.0.0");
    });

    it("returns null when the package is not installed", async () => {
      const pkg = await readInstalledPackageJSON("does-not-exist", join(root, "project"));
      expect(pkg).toBeNull();
    });

    it("recovers the real root package.json when a nested cjs stub would shadow it", async () => {
      const pkg = await readInstalledPackageJSON("stubbed-pkg", join(root, "project", "src"));
      expect(pkg?.name).toBe("stubbed-pkg");
      expect(pkg?.peerDependencies).toEqual({ react: "^18.0.0" });
    });
  });

  describe("readPackageJSONFromResolver", () => {
    it("resolves a package via Node's native resolver", async () => {
      // vitest is a devDependency of this repo and has a well-formed main
      // export reachable from `createRequire`.
      const _require = createRequire(join(process.cwd(), "_.js"));
      const pkg = await readPackageJSONFromResolver(_require, "vitest");
      expect(pkg?.name).toBe("vitest");
    });

    it("returns null for an unresolvable package", async () => {
      const _require = createRequire(join(process.cwd(), "_.js"));
      const pkg = await readPackageJSONFromResolver(_require, "definitely-not-installed-xyz");
      expect(pkg).toBeNull();
    });

    it("returns a nested package.json stub when one sits between entry and root", async () => {
      // Documents the name-mismatch footgun: require.resolve lands on
      // `cjs/index.js`, and the includeParentDirs walk returns the
      // `cjs/package.json` type stub before reaching the real root.
      // Callers must detect this (pkg.name !== pkgName) and fall back to
      // readInstalledPackageJSON.
      const projectDir = join(root, "project");
      const _require = createRequire(join(projectDir, "_.js"));
      const pkg = await readPackageJSONFromResolver(_require, "stubbed-pkg");
      expect(pkg?.name).toBeUndefined();
      expect(pkg?.peerDependencies).toBeUndefined();
    });
  });

  describe("resolveOperationOptions", () => {
    it("resolved package manager by name", async () => {
      const r = await resolveOperationOptions({ packageManager: "yarn" });
      expect(r.packageManager.name).toBe("yarn");
    });

    it("keeps the detected version of a package manager resolved by name", async () => {
      const cwd = join(import.meta.dirname, "fixtures/yarn-berry-workspace");
      const yarn = await resolveOperationOptions({ cwd, packageManager: "yarn", workspace: true });
      expect(yarn.packageManager.majorVersion).toBe("3");
      expect(getWorkspaceArgs(yarn)).toEqual([]);

      const npm = await resolveOperationOptions({ cwd, packageManager: "npm" });
      expect(npm.packageManager.name).toBe("npm");
      expect(npm.packageManager.majorVersion).toBeUndefined();
    });

    it.each([
      ["has no version", '{"packageManager":"yarn"}'],
      ["is malformed", "{"],
    ])("falls back to the static entry when package.json %s", async (_, packageJSON) => {
      const cwd = mkdtempSync(join(tmpdir(), "nypm-pm-"));
      try {
        writeFileSync(join(cwd, "package.json"), packageJSON);
        const r = await resolveOperationOptions({ cwd, packageManager: "yarn", workspace: true });
        expect(r.packageManager.name).toBe("yarn");
        expect(getWorkspaceArgs(r)).toEqual(["-W"]);
      } finally {
        rmSync(cwd, { recursive: true, force: true });
      }
    });

    it("resolves a relative cwd to an absolute path", async () => {
      const previousCwd = process.cwd();
      process.chdir(root);
      try {
        const r = await resolveOperationOptions({ cwd: "./project", packageManager: "npm" });
        expect(isAbsolute(r.cwd)).toBe(true);
        expect(r.cwd).toBe(resolve(root, "project"));
      } finally {
        process.chdir(previousCwd);
      }
    });
  });

  describe("doesDependencyExist", () => {
    it("finds a dependency installed under an absolute cwd", () => {
      expect(doesDependencyExist("stubbed-pkg", { cwd: join(root, "project") })).toBe(true);
    });

    it("finds a dependency when cwd is relative", () => {
      const previousCwd = process.cwd();
      process.chdir(root);
      try {
        expect(doesDependencyExist("stubbed-pkg", { cwd: "./project" })).toBe(true);
      } finally {
        process.chdir(previousCwd);
      }
    });

    it("returns false for a dependency that is not installed", () => {
      expect(
        doesDependencyExist("definitely-not-installed-xyz", { cwd: join(root, "project") }),
      ).toBe(false);
    });

    it("returns false for a dependency outside cwd that shares its path prefix", () => {
      // `plain-pkg` resolves to `<root>/node_modules/plain-pkg`, which starts
      // with the string `<root>/node` but isn't inside that directory.
      mkdirSync(join(root, "node"), { recursive: true });
      expect(doesDependencyExist("plain-pkg", { cwd: join(root, "node") })).toBe(false);
    });

    it("returns false for a dependency hoisted above cwd", () => {
      // `plain-pkg` lives in `<root>/node_modules`, outside `<root>/project`.
      expect(doesDependencyExist("plain-pkg", { cwd: join(root, "project") })).toBe(false);
    });
  });

  describe("parsePackageManagerField", () => {
    const cases = {
      "": [""],
      "-": [""],
      "*": [""],
      "^npm": ["npm"],
      npm: ["npm"],
      "unknown-name": ["unknown-name"],
      unknownName: ["unknownName"],
      "npm@1.2.3": ["npm", "1.2.3"],
      "pnpm@9.15.4+sha512.b2dc20e2fc72b3e": ["pnpm", "9.15.4", "sha512.b2dc20e2fc72b3e"],
    };
    for (const [input, [name, version, buildMeta]] of Object.entries(cases)) {
      it(input, () => {
        const p = parsePackageManagerField(input);
        expect(p.name).toBe(name);
        expect(p.version).toBe(version);
        expect(p.buildMeta).toBe(buildMeta);
        if (input.split("@")[0] !== name) {
          expect(p.warnings).toMatchObject([
            `Abnormal characters found in \`packageManager\` field, sanitizing from \`${input}\` to \`${name}\``,
          ]);
        }
      });
    }
  });

  describe("parseDevEnginesPackageManager", () => {
    it("parses an object entry", () => {
      const p = parseDevEnginesPackageManager({
        packageManager: { name: "pnpm", version: "^9.0.0" },
      });
      expect(p.name).toBe("pnpm");
      expect(p.version).toBe("^9.0.0");
      expect(p.warnings).toBeUndefined();
    });

    it("uses the first entry when given an array", () => {
      const p = parseDevEnginesPackageManager({
        packageManager: [
          { name: "yarn", version: "^4.0.0" },
          { name: "npm", version: "^10.0.0" },
        ],
      });
      expect(p.name).toBe("yarn");
      expect(p.version).toBe("^4.0.0");
    });

    it("parses an entry without a version", () => {
      const p = parseDevEnginesPackageManager({ packageManager: { name: "bun" } });
      expect(p.name).toBe("bun");
      expect(p.version).toBeUndefined();
    });

    it("sanitizes abnormal names", () => {
      const p = parseDevEnginesPackageManager({
        packageManager: { name: "^pnpm", version: "^9.0.0" },
      });
      expect(p.name).toBe("pnpm");
      expect(p.warnings).toMatchObject([
        "Abnormal characters found in `devEngines.packageManager` field, sanitizing from `^pnpm` to `pnpm`",
      ]);
    });

    for (const devEngines of [
      undefined,
      {},
      { packageManager: undefined },
      { packageManager: {} },
      { packageManager: [] },
      { packageManager: { version: "^9.0.0" } },
    ]) {
      it(`returns empty for ${JSON.stringify(devEngines)}`, () => {
        expect(parseDevEnginesPackageManager(devEngines)).toEqual({});
      });
    }
  });
});
