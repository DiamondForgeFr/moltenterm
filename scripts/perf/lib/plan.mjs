// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// What `perf.mjs run` is asked to do, checked before anything starts: the profile, the scenarios and, with
// --executable, the packaged build to measure (#2856).

import fs from "node:fs";
import path from "node:path";
import { executableOf } from "./packaged.mjs";
import { parseWindowStates } from "./window-os.mjs";

// The scenario that reads a checkout's dist/frontend: a packaged build has no such folder to read.
const CheckoutOnly = ["bundle"];

export function planRun(opts, { Profiles, Runners }) {
  const profileName = opts.profile ?? "full";
  const profile = Profiles[profileName];
  if (!profile) {
    throw new Error(`unknown profile ${profileName} (${Object.keys(Profiles).join(", ")})`);
  }
  if (opts.executable === true) {
    throw new Error("--executable needs the path of a packaged app (MoltenTerm.app, or its executable)");
  }
  const packaged = typeof opts.executable === "string";
  if (packaged && typeof opts.app === "string") {
    throw new Error("--app measures another checkout's dev build and --executable a packaged one: pass one of them");
  }
  const asked = typeof opts.scenarios === "string" ? opts.scenarios.split(",") : null;
  const scenarios = asked ?? profile.scenarios.filter((s) => !(packaged && CheckoutOnly.includes(s)));
  for (const s of scenarios) {
    if (!Runners[s]) {
      throw new Error(`unknown scenario ${s} (${Object.keys(Runners).join(", ")})`);
    }
    if (packaged && CheckoutOnly.includes(s)) {
      throw new Error(`the ${s} scenario measures a checkout's dist/frontend, not a packaged build: leave it out`);
    }
  }
  if (packaged && opts.gate && typeof opts.baseline !== "string") {
    throw new Error(
      "a packaged run is gated against another packaged run (--baseline <report.json>), never against the dev build's stored baseline"
    );
  }
  // The window states scenario's own options (#2857): which states, and whether a packaged build's window may be
  // minimised through the Accessibility API.
  const options = { windowStates: parseWindowStates(opts["window-states"]), axMinimise: opts["ax-minimise"] === true };
  return { profileName, profile, scenarios, executable: packaged ? resolveExecutable(opts.executable) : null, options };
}

// The executable of a packaged app, which must exist: the path of an app folder (macOS) or of the program itself.
export function resolveExecutable(target) {
  const abs = path.resolve(target);
  if (!fs.existsSync(abs)) {
    throw new Error(`--executable ${abs} does not exist`);
  }
  const executable = executableOf(abs);
  if (!fs.statSync(executable).isFile()) {
    throw new Error(`--executable ${executable} is not a program`);
  }
  return executable;
}
