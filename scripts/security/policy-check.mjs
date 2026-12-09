// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

/* global structuredClone, URL, process */
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { assertCoverage, evaluatePolicy, expectedGoScopes, fingerprint, markdownReport, normalizeGo, normalizeNpm, npmFixedVersion, npmInventory, parseGoStream, validateElectronLifecycle, validatePolicy } from "./policy.mjs";

const clone = (value) => structuredClone(value);
const base = JSON.parse(fs.readFileSync(new URL("../../security/dependencies.json", import.meta.url)));
// The fixture is independent of the live dependency graph and needs no installed packages/network.
const policy = () => ({ ...clone(base), dispositions: [], exceptions: [] });
const lock = {
    lockfileVersion: 3,
    packages: {
        "": { workspaces: ["docs", "tsunami/frontend"], dependencies: { shared: "1", app: "1" }, devDependencies: { electron: "42", builder: "1" } },
        docs: { dependencies: { docs: "1", shared: "1" } },
        "tsunami/frontend": { dependencies: { app: "1" } },
        "node_modules/shared": { version: "1.0.0" },
        "node_modules/app": { version: "1.0.0" },
        "node_modules/docs": { version: "1.0.0" },
        "node_modules/electron": { version: "42.11.15", dependencies: { downloader: "1" } },
        "node_modules/downloader": { version: "1.0.0" },
        "node_modules/builder": { version: "1.0.0" },
    },
};
const advisory = { source: 123, name: "app", title: "test <img onerror=x>|`", url: "https://github.com/advisories/GHSA-1234-5678-abcd", severity: "high", range: "<2.0.0" };
function audit(name = "app", via = advisory) {
    return { auditReportVersion: 2, vulnerabilities: { [name]: { nodes: [`node_modules/${name}`], via: [via], severity: via.severity, range: via.range } }, metadata: { vulnerabilities: { info: 0, low: 0, moderate: 0, high: 1, critical: 0, total: 1 } } };
}
const npm = (raw = audit(), code = 1, graph = lock) => normalizeNpm(JSON.stringify(raw), code, graph, policy());
function disposition(finding, extra = {}) {
    const { ecosystem, id, package: name, version, occurrence, affectedRange, surface, reachability, severity, advisoryFingerprint } = finding;
    return { ecosystem, id, package: name, version, occurrence, affectedRange, surface, reachability, severity, advisoryFingerprint, targets: [finding.target], applicability: "applicable", impact: "low", input: "trusted repository input", reason: "specific reviewed condition", evidence: ["file:line and advisory condition"], owner: "AGachet", action: "owned follow-up", reviewBy: "2026-12-01", ...extra };
}
const now = new Date("2026-10-17T00:00:00Z");
const evaluate = (findings, dispositions = [], exceptions = []) => evaluatePolicy(findings, { ...policy(), dispositions, exceptions }, now);
const scope = { module: ".", target: "linux/amd64", cgo: 0, packages: ["./cmd/...", "./pkg/..."] };
// The orchestrator checks `go env` and the scanner's config against go.mod's pin, so the fixtures follow the pin (#2225).
const goPin = spawnSync(process.execPath, ["scripts/moltenterm-go-toolchain.mjs"], { cwd: new URL("../../", import.meta.url), encoding: "utf8" }).stdout.trim();
const config = { protocol_version: "v1.0.0", scanner_name: "govulncheck", scanner_version: "v1.9.0", go_version: goPin, scan_mode: "source", scan_level: "symbol", db: "https://vuln.go.dev", db_last_modified: "2026-10-08T00:00:00Z" };
const osv = { id: "GO-2026-1234", aliases: ["CVE-2026-1234"], summary: "fixture", affected: [{ package: { name: "example.test/module" }, ranges: [{ type: "SEMVER", events: [{ introduced: "0" }, { fixed: "1.2.0" }] }] }] };
const trace = { module: "example.test/module", version: "v1.0.0" };
const records = () => [{ config: clone(config) }, { SBOM: { go_version: goPin, roots: ["example.test/module/app"], modules: [{ path: "example.test/module", version: "v1.0.0" }] } }, { osv: clone(osv) }, { finding: { osv: osv.id, trace: [clone(trace)] } }];
const stream = (r) => r.map((entry) => JSON.stringify(entry, null, 2)).join("\n");
const go = (r = records(), code = 0) => normalizeGo(stream(r), code, scope, policy(), goPin);

test("Electron review binds the exact pin and fails closed at its UTC deadline", () => {
    const review = policy();
    review.electronLifecycle = {
        version: "45.2.0", reviewedAt: "2026-10-30", reviewBy: "2026-12-01",
        tentativeEndOfSupport: "2027-04-27", source: "https://releases.electronjs.org/schedule",
        releaseSource: "https://releases.electronjs.org/",
    };
    const manifest = { devDependencies: { electron: "45.2.0" } };
    const graph = clone(lock);
    graph.packages[""].devDependencies.electron = "45.2.0";
    graph.packages["node_modules/electron"].version = "45.2.0";
    const check = (p = review, m = manifest, l = graph, date = "2026-11-30T23:59:59.999Z") =>
        validateElectronLifecycle(p, m, l, new Date(date));
    assert.doesNotThrow(() => check());
    assert.throws(() => check(review, manifest, graph, "2026-12-01T00:00:00.000Z"), /overdue/);
    assert.throws(() => check(review, manifest, graph, "2026-10-29T23:59:59.999Z"), /interval/);
    for (const value of [null, {}, { ...review.electronLifecycle, reviewedAt: "2026-02-30" },
        { ...review.electronLifecycle, reviewBy: "2027-02-01" },
        { ...review.electronLifecycle, tentativeEndOfSupport: "2026-11-30" },
        { ...review.electronLifecycle, source: "https://example.test" }]) {
        assert.throws(() => check({ ...review, electronLifecycle: value }));
    }
    for (const location of ["manifest", "root", "package"]) {
        const m = clone(manifest), l = clone(graph);
        if (location === "manifest") m.devDependencies.electron = "^45.2.0";
        if (location === "root") l.packages[""].devDependencies.electron = "45.1.0";
        if (location === "package") l.packages["node_modules/electron"].version = "45.1.0";
        assert.throws(() => check(review, m, l), /does not match/, location);
    }
});

test("full and native scans reject missing lifecycle review before executing tools", () => {
    const temporary = fs.mkdtempSync(path.join(os.tmpdir(), "mt-electron-review-"));
    try {
        fs.mkdirSync(path.join(temporary, "scripts/security"), { recursive: true });
        fs.mkdirSync(path.join(temporary, "security"));
        for (const name of ["scan.mjs", "policy.mjs"]) fs.copyFileSync(new URL(`./${name}`, import.meta.url), path.join(temporary, "scripts/security", name));
        const invalid = policy(); delete invalid.electronLifecycle;
        fs.writeFileSync(path.join(temporary, "security/dependencies.json"), JSON.stringify(invalid));
        fs.writeFileSync(path.join(temporary, "package.json"), JSON.stringify({ devDependencies: { electron: "45.2.0" } }));
        fs.writeFileSync(path.join(temporary, "package-lock.json"), JSON.stringify(lock));
        for (const [index, args] of [[], ["--native-only"]].entries()) {
            const out = path.join(temporary, `out-${index}`);
            const result = spawnSync(process.execPath, [path.join(temporary, "scripts/security/scan.mjs"), ...args, "--out", out], { encoding: "utf8", timeout: 5000 });
            assert.equal(result.status, 2, result.stderr);
            const report = JSON.parse(fs.readFileSync(path.join(out, "report.json"), "utf8"));
            assert.match(report.error, /Electron lifecycle/);
            assert.deepEqual(JSON.parse(fs.readFileSync(path.join(out, "manifest.json"), "utf8")).runs, []);
        }
    } finally { fs.rmSync(temporary, { recursive: true, force: true }); }
});

test("runtime classification follows resolved graph; Electron dev executable is runtime, its installer is build", () => {
    const inventory = npmInventory(lock, policy());
    assert.equal(inventory.get("node_modules/shared").surface, "shipped-runtime");
    assert.equal(inventory.get("node_modules/electron").surface, "shipped-runtime");
    assert.equal(inventory.get("node_modules/downloader").surface, "developer-build-install");
    assert.equal(inventory.get("node_modules/docs").surface, "docs-only");
    const missing = clone(lock); delete missing.packages["node_modules/app"];
    assert.throws(() => npmInventory(missing, policy()), /locked root/);
    const unclassified = clone(lock); unclassified.packages[""].workspaces.push("new-workspace");
    assert.throws(() => npmInventory(unclassified, policy()), /workspace/);
});

test("high runtime and unreviewed findings block; scoped low-impact docs and runtime low findings report", () => {
    const findings = npm().findings;
    assert.equal(evaluate(findings).exitCode, 1);
    assert.equal(evaluate(findings, [disposition(findings[0])]).exitCode, 1);
    const docs = npm(audit("docs")).findings;
    assert.equal(evaluate(docs).exitCode, 1);
    assert.equal(evaluate(docs, [disposition(docs[0])]).exitCode, 0);
    assert.equal(evaluate(docs, [disposition(docs[0], { impact: "high" })]).exitCode, 1);
    const lowAudit = audit(); lowAudit.vulnerabilities.app.via[0] = { ...advisory, severity: "low" }; lowAudit.metadata.vulnerabilities.low = 1; lowAudit.metadata.vulnerabilities.high = 0;
    const low = npm(lowAudit).findings;
    assert.equal(evaluate(low, [disposition(low[0])]).exitCode, 0);
});

test("exact condition review cannot hide changed advisory, range, occurrence, version, severity or reachability", () => {
    const [finding] = npm().findings;
    const reviewed = disposition(finding, { applicability: "not-applicable" });
    assert.equal(evaluate([finding], [reviewed]).exitCode, 0);
    for (const field of ["id", "version", "occurrence", "affectedRange", "severity", "advisoryFingerprint", "target", "reachability"]) {
        assert.equal(evaluate([{ ...finding, [field]: `${finding[field]}-changed` }], [reviewed]).exitCode, 1, field);
    }
    assert.throws(() => evaluate([finding], [{ ...reviewed, version: "*" }]), /wildcard/);
    assert.throws(() => evaluate([finding], [{ ...reviewed, reviewBy: "2026-02-30" }]), /review date/);
    assert.equal(evaluate([finding], [{ ...reviewed, reviewBy: "2026-10-16" }]).exitCode, 1);
    assert.throws(() => evaluate([finding], [reviewed, reviewed]), /Ambiguous/);
});

test("exceptions need exact scope, real human approval and bounded current expiry", () => {
    const [finding] = npm().findings;
    const exception = { ...disposition(finding), control: "reviewed containment", reviewedBy: "human-owner", approval: "https://github.com/example/project/issues/1#issuecomment-1", createdAt: "2026-10-16T00:00:00Z", expiresAt: "2026-11-16T00:00:00Z" };
    assert.equal(evaluate([finding], [], [exception]).exitCode, 0);
    assert.equal(evaluate([{ ...finding, target: "new-target" }], [], [exception]).exitCode, 1);
    assert.throws(() => evaluate([finding], [], [{ ...exception, reviewedBy: "Codex" }]), /human/);
    assert.throws(() => evaluate([finding], [], [{ ...exception, expiresAt: "2027-11-16T00:00:00Z" }]), /bounded/);
    assert.equal(evaluate([], [], [{ ...exception, createdAt: "2026-09-01T00:00:00Z", expiresAt: "2026-10-16T00:00:00Z" }]).exitCode, 1);
    assert.throws(() => evaluate([], [], [{ ...exception, createdAt: "2026-10-18T00:00:00Z" }]), /future|bounded/);
});

test("npm meta-vulnerability graph is retained but only original leaf occurrences become findings", () => {
    const raw = audit(); raw.vulnerabilities.parent = { nodes: ["node_modules/builder"], via: ["app"], severity: "high" }; raw.metadata.vulnerabilities.high = raw.metadata.vulnerabilities.total = 2;
    const result = npm(raw);
    assert.equal(result.findings.length, 1); assert.equal(result.parents.length, 2);
    assert.equal(result.findings[0].advisoryFingerprint, fingerprint(advisory));
    assert.equal(result.findings[0].affectedRange, "<2.0.0");
    raw.vulnerabilities.parentA = { nodes: ["node_modules/builder"], via: ["parentB"], severity: "high" };
    raw.vulnerabilities.parentB = { nodes: ["node_modules/builder"], via: ["parentA"], severity: "high" };
    raw.metadata.vulnerabilities.high = raw.metadata.vulnerabilities.total = 4;
    assert.throws(() => npm(raw), /cannot reach a leaf/);
    raw.vulnerabilities.parentB.via.push("app");
    assert.equal(npm(raw).findings.length, 1, "cycles are supported when they reach an actual advisory");
});

test("npm findings carry the version that clears the advisory for the installed occurrence (#2748)", () => {
    assert.equal(npmFixedVersion("<2.0.0", "1.0.0"), "2.0.0");
    assert.equal(npmFixedVersion(">=1.0.0 <1.4.2 || >=2.0.0 <2.1.1", "2.0.5"), "2.1.1");
    assert.equal(npmFixedVersion(">=1.0.0 <1.4.2 || >=2.0.0 <2.1.1", "1.2.0"), "1.4.2");
    assert.equal(npmFixedVersion(">= 7.0.0 < 7.5.23", "v7.5.22"), "7.5.23");
    assert.equal(npmFixedVersion("<2", "1.9.9"), "2.0.0");
    assert.equal(npmFixedVersion("<=1.0.0", "1.0.0"), "", "an inclusive bound names no version that is clear");
    assert.equal(npmFixedVersion("<2.0.0", "2.0.0"), "", "an installed version outside the range has no fix to name");
    assert.equal(npmFixedVersion("*", "1.0.0"), "");
    assert.equal(npmFixedVersion(">=1.0.0", "1.0.0"), "");
    assert.equal(npmFixedVersion("<2.0.0-rc.1", "1.0.0"), "2.0.0-rc.1");
    for (const garbage of ["", "not a range", "<$(rm -rf /)", "<1.0.0 && x", undefined, null, 42]) assert.equal(npmFixedVersion(garbage, "1.0.0"), "", String(garbage));
    for (const installed of ["", "main", undefined]) assert.equal(npmFixedVersion("<2.0.0", installed), "");
    const [finding] = npm().findings;
    assert.equal(finding.fixedVersion, "2.0.0");
    const unbounded = { ...advisory, range: "<=1.0.0" };
    assert.equal(npm(audit("app", unbounded)).findings[0].fixedVersion, "");
});

test("an assessment written before #2748 still matches an npm or Go finding", () => {
    const [found] = npm().findings;
    const reviewed = disposition(found, { applicability: "not-applicable" });
    assert.equal(evaluate([found], [reviewed]).exitCode, 0);
    const [module] = go().findings;
    assert.equal(evaluate([module], [disposition(module, { applicability: "not-applicable" })]).exitCode, 0);
});

test("a Go finding keeps the advisory's publication date when it is a date", () => {
    const published = records(); published[2].osv.published = "2026-11-24T18:03:00Z";
    assert.equal(go(published).findings[0].published, "2026-11-24T18:03:00Z");
    for (const bad of ["yesterday", "", 5, null, "2026-13-45T99:00:00Z"]) {
        const r = records(); r[2].osv.published = bad;
        assert.equal(go(r).findings[0].published, undefined, String(bad));
    }
    assert.equal(go().findings[0].published, undefined, "an advisory with no date gets none");
});

test("npm retrieval errors, incomplete data and invalid counts never mean clean", () => {
    assert.throws(() => normalizeNpm("broken", 1, lock, policy()), /malformed/);
    for (const raw of [{ error: { code: "ENETUNREACH" } }, { ...audit(), auditReportVersion: 99 }, { ...audit(), metadata: {} }]) assert.throws(() => npm(raw));
    assert.throws(() => npm(audit(), 2));
    const incomplete = audit(); incomplete.vulnerabilities.app.nodes = [];
    assert.throws(() => npm(incomplete), /Incomplete/);
    const counts = audit(); counts.metadata.vulnerabilities.total = 4;
    assert.throws(() => npm(counts), /count/);
    const clean = { auditReportVersion: 2, vulnerabilities: {}, metadata: { vulnerabilities: { info: 0, low: 0, moderate: 0, high: 0, critical: 0, total: 0 } } };
    assert.equal(npm(clean, 0).findings.length, 0); assert.throws(() => npm(clean, 1), /status/);
});

test("Go module/package/symbol evidence survives; an uncalled module review cannot allow a new called symbol", () => {
    const [module] = go().findings;
    assert.equal(module.reachability, "module"); assert.deepEqual(module.aliases, osv.aliases);
    assert.equal(module.severity, "unknown"); assert.equal(evaluate([module]).exitCode, 1);
    const reviewed = disposition(module, { applicability: "not-applicable" });
    assert.equal(evaluate([module], [reviewed]).exitCode, 0);
    for (const frame of [{ ...trace, package: "example.test/module/a" }, { ...trace, package: "example.test/module/a", function: "Unsafe" }]) {
        const r = records(); r[3].finding.trace = [frame];
        assert.equal(evaluate(go(r).findings, [reviewed]).exitCode, 1);
    }
});

test("Go protocol needs successful complete exact tool/config/SBOM; duplicate identical OSV is legitimate", () => {
    const r = records(); r.splice(3, 0, { osv: clone(osv) }); assert.equal(go(r).findings.length, 1);
    r[3].osv.summary = "changed"; assert.throws(() => go(r), /Conflicting/);
    assert.throws(() => go(records(), 1), /failed/);
    for (const r of [[], records().slice(1), records().filter((r) => !r.SBOM), [...records(), { unknown: {} }]]) assert.throws(() => go(r));
    for (const field of ["go_version", "scanner_version", "scan_level", "db", "protocol_version"]) {
        const r = records(); r[0].config[field] = "unexpected"; assert.throws(() => go(r), /configuration/);
    }
    assert.throws(() => parseGoStream(stream(records()) + "\n{\"finding\":"), /truncated/);
    assert.throws(() => parseGoStream(stream(records()) + " trailing"), /Unexpected/);
    const missing = records(); delete missing[2].osv.affected; assert.throws(() => go(missing), /advisory/);
    const empty = records(); empty[1].SBOM.roots = []; assert.throws(() => go(empty), /completeness/);
});

test("coverage requires both graphs, all cross targets, native CGO and exact package patterns", () => {
    const p = validatePolicy(policy()); const scopes = expectedGoScopes(p, "linux/amd64");
    assert.equal(scopes.length, 2 * (p.goTargets.length + 1)); assertCoverage(scopes, scopes);
    assert.throws(() => assertCoverage(scopes.slice(1), scopes), /coverage/);
    assert.throws(() => assertCoverage([...scopes, scopes[0]], scopes), /coverage/);
    assert.throws(() => assertCoverage(scopes.map((s, i) => i ? s : { ...s, packages: ["./cmd/wsh/..."] }), scopes), /coverage/);
    assert.equal(expectedGoScopes(p, "darwin/arm64", true).length, 2);
    assert.throws(() => expectedGoScopes(p, "windows/amd64"), /native/);
});

test("advisory strings cannot inject Markdown tables or HTML into summaries", () => {
    const finding = { ...npm().findings[0], id: "<img onerror=x>|`\nBAD" };
    const markdown = markdownReport({ status: "blocked-policy", findings: [finding], reasons: [finding.id] });
    assert.ok(!markdown.includes("<img")); assert.ok(markdown.includes("&lt;img")); assert.ok(markdown.includes("&#124;"));
});

// #2011: Dependency security, Backend and Perf budgets may be skipped, and only on Affected tests' outputs, so the gate
// accepts their skip while it requires Affected tests itself.
test("actual Required gate jq expression rejects failed, cancelled, unexplained skips and incomplete job lists", () => {
    const ci = fs.readFileSync(new URL("../../.github/workflows/ci.yml", import.meta.url), "utf8");
    const expression = ci.match(/--argjson want "\$want" '([\s\S]*?)'\)/)?.[1];
    assert.ok(expression, "read the actual gate expression");
    const gate = ci.slice(ci.indexOf("name: Required gate"));
    const assigned = (text, name) => text.match(new RegExp(`\\b${name}='([^']*)'`))?.[1];
    const draftLine = gate.split("\n").find((line) => line.includes('"$DRAFT" = "true"'));
    const lists = { false: { heavy: assigned(gate, "heavy"), selected: assigned(gate, "selected") }, true: { heavy: assigned(draftLine, "heavy"), selected: assigned(draftLine, "selected") } };
    const wantLine = gate.split("\n").find((line) => line.trim().startsWith('want="'));
    // #2277: the macOS suites run on every event but a pull request's, and the gate requires them there only. #2855: they
    // are two jobs, and the gate requires both.
    const pushOnly = gate.match(/if \[ "\$EVENT" != pull_request \]; then want=\$\(echo "\$want" \| jq -c '([^']*)'\); fi/)?.[1];
    assert.ok(pushOnly, "read the gate's push-only jobs");
    const macos = ["macOS frontend tests", "macOS backend tests"];
    for (const [event, draft] of [["pull_request", true], ["pull_request", false], ["push", false]]) {
        let want = JSON.parse(wantLine.trim().slice(6, -1).replaceAll('\\"', '"').replaceAll("$heavy", lists[draft].heavy).replaceAll("$selected", lists[draft].selected));
        if (event === "push") {
            const added = spawnSync("jq", ["-c", pushOnly], { input: JSON.stringify(want), encoding: "utf8" });
            assert.equal(added.status, 0, added.stderr); want = JSON.parse(added.stdout);
            for (const name of macos) assert.deepEqual(want[name], ["success"], name);
        }
        assert.deepEqual(Object.keys(want).sort(), ["Affected tests", "Backend", "Dependency security", "Frontend", "Perf budgets", "Quick checks", ...(event === "push" ? macos : [])].sort());
        assert.deepEqual(want["Affected tests"], ["success"]); assert.deepEqual(want["Quick checks"], ["success"]);
        assert.deepEqual(want["Dependency security"], ["success", "skipped"]);
        const verdict = (entries) => {
            const result = spawnSync("jq", ["-r", "--argjson", "want", JSON.stringify(want), expression], { input: JSON.stringify(entries), encoding: "utf8" });
            assert.equal(result.status, 0, result.stderr); return result.stdout.trim();
        };
        const jobs = Object.entries(want).map(([name, allowed]) => ({ name: name === "Dependency security" ? `${name} / Scan dependencies` : name, status: "completed", conclusion: allowed[0] }));
        const set = (prefix, change) => jobs.map((job) => (job.name.startsWith(prefix) ? { ...job, ...change } : job));
        assert.equal(verdict(jobs), "pass"); assert.equal(verdict(jobs.slice(1)), "wait");
        // A skipped called workflow is listed under its caller's name.
        assert.equal(verdict(set("Dependency security", { name: "Dependency security", conclusion: "skipped" })), "pass");
        for (const conclusion of ["failure", "cancelled", "timed_out", "neutral", "action_required"]) {
            for (const name of Object.keys(want)) assert.equal(verdict(set(name, { conclusion })), "fail", `${name} ${conclusion}`);
        }
        for (const name of ["Affected tests", "Quick checks", ...(draft ? [] : ["Frontend"]), ...(event === "push" ? macos : [])]) assert.equal(verdict(set(name, { conclusion: "skipped" })), "fail", `${name} skipped`);
        // One macOS job green while the other still runs is not a pass (#2855).
        if (event === "push") for (const name of macos) assert.equal(verdict(set(name, { status: "in_progress", conclusion: null })), "wait", `${name} running`);
        assert.equal(verdict(set("Dependency security", { status: "in_progress", conclusion: null })), "wait");
    }
    // Their skip is the selection's only because these jobs skip on nothing but Affected tests' outputs (or a draft).
    for (const [id, output] of [["security", "deps"], ["backend", "backend"], ["perf", "perf"]]) {
        const section = ci.match(new RegExp(`^    ${id}:\\n([\\s\\S]*?)(?=^    [\\w-]+:|$(?![\\s\\S]))`, "m"))?.[1] ?? "";
        assert.match(section, /^ {8}needs: select$/m, id);
        const condition = section.match(/^ {8}if: (.*)$/m)?.[1] ?? "";
        assert.ok(condition.includes(`needs.select.outputs.${output} == 'true'`), `${id}: ${condition}`);
        assert.equal(condition.replace(`needs.select.outputs.${output} == 'true'`, "").replace("(github.event_name != 'pull_request' || !github.event.pull_request.draft)", "").replace("&&", "").trim(), "", `${id}: ${condition}`);
    }
});

// #2855: the macOS suites are two jobs that start with the run, side by side; each still runs its whole suite, and a
// failed one still opens the full-run issue.
test("the macOS frontend and backend jobs run in parallel, each its whole suite, on every event but a pull request's", () => {
    const ci = fs.readFileSync(new URL("../../.github/workflows/ci.yml", import.meta.url), "utf8");
    const section = (id) => ci.match(new RegExp(`^    ${id}:\\n([\\s\\S]*?)(?=^    [\\w-]+:|^    #|$(?![\\s\\S]))`, "m"))?.[1] ?? "";
    for (const [id, name, only, rest] of [["macos-frontend", "macOS frontend tests", "vitest", ""], ["macos-backend", "macOS backend tests", "go", " -- -count=1"]]) {
        const job = section(id);
        assert.match(job, new RegExp(`^ {8}name: ${name}$`, "m"), id);
        assert.match(job, /^ {8}if: github\.event_name != 'pull_request'$/m, id);
        assert.match(job, /^ {8}runs-on: macos-latest$/m, id);
        assert.doesNotMatch(job, /^ {8}needs:/m, `${id} starts with the run`);
        const runs = [...job.matchAll(/node scripts\/moltenterm-affected\.mjs (.*)$/gm)].map((m) => m[1]);
        assert.deepEqual(runs, [`--run --summary --only ${only} --base HEAD^1 --full --full-reason "a $EVENT run on $REF"${rest}`], id);
    }
    assert.ok(!/^ {4}macos:$/m.test(ci), "no single macOS job is left");
    const needs = section("report").match(/^ {8}needs: \[([^\]]*)\]$/m)?.[1].split(",").map((s) => s.trim());
    assert.ok(needs?.includes("macos-frontend") && needs.includes("macos-backend"), `report needs ${needs}`);
});

test("release build/publish depend on security; reusable scanner receives no inherited secrets", () => {
    const read = (file) => fs.readFileSync(new URL(`../../.github/workflows/${file}`, import.meta.url), "utf8");
    const release = read("release.yml"); const reusable = read("security-scan.yml");
    for (const name of ["macos", "linux", "rehearsal", "publish"]) {
        const section = release.match(new RegExp(`^    ${name}:\\n([\\s\\S]*?)(?=^    \\w+:|$(?![\\s\\S]))`, "m"))?.[1];
        assert.ok(section?.match(/^ {8}needs: \[[^\]]*\bsecurity\b[^\]]*\]/m), name);
    }
    assert.equal((release.match(/node scripts\/security\/scan.mjs --native-only/g) ?? []).length, 2);
    for (const file of ["package-lock.json", "go.mod", "tsunami/go.mod", "security/**", "scripts/security/**"]) assert.ok(release.includes(`- ${file}`), file);
    for (const workflow of [release, read("ci.yml"), read("dependency-security.yml")]) {
        const caller = workflow.match(/^ {4}security:\n([\s\S]*?)(?=^ {4}\w+:|$(?![\s\S]))/m)?.[1];
        assert.ok(caller?.includes("uses: ./.github/workflows/security-scan.yml"));
        assert.ok(!caller.includes("secrets:"));
    }
    assert.ok(!/\$\{\{[^}]*\bsecrets\./.test(reusable)); assert.ok(!reusable.includes("npm ci"));
    assert.ok(reusable.includes("github.event.pull_request.head.sha || github.sha"));
    assert.ok(reusable.includes("if: always()")); assert.ok(reusable.includes("security-report/raw/"));
});

test("scanner orchestration keeps raw evidence and separates scanner failure, policy block and reported-only", () => {
    const temporary = fs.mkdtempSync(path.join(os.tmpdir(), "mt-security-policy-"));
    try {
        const bin = path.join(temporary, "bin"); fs.mkdirSync(bin);
        for (const args of [["--unknown"], ["--out"], ["--out", "--native-only"], ["--native-only", "--native-only"], ["--out", path.join(temporary, "unused"), "--out", path.join(temporary, "unused-again")]]) {
            const result = spawnSync(process.execPath, ["scripts/security/scan.mjs", ...args], { cwd: new URL("../../", import.meta.url), encoding: "utf8" });
            assert.equal(result.status, 2); assert.ok(result.stderr.includes("Usage:"));
        }
        assert.ok(!fs.existsSync(path.join(temporary, "unused")));
        // Own disposable fake tool executables exercise the real orchestrator without downloads or cache writes.
        const tool = `#!/usr/bin/env node
const fs=require("node:fs"),path=require("node:path");
const name=path.basename(process.argv[1]),args=process.argv.slice(2);
if(name==="go"){
 if(args[0]==="env") console.log(JSON.stringify({GOVERSION:${JSON.stringify(goPin)},GOHOSTOS:"linux",GOHOSTARCH:"amd64"}));
 else if(args[0]==="install"){fs.copyFileSync(process.argv[1],path.join(process.env.GOBIN,"govulncheck"));fs.chmodSync(path.join(process.env.GOBIN,"govulncheck"),0o755);}
 else process.exit(2);
} else if(name==="npm"){
 if(args[0]==="--version")console.log("10.9.2");
 else {console.log(fs.readFileSync(process.env.MT_SECURITY_NPM_FIXTURE,"utf8"));process.exit(Number(process.env.MT_SECURITY_NPM_EXIT));}
} else console.log(fs.readFileSync(process.env.MT_SECURITY_GO_FIXTURE,"utf8"));
`;
        for (const name of ["go", "npm"]) fs.writeFileSync(path.join(bin, name), tool, { mode: 0o755 });
        const goFile = path.join(temporary, "go.json"); const npmFile = path.join(temporary, "npm.json");
        fs.writeFileSync(goFile, stream(records().slice(0, 2)));
        const clean = { auditReportVersion: 2, vulnerabilities: {}, metadata: { vulnerabilities: { info: 0, low: 0, moderate: 0, high: 0, critical: 0, total: 0 } } };
        const vulnerable = audit("electron");
        for (const [index, raw, exit, expected, status] of [[0, "{incomplete", 1, 2, "scanner-input-failure"], [1, JSON.stringify(vulnerable), 1, 1, "blocked-policy"], [2, JSON.stringify(clean), 0, 0, "reported-only"]]) {
            fs.writeFileSync(npmFile, raw);
            const out = path.join(temporary, `report-${index}`);
            const result = spawnSync(process.execPath, ["scripts/security/scan.mjs", "--out", out], { cwd: new URL("../../", import.meta.url), encoding: "utf8", timeout: 60_000, env: { ...process.env, PATH: `${bin}${path.delimiter}${process.env.PATH}`, MT_SECURITY_GO_FIXTURE: goFile, MT_SECURITY_NPM_FIXTURE: npmFile, MT_SECURITY_NPM_EXIT: String(exit) } });
            assert.equal(result.status, expected, result.stderr + result.stdout);
            const report = JSON.parse(fs.readFileSync(path.join(out, "report.json")));
            assert.equal(report.status, status); assert.equal(report.coverage.length, 18);
            assert.equal(fs.readFileSync(path.join(out, "raw", "npm-audit.json"), "utf8").trim(), raw);
            assert.ok(fs.readFileSync(path.join(out, "report.md"), "utf8").includes(status));
            assert.ok(JSON.parse(fs.readFileSync(path.join(out, "manifest.json"))).runs.every((run) => run.finishedAt));
            const existing = spawnSync(process.execPath, ["scripts/security/scan.mjs", "--out", out], { cwd: new URL("../../", import.meta.url), encoding: "utf8" });
            assert.equal(existing.status, 2); assert.ok(existing.stderr.includes("existing report directory"));
        }
    } finally { fs.rmSync(temporary, { recursive: true, force: true }); }
});
