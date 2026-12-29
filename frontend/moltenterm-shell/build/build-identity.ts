// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// How a Moltenterm build names itself (FR-REL-001), for the status bar badge and the About panel. As in Notulia
// (localIdentity, #1000): a gold IS a version of its own, so a local build is named by its channel, build id and
// commit, and only a release candidate or a public release shows its version number in the badge.

import { MoltentermWaveBaseVersion } from "@/util/moltenterm-identity";
import { t } from "../i18n/i18n";
import { GateChannel, isBuildChannelName, resolveBuildChannel } from "./build-channel";
import type { MoltentermBuildInfo } from "./build-info";

export type BuildChannel = "dev" | "local" | "gold" | "rc" | "public";

// The channels (the keys are compared); their labels are build.channels.<channel>, translated where shown.
export const BuildChannelLabels: Record<BuildChannel, string> = {
    dev: "dev",
    local: "local build",
    gold: "Gold",
    rc: "release candidate",
    public: "release",
};

export function buildChannelLabel(channel: BuildChannel): string {
    return t(`build.channels.${channel}`);
}

export type BuildIdentity = {
    channel: BuildChannel;
    channelLabel: string;
    version: string;
    // What the status bar badge says: the channel for a local build, the version for a release.
    badge: string;
    // "Gold · build 1790928000 · 3 changes since v1.0.0-2"
    buildLine: string;
    // "commit a4e3b72 on develop (uncommitted changes)", or "".
    commitLine: string;
    waveBase: string;
};

// A release line under the default release branch naming, rc-{version} (FR-REL-009). A project that names its lines another
// way shows the branch in the commit line only: a name is never guessed to be a line.
const ReleaseLineBranch = /^rc-\d+\.\d+\.\d+$/;

export function isReleaseLineBranch(branch: string): boolean {
    return ReleaseLineBranch.test(branch ?? "");
}

export function asBuildChannel(value: string): BuildChannel {
    return value in BuildChannelLabels ? (value as BuildChannel) : "local";
}

export function isReleaseChannel(channel: BuildChannel): boolean {
    return channel === "rc" || channel === "public";
}

// Brokk's thought in 3D (FR-BOSS-010 AC1, #2320) exists on every channel (dev, local, gold, release candidate and public
// release), and not on a channel that is not known. `channel` is the gate channel (build-channel.ts gateChannel).
// wavesrv holds the second lock (pkg/molten/buildchannel/buildchannel.go BrainstormAllowed). It is no longer a feature of
// the registry of gated features (FR-BOSS-011, gated-features.ts): it ships, so the developer has no switch for it.
export function brainstormAllowed(channel: GateChannel): boolean {
    return channel != null && isBuildChannelName(channel);
}

// Its scripted replay, the instance checks' synthetic brainstorm, exists on dev and local builds only: not even a gold.
export function brainstormReplayAllowed(channel: GateChannel): boolean {
    return channel === "dev" || channel === "local";
}

function changesLine(build: MoltentermBuildInfo): string {
    const count = build?.changesSinceRelease ?? -1;
    if (!build?.releaseTag) {
        return count >= 0 || build?.commit ? t("build.noReleaseYet") : "";
    }
    if (count < 0) {
        return t("build.after", { tag: build.releaseTag });
    }
    if (count === 0) {
        return t("build.exactly", { tag: build.releaseTag });
    }
    return count === 1
        ? t("build.changesSinceOne", { tag: build.releaseTag })
        : t("build.changesSinceOther", { count, tag: build.releaseTag });
}

// The dev server wins, then a channel the launcher set (Mission Control marks a gold copy), then the build's own.
// version is the one wavesrv reports, else the one stamped at build time.
export function makeBuildIdentity(
    build: MoltentermBuildInfo,
    opts: { isDev: boolean; runtimeChannel?: string; version?: string }
): BuildIdentity {
    const channel: BuildChannel = resolveBuildChannel({
        isDev: opts.isDev,
        runtimeChannel: opts.runtimeChannel,
        buildChannel: build?.channel,
    });
    const version = opts.version || build?.version || "";
    const channelLabel = buildChannelLabel(channel);
    // A local build made from a release line names it, whose changes since the last release are the line's: "Gold · rc-1.2.0".
    const line = !isReleaseChannel(channel) && isReleaseLineBranch(build?.branch) ? build.branch : "";
    const buildLine = [
        channelLabel,
        line,
        build?.buildId ? t("build.buildId", { id: build.buildId }) : "",
        changesLine(build),
    ]
        .filter((s) => s)
        .join(" · ");
    let commitLine = "";
    if (build?.commit) {
        const commit = build.shortCommit || build.commit.slice(0, 7);
        commitLine = build.branch
            ? t("build.commitOnBranch", { commit, branch: build.branch })
            : t("build.commit", { commit });
        if (build.dirty) {
            commitLine = t("build.dirty", { line: commitLine });
        }
    }
    return {
        channel,
        channelLabel,
        version,
        badge: isReleaseChannel(channel) && version ? version : line ? `${channelLabel} · ${line}` : channelLabel,
        buildLine,
        commitLine,
        waveBase: MoltentermWaveBaseVersion,
    };
}
