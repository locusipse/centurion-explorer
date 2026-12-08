import assert from "node:assert/strict";
import { execFile, spawn } from "node:child_process";
import { once } from "node:events";
import { access, mkdtemp, rm } from "node:fs/promises";
import { createServer } from "node:net";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { promisify } from "node:util";
import puppeteer from "puppeteer-core";

const execute = promisify(execFile);

async function untilReady(probe, child) {
  let last;
  for (let i = 0; i < 100; i++) {
    if (child.exitCode !== null || child.signalCode)
      throw Error("Service exited during startup");
    try {
      return await probe();
    } catch (error) {
      last = error;
      await sleep(50);
    }
  }
  throw last;
}

async function stop(child) {
  if (child.exitCode !== null || child.signalCode || !child.pid) return;
  const stopped = once(child, "exit");
  child.kill();
  await stopped;
}

async function localPort() {
  const listener = createServer();
  listener.listen(0, "127.0.0.1");
  await once(listener, "listening");
  const port = listener.address().port;
  await new Promise((resolve) => listener.close(resolve));
  return port;
}

export async function withExplorer(
  check,
  prepare,
  { recordingsDirectory, terminalSocket, reducedMotion, evalRunner } = {},
) {
  const engine = process.env.CENTURION_WORKFLOW ?? "centurion-workflow";
  const firefox = process.env.FIREFOX_BIN;
  assert.ok(firefox, "Set FIREFOX_BIN to a Firefox executable");
  // Keep the daemon's Unix socket path within the macOS length limit.
  const dir = await mkdtemp("/tmp/explorer-browse-"),
    db = join(dir, "runs.db"),
    socket = db + ".sock";
  const args = ["--database", db, "--json"];
  let daemon, web, browser;
  try {
    const cli = async (...commands) =>
      JSON.parse((await execute(engine, [...args, ...commands])).stdout);
    if (prepare) await prepare({ dir, cli });
    const startDaemon = async () => {
      daemon = spawn(engine, [...args, "serve"], {
        stdio: ["ignore", "ignore", "inherit"],
      });
      await once(daemon, "spawn");
      await untilReady(() => access(socket), daemon);
    };
    await startDaemon();
    const port = await localPort(),
      origin = "http://127.0.0.1:" + port;
    web = spawn(process.execPath, ["dist/server.js"], {
      env: {
        ...process.env,
        PORT: String(port),
        EXPLORER_SOCKET: socket,
        EXPLORER_RECORDINGS_DIR: recordingsDirectory ?? "",
        EXPLORER_TERMINAL_SOCKET: terminalSocket ?? "",
        EXPLORER_SCOPE: "local",
        EXPLORER_EVAL_WORKBENCH: evalRunner ? join(dir, "workbench") : "",
        EXPLORER_EVAL_STORE: evalRunner ? join(dir, "evals") : "",
      },
      stdio: ["ignore", "ignore", "inherit"],
    });
    await once(web, "spawn");
    await untilReady(async () => {
      assert.equal((await fetch(origin + "/runs")).status, 200);
    }, web);
    browser = await puppeteer.launch({
      browser: "firefox",
      executablePath: firefox,
      headless: true,
      extraPrefsFirefox: reducedMotion === undefined ? {} : {"ui.prefersReducedMotion": Number(reducedMotion)},
    });
    const page = await browser.newPage();
    await page.setViewport({ width: 1280, height: 900 });
    await check({
      dir,
      cli,
      page,
      origin,
      socket,
      stopDaemon: () => stop(daemon),
      startDaemon,
    });
  } finally {
    try {
      await browser?.close();
    } finally {
      if (web) await stop(web);
      if (daemon) await stop(daemon);
      await rm(dir, { recursive: true, force: true });
    }
  }
}
