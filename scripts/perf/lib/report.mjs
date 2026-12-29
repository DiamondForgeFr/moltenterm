// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// Budget evaluation and report rendering for the performance harness (FR-PERF-006, NFR-PERF-007).
//
// Gate rule, per metric in scope:
// - it fails when it regresses from the stored baseline by more than its tolerance (and by more than its noise floor);
// - it fails when it exceeds its budget, unless the baseline was already over the budget and it did not regress
//   (a target not met yet is grandfathered until the story that meets it stores a new baseline);
// - a metric flagged noisy fails only when its regression also exceeds twice its split-half gap, so noise cannot
//   hide a large regression;
// - a gated metric that the baseline has but a scenario that ran did not produce fails ("missing").
// Scope "ci" covers the machine-independent metrics only (gate "ci"); scope "local" adds the measured ones
// (gate "local"), which are only meaningful against a baseline taken on the same machine. Gate "info" is never gated.

import { round } from "./stats.mjs";

export const Scopes = { ci: ["ci"], local: ["ci", "local"] };

function cfg(budgets, id) {
  const m = budgets.metrics[id] ?? {};
  return {
    tolerancePct: m.tolerancePct ?? budgets.defaults?.tolerancePct ?? 10,
    noisePct: m.noisePct ?? budgets.defaults?.noisePct ?? 10,
    noiseFloor: m.noiseFloor ?? 0,
    ...m,
  };
}

export function isNoisy(metric, c) {
  if (metric?.spreadPct == null) {
    return false;
  }
  return metric.spreadPct > c.noisePct && (metric.spreadAbs ?? Infinity) > c.noiseFloor;
}

export function evaluateMetric(id, metric, baselineMetric, budgets, scope, report = null) {
  const c = cfg(budgets, id);
  const value = metric?.value;
  const base = baselineMetric?.value;
  const row = {
    id,
    nfr: c.nfr ?? "",
    title: c.title ?? id,
    unit: c.unit ?? "",
    gate: c.gate ?? "info",
    value: value ?? null,
    budget: c.budget ?? null,
    baseline: base ?? null,
    tolerancePct: c.tolerancePct,
    allowance: null,
    delta: null,
    deltaPct: null,
    spreadPct: metric?.spreadPct ?? null,
    noisy: false,
    status: "n/a",
    fails: false,
  };
  if (value == null) {
    const ran = (report?.meta?.scenarios ?? []).includes(c.scenario);
    if (ran && base != null && (Scopes[scope] ?? []).includes(row.gate)) {
      row.status = "missing";
      row.fails = true;
    } else {
      row.status = "not measured";
    }
    return row;
  }
  if (base != null) {
    row.delta = round(value - base, 2);
    row.deltaPct = base === 0 ? (value === 0 ? 0 : null) : round((100 * (value - base)) / Math.abs(base), 1);
  }
  row.noisy = isNoisy(metric, c);
  const overBudget = row.budget != null && value > row.budget;
  const allowance = base == null ? 0 : Math.max((Math.abs(base) * c.tolerancePct) / 100, c.noiseFloor);
  row.allowance = base == null ? null : round(allowance, 2);
  const regressed = base != null && value > base + allowance;
  const beyondNoise = base != null && value > base + Math.max(allowance, 2 * (metric.spreadAbs ?? 0));
  // An `absolute` budget is never grandfathered: a target met since the baseline was stored (#895, leaked views).
  const grandfathered = overBudget && !c.absolute && base != null && base > row.budget && !regressed;
  if (regressed) {
    row.status = "regressed";
  } else if (overBudget && grandfathered) {
    row.status = "over budget (as baseline)";
  } else if (overBudget) {
    row.status = "over budget";
  } else {
    row.status = "ok";
  }
  const inScope = (Scopes[scope] ?? []).includes(row.gate);
  row.fails = inScope && (row.noisy ? beyondNoise : regressed || (overBudget && !grandfathered));
  if (row.noisy) {
    row.status += ", noisy";
  }
  return row;
}

export function evaluate(report, budgets, baseline, scope = "local") {
  const ids = Object.keys(budgets.metrics);
  const rows = ids.map((id) => evaluateMetric(id, report.metrics[id], baseline?.metrics?.[id], budgets, scope, report));
  const measured = rows.filter((r) => r.value != null);
  return {
    scope,
    baselineId: baseline?.meta?.id ?? null,
    rows,
    failures: rows.filter((r) => r.fails).map((r) => r.id),
    noisy: rows.filter((r) => r.noisy).map((r) => r.id),
    measured: measured.length,
    errors: report.errors ?? [],
    pass: rows.every((r) => !r.fails) && !(report.errors ?? []).length,
  };
}

// The metrics that count JavaScript the renderer loads before the first paint: what grew is code that a view, a dialog or a
// library needs later, not at start-up (#2354).
const LoadedUpFront = /^(bundle\.(initialJsMB|jsMB)|startup\.jsEvaluatedMB)$/;

export const LazyLoadAdvice =
  "Lazy-load what is not needed at first paint: a dynamic import() behind frontend/moltenterm-shell/lazy/ (lazy-view.tsx, " +
  "monaco-lazy.tsx), and no heavy package in the entry graph (build/entry-guard.ts). Never raise a budget, a tolerance or the baseline.";

export const FixAdvice =
  "Find what moved the metric and fix it. Never raise a budget, a tolerance or the baseline: changing one needs a reason in the pull request.";

// What a failed gate says, in plain lines: which metric, by how much, against what, and what to do about it.
export function describeFailures(evaluation) {
  const lines = [];
  const baselineId = evaluation.baselineId ?? "none";
  const failed = evaluation.rows.filter((r) => r.fails);
  for (const r of failed) {
    const of = (v) => `${v}${r.unit ? ` ${r.unit}` : ""}`;
    const signed = (v) => (v > 0 ? `+${v}` : `${v}`);
    const name = `${r.id} (${r.title})`;
    if (r.status === "missing") {
      lines.push(
        `${name} was not measured, although its scenario ran: the baseline ${baselineId} has ${of(r.baseline)}.`
      );
      continue;
    }
    const parts = [`${name} is ${of(r.value)}`];
    const regressed = r.status.startsWith("regressed");
    if (regressed) {
      const limit = round(r.baseline + (r.allowance ?? 0), 2);
      parts.push(
        `${of(signed(r.delta))} (${r.deltaPct == null ? "no ratio" : `${signed(r.deltaPct)} %`}) over the baseline ${baselineId} ` +
          `(${of(r.baseline)}), which allows up to ${of(limit)} (${r.tolerancePct} % tolerance)`
      );
    }
    // A budget the baseline already broke and the metric did not worsen is not why the gate fails.
    const overBudget = r.budget != null && r.value > r.budget;
    if (overBudget && (!regressed || r.baseline <= r.budget)) {
      parts.push(`${of(round(r.value - r.budget, 2))} over its budget of ${of(r.budget)}`);
    }
    lines.push(`${parts.join(", ")}.`);
  }
  for (const e of evaluation.errors ?? []) {
    lines.push(`Scenario ${e.scenario} failed: ${e.message}.`);
  }
  if (failed.length > 0) {
    lines.push(failed.some((r) => LoadedUpFront.test(r.id)) ? LazyLoadAdvice : FixAdvice);
  }
  return lines;
}

// Two runs of the same build: a metric whose medians differ by more than the noise threshold (and its floor) is
// flagged noisy (FR-PERF-006-AC3).
export function compareReports(a, b, budgets) {
  const rows = [];
  for (const id of Object.keys(budgets.metrics)) {
    const va = a.metrics[id]?.value;
    const vb = b.metrics[id]?.value;
    if (va == null || vb == null) {
      continue;
    }
    const c = cfg(budgets, id);
    const diff = vb - va;
    const diffPct = va === 0 ? (vb === 0 ? 0 : 100) : (100 * Math.abs(diff)) / Math.abs(va);
    rows.push({
      id,
      unit: c.unit ?? "",
      a: va,
      b: vb,
      diffPct: round(diffPct, 1),
      noisy: diffPct > c.noisePct && Math.abs(diff) > c.noiseFloor,
    });
  }
  return { rows, noisy: rows.filter((r) => r.noisy).map((r) => r.id) };
}

const fmt = (v, unit = "") => (v == null ? "—" : `${v}${unit ? ` ${unit}` : ""}`);
const signed = (v) => (v == null ? "—" : v > 0 ? `+${v}` : `${v}`);

export function renderCompare(cmp, a, b) {
  const lines = [
    `## Same-build comparison`,
    "",
    `A: ${a.meta.id} (${a.meta.startedAt}) — B: ${b.meta.id} (${b.meta.startedAt})`,
    "",
    "| Metric | A | B | Difference | Verdict |",
    "| --- | --- | --- | --- | --- |",
  ];
  for (const r of cmp.rows) {
    lines.push(
      `| ${r.id} | ${fmt(r.a, r.unit)} | ${fmt(r.b, r.unit)} | ${r.diffPct} % | ${r.noisy ? "noisy" : "stable"} |`
    );
  }
  lines.push("", `${cmp.rows.length - cmp.noisy.length} of ${cmp.rows.length} metrics within the noise threshold.`);
  return lines.join("\n");
}

function detailTable(headers, rows) {
  return [
    `| ${headers.join(" | ")} |`,
    `| ${headers.map(() => "---").join(" | ")} |`,
    ...rows.map((r) => `| ${r.join(" | ")} |`),
  ];
}

export function renderMarkdown(report, evaluation) {
  const m = report.meta;
  const out = [];
  out.push(`# MoltenTerm performance report`);
  out.push("");
  const build = m.packaged
    ? `Packaged build \`${m.packaged.version ?? "?"}\` (\`${m.packaged.bundle ?? m.packaged.executable}\`, ` +
      `harness commit \`${m.harnessCommit}\`)`
    : `Commit \`${m.commit}\`${m.dirty ? " (uncommitted changes)" : ""}`;
  out.push(
    `${build} · profile \`${m.profile}\` · ${m.startedAt} · ` +
      `${m.durationS} s · ${m.machine.platform}/${m.machine.arch}, ${m.machine.cpu} (${m.machine.cores} cores), ` +
      `${m.machine.memGB} GB · load average ${m.machine.loadAvg} · Electron ${m.electron ?? "?"} · memory: ${m.memoryMethod ?? "?"}`
  );
  out.push("");
  if (m.notBaseline) {
    out.push(`**Not a baseline (#2857):** ${m.notBaseline}.`, "");
  }
  const reasons = [...evaluation.failures, ...(evaluation.errors ?? []).map((e) => `scenario ${e.scenario} failed`)];
  const verdict = evaluation.pass ? "PASS" : `FAIL (${reasons.join(", ")})`;
  out.push(
    `**Gate (${evaluation.scope} scope): ${verdict}** · baseline \`${evaluation.baselineId ?? "none"}\` · ` +
      `${evaluation.measured} metrics measured${evaluation.noisy.length ? ` · noisy: ${evaluation.noisy.join(", ")}` : ""}`
  );
  out.push("");
  if (!evaluation.pass) {
    out.push(...describeFailures(evaluation).map((line) => `- ${line}`), "");
  }
  const rows = evaluation.rows.filter((r) => r.value != null || r.status === "error");
  const groups = [...new Set(rows.map((r) => r.nfr || "Other"))];
  for (const g of groups) {
    out.push(`### ${g}`);
    out.push("");
    out.push(
      ...detailTable(
        ["Metric", "Value", "Budget", "Baseline", "Δ", "Spread", "Gate", "Status"],
        rows
          .filter((r) => (r.nfr || "Other") === g)
          .map((r) => [
            r.title,
            fmt(r.value, r.unit),
            fmt(r.budget, r.unit),
            fmt(r.baseline, r.unit),
            r.deltaPct == null ? signed(r.delta) : `${signed(r.delta)} (${signed(r.deltaPct)} %)`,
            r.spreadPct == null ? "—" : `${r.spreadPct} %`,
            r.gate,
            r.fails ? `**${r.status}**` : r.status,
          ])
      )
    );
    out.push("");
  }
  // Metrics that budgets.json does not name (the packaged baseline's scenarios, #2857): reported, never gated.
  const named = new Set(evaluation.rows.map((r) => r.id));
  const unnamed = Object.entries(report.metrics ?? {}).filter(([id, v]) => !named.has(id) && v?.value != null);
  if (unnamed.length) {
    out.push("### Without a budget (reported only)");
    out.push("");
    out.push(
      ...detailTable(
        ["Metric", "Value", "Samples", "Spread"],
        unnamed.map(([id, v]) => [id, fmt(v.value), fmt(v.n), v.spreadPct == null ? "—" : `${v.spreadPct} %`])
      )
    );
    out.push("");
  }
  const d = report.details ?? {};
  out.push(`<details><summary>Details</summary>`);
  out.push("");
  if (d.startup) {
    out.push("#### Start-up runs (ms from launch)");
    out.push("");
    out.push(
      ...detailTable(
        ["Run", "wavesrv ready", "Init Bare", "wave-ready", "1st tab view init", "JS evaluated"],
        d.startup.runs.map((r) => [
          r.kind,
          fmt(r.wavesrvReady),
          fmt(r.initBare),
          r.timedOut ? "timeout" : fmt(r.waveReady),
          fmt(r.firstTabviewInitMs),
          fmt(r.jsEvaluatedMB, "MB"),
        ])
      )
    );
    out.push("");
  }
  if (d.idle) {
    out.push("#### Idle CPU (% of one core, median per process kind)");
    out.push("");
    out.push(
      ...detailTable(
        ["Condition", "Total", "Processes", "Per kind", "Window"],
        Object.entries(d.idle).map(([k, v]) => [
          k,
          fmt(v.total?.value, "%"),
          fmt(v.processes),
          Object.entries(v.perKind ?? {})
            .map(([kind, x]) => `${kind} ${x.n}p ${x.cpuMed} %`)
            .join(", "),
          (v.window ?? []).map((w) => `focused=${w.focused} minimized=${w.minimized}`).join("; "),
        ])
      )
    );
    out.push("");
  }
  if (d.memory) {
    out.push("#### Memory (MB)");
    out.push("");
    out.push(
      ...detailTable(
        ["Condition", "Total", "By kind", "Tab views"],
        Object.entries(d.memory).map(([k, v]) => [
          k,
          fmt(v.totalMB),
          Object.entries(v.byKind ?? {})
            .map(([kind, x]) => `${kind} ${x}`)
            .join(", "),
          v.views
            ? `active ${fmt(v.views.activeMB)}, hidden ${(v.views.hiddenMB ?? []).join("/") || "—"}, spare ${(v.views.spareMB ?? []).join("/") || "—"}, webviews ${(v.views.webviewMB ?? []).join("/") || "—"}`
            : "",
        ])
      )
    );
    out.push("");
  }
  if (d.workspaces) {
    out.push("#### Workspace operations (ms)");
    out.push("");
    out.push(
      ...detailTable(
        ["Operation", "Samples"],
        Object.entries(d.workspaces.samples ?? {}).map(([k, v]) => [k, v.map((x) => x ?? "timeout").join(", ") || "—"])
      )
    );
    if (d.workspaces.race) {
      out.push(
        "",
        `Create/delete race: deleted ${d.workspaces.race.foundMs} ms after the create; action queue blocked ${fmt(d.workspaces.race.blockedMs, "ms")}.`
      );
    }
    out.push("");
  }
  if (d.leaks) {
    out.push("#### Leaks");
    out.push("");
    out.push("```json", JSON.stringify(d.leaks, null, 1), "```", "");
  }
  if (d.load) {
    out.push("#### Under load");
    out.push("");
    out.push("```json", JSON.stringify(d.load, null, 1), "```", "");
  }
  if (d.mods) {
    out.push("#### Mods on and off");
    out.push("");
    out.push("```json", JSON.stringify(d.mods, null, 1), "```", "");
  }
  if (d.transcripts) {
    out.push("#### Agents at work with transcripts");
    out.push("");
    out.push("```json", JSON.stringify(d.transcripts, null, 1), "```", "");
  }
  if (d.hiddenViews) {
    out.push(`#### Hidden tab views (MB, ${d.hiddenViews.workspaces ?? "?"} workspaces)`);
    out.push("");
    out.push(
      ...detailTable(
        ["Asked", "Hidden seen", "Total", "Per hidden view", "All hidden views", "Active view", "GPU"],
        Object.values(d.hiddenViews.counts ?? {}).map((r) => [
          fmt(r.asked),
          fmt(r.hidden),
          fmt(r.total?.value),
          fmt(r.perView?.value),
          fmt(r.hiddenSum?.value),
          fmt(r.active?.value),
          fmt(r.gpu?.value),
        ])
      )
    );
    const g = d.hiddenViews.gpu;
    if (g) {
      out.push(
        "",
        `GPU process with ${g.terminals} terminals in one view: ${fmt(g.shownGpu?.value, "MB")} shown, ` +
          `${fmt(g.hiddenGpu?.value, "MB")} ${g.hiddenWaitS} s after it was hidden.`
      );
    }
    out.push("");
  }
  if (d.webviews) {
    const w = d.webviews;
    const row = (name, r) => [
      name,
      fmt(r?.guest?.value),
      fmt(r?.total?.value),
      r?.rate ? `${r.rate.ticksPerS} / ${r.rate.framesPerS}` : "—",
      fmt(r?.present),
    ];
    out.push(`#### Browser panel page (MB; moltenterm:hiddenpagediscardmin ${w.discardMin})`);
    out.push("");
    out.push(
      ...detailTable(
        ["State", "Page", "Total", "Timer runs / frames a second", "Webviews"],
        [
          row("shown", w.shown),
          row(`hidden ${w.frozen?.afterS ?? "?"} s`, w.frozen),
          row("after the discard", w.discarded),
        ]
      )
    );
    out.push(
      "",
      `Frozen: ${w.frozen?.isFrozen ?? "unknown"}. Discarded ${w.discardAfterS == null ? "not within the wait" : `${w.discardAfterS} s after it was hidden`}` +
        `${w.discardLogged ? " (logged by the app)" : ""}.`,
      ""
    );
  }
  if (d.restart) {
    out.push("#### wavesrv restart while agents work");
    out.push("");
    out.push("```json", JSON.stringify(d.restart, null, 1), "```", "");
  }
  if (d.windowStates) {
    out.push(`#### Window states (${d.windowStates.background ? "background test mode" : "foreground"})`);
    out.push("");
    out.push(
      ...detailTable(
        ["Condition", "How", "Reached", "CPU", "Memory", "Animations", "Frames/s", "Why not"],
        Object.entries(d.windowStates.states ?? {}).map(([k, r]) => [
          k,
          r.how ?? "—",
          r.driven
            ? r.reached
              ? r.held === false
                ? "lost while sampled"
                : "yes"
              : `no (${r.observed?.state ?? "?"})`
            : "not driven",
          fmt(r.cpu?.value, "%"),
          fmt(r.memMB, "MB"),
          fmt(r.animations),
          fmt(r.trace?.animationFramesPerS),
          r.reason ?? "",
        ])
      )
    );
    out.push("");
  }
  if (d.renderer) {
    out.push("#### Renderer (visible tab, idle)");
    out.push("");
    out.push("```json", JSON.stringify(d.renderer, null, 1), "```", "");
  }
  if (d.bundle) {
    out.push("#### Bundle");
    out.push("");
    out.push(`Up front: ${d.bundle.initial.map((x) => `${x.file} ${x.mb} MB`).join(", ")}.`);
    out.push(`Largest: ${d.bundle.largest.map((x) => `${x.file} ${x.mb} MB`).join(", ")}.`);
    out.push("");
  }
  if (report.errors?.length) {
    out.push("#### Errors");
    out.push("");
    for (const e of report.errors) {
      out.push(`- ${e.scenario}: ${e.message}`);
    }
    out.push("");
  }
  out.push("</details>");
  return out.join("\n");
}
