// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// A headless Chromium driven over the DevTools protocol, for the scripts that look at the preview server's pages in pixels
// (moltenterm-block-line-sweep.mjs, moltenterm-block-line-shots.mjs). It starts Playwright's chrome-headless-shell (no
// window, no focus stolen, nothing of the user's profile: a fresh --user-data-dir under TMPDIR) and speaks to it with
// the `ws` and `pngjs` packages the repository already has. Set MOLTENTERM_HEADLESS to another binary to use it.

/* global process, Buffer */

import { spawn } from "node:child_process";
import { existsSync, mkdtempSync, readdirSync, rmSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import { PNG } from "pngjs";
import WebSocket from "ws";

function findBinary() {
  const given = process.env.MOLTENTERM_HEADLESS;
  if (given) {
    return given;
  }
  const roots = [
    join(homedir(), "Library", "Caches", "ms-playwright"),
    join(homedir(), ".cache", "ms-playwright"),
  ].filter((dir) => existsSync(dir));
  const found = [];
  for (const root of roots) {
    for (const name of readdirSync(root).filter((n) => n.startsWith("chromium_headless_shell-"))) {
      for (const sub of readdirSync(join(root, name))) {
        const bin = join(root, name, sub, "chrome-headless-shell");
        if (existsSync(bin)) {
          found.push(bin);
        }
      }
    }
  }
  found.sort((a, b) => Number(b.match(/shell-(\d+)/)?.[1] ?? 0) - Number(a.match(/shell-(\d+)/)?.[1] ?? 0));
  if (found.length === 0) {
    throw new Error("no chrome-headless-shell found: install Playwright's, or set MOLTENTERM_HEADLESS");
  }
  return found[0];
}

class Connection {
  constructor(socket) {
    this.socket = socket;
    this.next = 1;
    this.pending = new Map();
    this.events = [];
    socket.on("message", (raw) => {
      const msg = JSON.parse(raw.toString());
      if (msg.id != null) {
        const waiting = this.pending.get(msg.id);
        this.pending.delete(msg.id);
        if (msg.error) {
          waiting?.reject(new Error(`${waiting.method}: ${msg.error.message}`));
        } else {
          waiting?.resolve(msg.result);
        }
        return;
      }
      for (const listener of this.events) {
        listener(msg);
      }
    });
  }

  send(method, params = {}, sessionId) {
    const id = this.next++;
    const payload = { id, method, params };
    if (sessionId) {
      payload.sessionId = sessionId;
    }
    return new Promise((resolve, reject) => {
      this.pending.set(id, { resolve, reject, method });
      this.socket.send(JSON.stringify(payload));
    });
  }
}

export class Page {
  constructor(connection, sessionId) {
    this.connection = connection;
    this.sessionId = sessionId;
  }

  send(method, params) {
    return this.connection.send(method, params, this.sessionId);
  }

  async evaluate(expression) {
    const result = await this.send("Runtime.evaluate", { expression, awaitPromise: true, returnByValue: true });
    if (result.exceptionDetails) {
      throw new Error(`in the page: ${result.exceptionDetails.exception?.description ?? result.exceptionDetails.text}`);
    }
    return result.result.value;
  }

  // The page's size in CSS pixels. The device scale is the browser's own (launchHeadless({ dpr })), never emulated: an
  // emulated scale lays out and snaps in CSS pixels, which is not what a high-density screen does.
  async viewport(width, height) {
    await this.send("Emulation.setDeviceMetricsOverride", { width, height, deviceScaleFactor: 0, mobile: false });
  }

  async open(url) {
    const loaded = new Promise((resolve) => {
      const listener = (msg) => {
        if (msg.sessionId === this.sessionId && msg.method === "Page.loadEventFired") {
          this.connection.events = this.connection.events.filter((l) => l !== listener);
          resolve();
        }
      };
      this.connection.events.push(listener);
    });
    await this.send("Page.navigate", { url });
    await loaded;
  }

  // Waits for a selector, then for the page to stop changing (the blocks' geometry and masks the same on two reads).
  async untilReady(selector) {
    await this.evaluate(`new Promise((resolve, reject) => {
            const until = Date.now() + 60000;
            const poll = () => {
                if (document.querySelector(${JSON.stringify(selector)})) { resolve(); return; }
                if (Date.now() > until) { reject(new Error("no ${selector.replace(/"/g, "'")}")); return; }
                setTimeout(poll, 50);
            };
            poll();
        })`);
    await this.settle(800);
  }

  // Waits until the blocks' boxes and clips have not changed for quietMs. A page keeps settling for a while after it is
  // ready (fonts, the layout of what loads), and more slowly when the machine is busy.
  async settle(quietMs = 150) {
    await this.evaluate(`(async (quiet) => {
            await document.fonts.ready;
            const frame = () => new Promise((r) => requestAnimationFrame(() => r()));
            const read = () => Array.from(document.querySelectorAll(".df-block, .mt-cb"))
                .map((b) => { const r = b.getBoundingClientRect();
                    return [r.x, r.y, r.width, r.height, b.style.getPropertyValue("--df-block-clip")].join(",") ;}).join("|");
            let last = "";
            let since = performance.now();
            const until = since + 20000;
            while (performance.now() < until) {
                await frame();
                await new Promise((r) => setTimeout(r, 25));
                const now = read();
                if (now !== last) {
                    last = now;
                    since = performance.now();
                } else if (performance.now() - since >= quiet) {
                    return;
                }
            }
        })(${quietMs})`);
  }

  // A PNG of one region, in CSS pixels of the page (an integer origin), as pixels at the page's device scale.
  async capture(clip) {
    const shot = await this.send("Page.captureScreenshot", {
      format: "png",
      clip: { x: clip.x, y: clip.y, width: clip.width, height: clip.height, scale: 1 },
      captureBeyondViewport: false,
    });
    return PNG.sync.read(Buffer.from(shot.data, "base64"));
  }

  async captureBuffer(clip) {
    const shot = await this.send("Page.captureScreenshot", {
      format: "png",
      clip: { x: clip.x, y: clip.y, width: clip.width, height: clip.height, scale: 1 },
      captureBeyondViewport: false,
    });
    return Buffer.from(shot.data, "base64");
  }
}

export async function launchHeadless({ dpr = 1 } = {}) {
  const profile = mkdtempSync(join(process.env.MOLTENTERM_HEADLESS_TMP ?? tmpdir(), "mt-headless-"));
  const child = spawn(
    findBinary(),
    [
      "--remote-debugging-port=0",
      `--user-data-dir=${profile}`,
      `--force-device-scale-factor=${dpr}`,
      "--no-first-run",
      "--hide-scrollbars",
      "--force-color-profile=srgb",
      "--font-render-hinting=none",
      "about:blank",
    ],
    { stdio: ["ignore", "ignore", "pipe"] }
  );
  const endpoint = await new Promise((resolve, reject) => {
    let seen = "";
    child.stderr.on("data", (chunk) => {
      seen += chunk;
      const match = seen.match(/DevTools listening on (ws:\/\/\S+)/);
      if (match) {
        resolve(match[1]);
      }
    });
    child.on("exit", (code) => reject(new Error(`the headless shell exited (${code}) before it listened`)));
  });
  const socket = new WebSocket(endpoint, { perMessageDeflate: false, maxPayload: 256 * 1024 * 1024 });
  await new Promise((resolve, reject) => {
    socket.on("open", resolve);
    socket.on("error", reject);
  });
  const connection = new Connection(socket);
  const { targetId } = await connection.send("Target.createTarget", { url: "about:blank" });
  const { sessionId } = await connection.send("Target.attachToTarget", { targetId, flatten: true });
  const page = new Page(connection, sessionId);
  await page.send("Page.enable");
  await page.send("Runtime.enable");
  return {
    page,
    async close() {
      socket.close();
      const exited = child.exitCode == null ? new Promise((resolve) => child.once("exit", resolve)) : Promise.resolve();
      child.kill("SIGKILL");
      await exited;
      // The browser may still be writing its profile as it dies: retry, and never fail a run over a temporary folder.
      try {
        rmSync(profile, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
      } catch {
        // left for the system's temporary folder cleanup
      }
    },
  };
}
