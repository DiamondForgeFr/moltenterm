// Copyright 2026, MoltenTerm Authors
// SPDX-License-Identifier: AGPL-3.0-only

import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fsSync from "node:fs";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import process from "node:process";
import test from "node:test";
import { URL } from "node:url";
import { parse } from "yaml";

const workflow = parse(await fs.readFile(new URL("../.github/workflows/release.yml", import.meta.url), "utf8"));
const steps = (job) => workflow.jobs[job].steps;
const named = (job, name) => steps(job).find((step) => step.name === name);

test("public context reaches signing preflight, packaging, checksum policy and final publication", () => {
    for (const job of ["macos", "rehearsal", "publish"]) {
        for (const field of ["MODE", "CHANNEL", "VERSION"])
            assert.equal(
                workflow.jobs[job].env[`RELEASE_${field}`],
                `\${{ needs.meta.outputs.${field.toLowerCase()} }}`
            );
        for (const [field, source] of [
            ["SHA", "sha"],
            ["RUN_ID", "run_id"],
            ["RUN_ATTEMPT", "run_attempt"],
        ])
            assert.equal(workflow.jobs[job].env[`RELEASE_${field}`], `\${{ github.${source} }}`);
    }
    const mac = steps("macos");
    assert.ok(
        mac.indexOf(named("macos", "Signing mode")) <
            mac.findIndex((step) => step.run?.startsWith("scripts/moltenterm-npm-ci.sh"))
    );
    assert.match(named("macos", "Signing mode").run, /node scripts\/release-policy\.mjs macos/);
    assert.match(named("meta", "Required checksum signing inputs").run, /release-policy\.mjs checksum-inputs/);
    assert.equal(named("meta", "Required checksum signing inputs").if, "github.event_name == 'push'");
    assert.ok(steps("macos").some((step) => step.with?.path?.includes("make/macos-verification.json")));
    assert.equal(
        named("publish", "Create or update the release").run,
        "node scripts/release-publish.mjs dist-release release-body.md"
    );
    assert.match(workflow.jobs.publish.env.MACOS_SIGNING, /needs.macos.outputs.signing/);
    assert.deepEqual(workflow.jobs.publish.needs, ["meta", "security", "macos", "linux"]);
    assert.equal(workflow.jobs.publish.if, "needs.meta.outputs.mode == 'release'");
    assert.ok(!steps("publish").some((step) => /gh release (create|upload|edit)/.test(step.run ?? "")));
});

test("pull requests execute portable delivery, policy, inventory and publication regressions", () => {
    assert.ok(workflow.on.pull_request.paths.includes("scripts/release-*.mjs"));
    const meta = steps("meta");
    const install = meta.findIndex((step) => step.run?.startsWith("scripts/moltenterm-npm-ci.sh --ignore-scripts"));
    for (const name of [
        "Test release admission and publication",
        "Test the release signing",
        "Test the macOS signing orchestration",
    ]) {
        assert.ok(install >= 0 && install < meta.indexOf(named("meta", name)));
        assert.equal(named("meta", name).if, "github.event_name == 'pull_request'");
    }
    assert.match(named("meta", "Test release admission and publication").run, /scripts\/release-\*\.node-test\.mjs/);
    assert.match(named("meta", "Test the macOS signing orchestration").run, /delivery\.node-test\.mjs/);
    assert.equal(workflow.jobs.macos.environment, "${{ needs.meta.outputs.mode == 'release' && 'release' || '' }}");
});

// The "Read the tag" step run for real, in a throwaway repository whose origin refs are made by hand: which commits a tag
// may be on (FR-REL-007). A candidate of a version frozen on its release line is cut on the line, which main only takes at
// the public release; a public tag is always on main.
function readTheTag({ tag, version, onLine, onMain }) {
    const dir = fsSync.mkdtempSync(path.join(os.tmpdir(), "release-tag-"));
    try {
        const git = (...args) => {
            const result = spawnSync("git", args, {
                cwd: dir,
                encoding: "utf8",
                env: {
                    ...process.env,
                    GIT_AUTHOR_NAME: "t",
                    GIT_AUTHOR_EMAIL: "t@example.com",
                    GIT_COMMITTER_NAME: "t",
                    GIT_COMMITTER_EMAIL: "t@example.com",
                },
            });
            assert.equal(result.status, 0, result.stderr);
            return result.stdout.trim();
        };
        const write = (relative, text) => {
            fsSync.mkdirSync(path.dirname(path.join(dir, relative)), { recursive: true });
            fsSync.writeFileSync(path.join(dir, relative), text);
        };
        git("init", "--quiet", "-b", "main");
        write("scripts/moltenterm-release-notes-body.mjs", "process.exit(0);\n");
        write("package.json", `{"version":"1.0.0"}\n`);
        git("add", "-A");
        git("commit", "--quiet", "-m", "chore: main");
        git("update-ref", "refs/remotes/origin/main", "HEAD");
        let sha = git("rev-parse", "HEAD");
        if (!onMain) {
            git("checkout", "--quiet", "-b", "rc-1.1.0");
            write("package.json", `{"version":"${version}"}\n`);
            write(`releases/${tag}.md`, "notes\n");
            git("add", "-A");
            git("commit", "--quiet", "-m", "chore: on the line");
            sha = git("rev-parse", "HEAD");
            if (onLine) git("update-ref", "refs/remotes/origin/rc-1.1.0", sha);
        } else {
            write("package.json", `{"version":"${version}"}\n`);
            write(`releases/${tag}.md`, "notes\n");
            git("add", "-A");
            git("commit", "--quiet", "-m", "chore: release on main");
            sha = git("rev-parse", "HEAD");
            git("update-ref", "refs/remotes/origin/main", sha);
        }
        const output = path.join(dir, "github-output");
        fsSync.writeFileSync(output, "");
        const result = spawnSync("bash", ["-e", "-c", named("meta", "Read the tag").run], {
            cwd: dir,
            encoding: "utf8",
            env: { ...process.env, TAG: tag, EVENT: "push", INPUT_CHANNEL: "", GITHUB_SHA: sha, GITHUB_OUTPUT: output },
        });
        return { status: result.status, text: `${result.stdout}${result.stderr}`, outputs: fsSync.readFileSync(output, "utf8") };
    } finally {
        fsSync.rmSync(dir, { recursive: true, force: true });
    }
}

test("a release candidate cut on its release line is admitted, a public tag is admitted on main only", () => {
    const candidate = readTheTag({ tag: "v1.1.0-1", version: "1.1.0-1", onLine: true, onMain: false });
    assert.equal(candidate.status, 0, candidate.text);
    assert.match(candidate.outputs, /channel=rc/);
    assert.match(candidate.outputs, /mode=release/);

    const strayCandidate = readTheTag({ tag: "v1.1.0-1", version: "1.1.0-1", onLine: false, onMain: false });
    assert.notEqual(strayCandidate.status, 0, "a candidate on no branch the release is cut from is refused");
    assert.match(strayCandidate.text, /is not on main or on its release line/);

    const publicOnLine = readTheTag({ tag: "v1.1.0", version: "1.1.0", onLine: true, onMain: false });
    assert.notEqual(publicOnLine.status, 0, "a public tag is never admitted on the line alone");
    assert.match(publicOnLine.text, /is not on main or on its release line/);

    const publicOnMain = readTheTag({ tag: "v1.1.0", version: "1.1.0", onLine: false, onMain: true });
    assert.equal(publicOnMain.status, 0, publicOnMain.text);
    assert.match(publicOnMain.outputs, /channel=public/);
});
