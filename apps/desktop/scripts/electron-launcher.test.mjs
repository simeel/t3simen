import * as NodeChildProcess from "node:child_process";
import * as NodeEvents from "node:events";
import * as NodeOS from "node:os";

import { assert, it } from "vite-plus/test";

import { devAppPattern } from "./dev-app-cleanup.ts";

it("dev supervisor restarts Electron for written or removed bundles, not for reads", async () => {
  const clock = makeFakeClock();
  const listeners = [];
  let writtenAt = 1_000;
  let removed = false;
  let spawned = 0;
  await runDevElectronStartup({
    ...clock,
    Date: { now: () => 2_000 },
    NodeFS: {
      watch: (_directory, _options, listener) => {
        listeners.push(listener);
        return { close: () => undefined };
      },
      statSync: () => {
        if (removed) throw new Error("ENOENT");
        return { mtimeMs: writtenAt, ctimeMs: writtenAt };
      },
    },
    spawn: () => {
      spawned += 1;
      const app = new NodeEvents.EventEmitter();
      app.kill = (signal) => app.emit("exit", null, signal);
      return app;
    },
  });
  const notify = async () => {
    listeners[0]("change", "main.cjs");
    await clock.advance(5_000);
  };

  await notify();
  assert.equal(spawned, 1, "a read of an unchanged bundle restarted Electron");

  writtenAt = 3_000;
  await notify();
  assert.equal(spawned, 2, "a rewritten bundle did not restart Electron");

  writtenAt = 1_000;
  removed = true;
  await notify();
  assert.equal(spawned, 3, "a removed bundle did not restart Electron");
});

it
  // oxlint-disable-next-line t3code/no-global-process-runtime -- Native pgrep is unavailable on Windows.
  .skipIf(NodeOS.platform() === "win32")
  .each([
    "/tmp/t3-feature.one/apps/desktop",
    "/tmp/t3-feature.one [two](three)+?^${four}|back\\slash*/apps/desktop",
  ])("dev cleanup matches only the literal root argument: %s", async (desktopDir) => {
  const pattern = devAppPattern(desktopDir);
  const flag = `--t3code-dev-root=${desktopDir}`;
  const argvCases = [
    [flag],
    [flag, "main.cjs"],
    [flag.replace(".one", "Xone")],
    [`${flag}-two`],
    [`prefix${flag}`],
    [`--t3code-dev-root=/other${desktopDir}`],
  ];
  const children = [];
  try {
    for (const args of argvCases) {
      const child = NodeChildProcess.spawn(
        process.execPath,
        ["-e", "process.send('ready'); setInterval(() => {}, 1000)", "--", ...args],
        { stdio: ["ignore", "ignore", "inherit", "ipc"] },
      );
      children.push(child);
      await Promise.race([
        NodeEvents.once(child, "message"),
        NodeEvents.once(child, "exit").then(() => {
          throw new Error("Fixture exited before readiness");
        }),
      ]);
    }
    // Use the native ERE engine, but never execute the launcher's signal-producing command.
    const result = NodeChildProcess.spawnSync(
      "pgrep",
      ["-P", String(process.pid), "-f", "--", pattern],
      { encoding: "utf8" },
    );
    assert.equal(result.status, 0, result.stderr);
    const matches = result.stdout.trim().split(/\s+/).map(Number);
    assert.sameMembers(
      matches,
      children.slice(0, 2).map((child) => child.pid),
    );
  } finally {
    await Promise.all(
      children.map(async (child) => {
        if (child.exitCode !== null || child.signalCode !== null) return;
        const exited = NodeEvents.once(child, "exit");
        child.kill("SIGTERM");
        await exited;
      }),
    );
  }
});
