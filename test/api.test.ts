import { expect, it, describe, vi, afterAll } from "vitest";
import {
  installDependencies,
  addDependency,
  removeDependency,
  ensureDependencyInstalled,
  runScript,
  dlx,
} from "../src/index.ts";
import { fixtures, isPackageManagerAvailable } from "./_shared.ts";
import * as detection from "../src/package-manager.ts";
import { join } from "pathe";
import { existsSync, mkdtempSync, readFileSync, rmSync, unlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";

describe("api", () => {
  for (const fixture of fixtures.filter((f) => !f.workspace)) {
    describe.skipIf(!isPackageManagerAvailable(fixture.packageManager))(fixture.name, () => {
      it("installs dependencies", async () => {
        const installDependenciesSpy = vi.fn(installDependencies);
        const executeInstallDependenciesSpy = () =>
          installDependenciesSpy({
            cwd: fixture.dir,
            silent: !process.env.DEBUG,
          });
        await executeInstallDependenciesSpy();
        expect(installDependenciesSpy).toHaveReturned();
      }, 60_000);

      it("installs dependencies with lockfile", async () => {
        const installDependenciesSpy = vi.fn(installDependencies);
        const executeInstallDependenciesSpy = () =>
          installDependenciesSpy({
            cwd: fixture.dir,
            silent: !process.env.DEBUG,
            frozenLockFile: true,
          });
        await executeInstallDependenciesSpy();
        expect(installDependenciesSpy).toHaveReturned();
      }, 60_000);

      it("adds dependency", async () => {
        const addDependencySpy = vi.fn(addDependency);
        const executeAddDependencySpy = () =>
          addDependencySpy("pathe", {
            cwd: fixture.dir,
            silent: !process.env.DEBUG,
          });

        await executeAddDependencySpy();
        expect(addDependencySpy).toHaveReturned();
      }, 60_000);

      it.skipIf(fixture.name.includes("deno"))(
        "adds dependency with installPeerDependencies option",
        async () => {
          const addDependencySpy = vi.fn(addDependency);
          // consola has restrictive exports and does not export ./package.json
          const executeAddDependencySpy = () =>
            addDependencySpy("consola", {
              cwd: fixture.dir,
              silent: !process.env.DEBUG,
              installPeerDependencies: true,
            });

          await executeAddDependencySpy();
          expect(addDependencySpy).toHaveReturned();
        },
        60_000,
      );

      it("ensures dependency is installed", async () => {
        const ensureDependencyInstalledSpy = vi.fn(ensureDependencyInstalled);

        const executeEnsureDependencyInstalledSpy = () =>
          ensureDependencyInstalledSpy("pathe", {
            cwd: fixture.dir,
          });

        await executeEnsureDependencyInstalledSpy();
        expect(ensureDependencyInstalledSpy).toHaveReturned();
      });

      it("removes dependency", async () => {
        const removeDependencySpy = vi.fn(removeDependency);

        const executeRemoveDependencySpy = () =>
          removeDependencySpy("pathe", {
            cwd: fixture.dir,
            silent: !process.env.DEBUG,
          });

        await executeRemoveDependencySpy();
        expect(removeDependencySpy).toHaveReturned();
      }, 60_000);

      it("runs script", async () => {
        const runScriptSpy = vi.fn(runScript);

        const testFilePath = join(fixture.dir, "test-file.txt");
        rmSync(testFilePath, { force: true });

        const executeRunScriptSpy = () =>
          runScriptSpy("test-script", {
            cwd: fixture.dir,
            silent: !process.env.DEBUG,
          });

        await executeRunScriptSpy();
        expect(runScriptSpy).toHaveReturned();

        expect(existsSync(testFilePath)).toBe(true);
      }, 60_000);

      it("runs script with env", async () => {
        const runScriptSpy = vi.fn(runScript);

        const testFilePath = join(fixture.dir, "test-file-env.txt");
        rmSync(testFilePath, { force: true });

        const executeRunScriptSpy = () =>
          runScriptSpy("test-script-env", {
            cwd: fixture.dir,
            env: { TEST_CONTENT: "test-value" },
            silent: !process.env.DEBUG,
          });

        await executeRunScriptSpy();
        expect(runScriptSpy).toHaveReturned();

        expect(readFileSync(testFilePath, "utf8")).toBe("test-value");
      }, 60_000);

      it.skipIf(fixture.name.includes("yarn-classic"))(
        "executes dlx command",
        async () => {
          const dlxSpy = vi.fn(dlx);

          const executeDlxSpy = () =>
            dlxSpy("cowsay", {
              cwd: fixture.dir,
              silent: !process.env.DEBUG,
              args: ["Hello from dlx test!"],
            });

          await executeDlxSpy();
          expect(dlxSpy).toHaveReturned();
        },
        60_000,
      );

      it.skipIf(fixture.name.includes("yarn-classic"))(
        "executes dlx command with env",
        async () => {
          const dlxSpy = vi.fn(dlx);

          const executeDlxSpy = () =>
            dlxSpy("envinfo", {
              cwd: fixture.dir,
              env: {
                CUSTOM_TEST_VAR: "dlx-test-success",
                NODE_ENV: "test",
              },
              silent: !process.env.DEBUG,
              args: ["--json"],
            });

          await executeDlxSpy();
          expect(dlxSpy).toHaveReturned();
        },
        60_000,
      );
    });
  }

  it("uses the fallback package manager only when no manager is detected", async () => {
    const originalArgv = process.argv;
    const cwd = mkdtempSync(join(tmpdir(), "nypm-fallback-"));
    const options = { cwd, dry: true, fallbackPackageManager: "bun" } as const;
    const detect = detection.detectPackageManager;
    const fixtureDetector = vi
      .spyOn(detection, "detectPackageManager")
      .mockImplementation((path) => detect(path, { includeParentDirs: false }));
    try {
      process.argv = [process.execPath, "app.mjs"];
      await expect(installDependencies({ cwd, dry: true })).rejects.toThrow(
        "No package manager auto-detected",
      );
      expect((await installDependencies(options)).exec?.command).toBe("bun");
      const lockfile = join(cwd, "pnpm-lock.yaml");
      writeFileSync(lockfile, "");
      expect((await installDependencies(options)).exec?.command).toBe("pnpm");
      expect((await installDependencies({ ...options, packageManager: "npm" })).exec?.command).toBe(
        "npm",
      );
      unlinkSync(lockfile);
      process.argv = [process.execPath, "/tools/pnpm"];
      expect((await installDependencies(options)).exec?.command).toBe("pnpm");
    } finally {
      fixtureDetector.mockRestore();
      process.argv = originalArgv;
      rmSync(cwd, { recursive: true });
    }
  });

  it("passes dlx args containing spaces as single arguments", async () => {
    const npmResult = await dlx("cowsay", {
      packageManager: "npm",
      dry: true,
      args: ["Hello world", "--flag"],
    });
    expect(npmResult.exec).toEqual({
      command: "npm",
      args: ["exec", "cowsay", "--", "Hello world", "--flag"],
    });

    const pnpmResult = await dlx("cowsay", {
      packageManager: "pnpm",
      dry: true,
      packages: ["cowsay"],
      args: ["Hello world"],
    });
    expect(pnpmResult.exec).toEqual({
      command: "pnpm",
      args: ["dlx", "--package=cowsay", "cowsay", "Hello world"],
    });
  });

  afterAll(() => {
    for (const fixture of fixtures.filter((f) => !f.workspace)) {
      const testFilePath = join(fixture.dir, "test-file.txt");
      const testFileEnvPath = join(fixture.dir, "test-file-env.txt");

      if (existsSync(testFilePath)) {
        unlinkSync(testFilePath);
      }
      if (existsSync(testFileEnvPath)) {
        unlinkSync(testFileEnvPath);
      }
    }
  });
});
