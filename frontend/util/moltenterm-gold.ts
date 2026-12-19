// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// The gold update (#64), shared by emain/moltenterm-update.ts and the renderer: the manifest the gold delivery writes
// (scripts/moltenterm-gold-deliver.mjs) and the rules that decide whether it is an update for the running app.

// must match scripts/moltenterm-gold-deliver.mjs
export const GoldManifestSchema = 1;
// The name inside the gold folder, kept from the first golds so they keep recognising their updates.
export const GoldAppName = "Moltenterm.app";
// The gold's own bundle identifier (#509): releases keep fr.diamondforge.moltenterm, so that one installed beside the
// gold never takes over its macOS privacy grants. scripts/moltenterm-build-gold.sh builds with it.
export const GoldIdentifier = "fr.diamondforge.moltenterm.gold";
export const GoldMaxManifestBytes = 1 << 20;
// The gold says it is the gold (#191): its bundle, Dock and menu name, so it is told apart from a dev build beside it.
export const GoldBundleName = "MoltenTerm Gold.app";
// The delivery folder is named so that Spotlight skips it: only the installed gold is found (#191). Golds installed
// before read the old name, kept as a link to it.
export const GoldFolderName = "gold.noindex";
export const LegacyGoldFolderName = "gold";

// must match the channels in emain/preload.ts
export const MoltentermUpdateCheckChannel = "moltenterm-update-check";
export const MoltentermUpdateApplyChannel = "moltenterm-update-apply";
export const MoltentermUpdateLastChannel = "moltenterm-update-last";

export type GoldNote = { sha: string; subject: string };

export type GoldManifest = {
    schema: number;
    identifier: string;
    productName: string;
    version: string;
    buildId: number;
    builtAt: string;
    commit: string;
    // The branch the commit was taken from: the trunk or a release line (FR-REL-009). Absent in a gold built before the
    // manifest recorded it.
    branch?: string;
    app: string;
    notes: GoldNote[];
};

export type GoldCheck = {
    available: boolean;
    manifest?: GoldManifest;
    // Why a manifest found is not offered (an older build, a broken file…); empty when there is none.
    reason?: string;
};

export type GoldApplyWhen = "now" | "quit";

export type GoldApplyResult = { ok: boolean; error?: string };

// The outcome of the last swap, read once at the next launch.
export type GoldSwapStatus = {
    state: "installed" | "rolledback" | "failed";
    buildId?: number;
    detail?: string;
    unchecked?: boolean;
};

export function checkGoldManifest(manifest: any, ownBuildId: number): GoldCheck {
    if (manifest == null || typeof manifest !== "object") {
        return { available: false, reason: "unreadable manifest" };
    }
    if (manifest.schema !== GoldManifestSchema) {
        return { available: false, reason: `manifest schema ${manifest.schema} is not ${GoldManifestSchema}` };
    }
    if (manifest.identifier !== GoldIdentifier) {
        return { available: false, reason: `the build is ${manifest.identifier}, not ${GoldIdentifier}` };
    }
    if (manifest.app !== GoldAppName) {
        return { available: false, reason: `the app must be ${GoldAppName}` };
    }
    if (!Number.isInteger(manifest.buildId) || manifest.buildId <= 0) {
        return { available: false, reason: "the manifest has no build id" };
    }
    const checked: GoldManifest = { ...manifest, notes: Array.isArray(manifest.notes) ? manifest.notes : [] };
    if (!(manifest.buildId > ownBuildId)) {
        return { available: false, manifest: checked, reason: "not newer than the running build" };
    }
    return { available: true, manifest: checked };
}

export function parseSwapStatus(text: string): GoldSwapStatus {
    const line = (text ?? "").trim();
    // "unchecked": the swap could not check that the new build stayed open, and kept it (#1193).
    const installed = /^installed (\d+)( unchecked)?$/.exec(line);
    if (installed) {
        return { state: "installed", buildId: Number(installed[1]), unchecked: installed[2] != null };
    }
    const rolled = /^rolledback (\d+)$/.exec(line);
    if (rolled) {
        return { state: "rolledback", buildId: Number(rolled[1]) };
    }
    if (line.startsWith("failed")) {
        return { state: "failed", detail: line.replace(/^failed:?\s*/, "") };
    }
    return null;
}

// The .app bundle of a macOS executable path (…/Moltenterm.app/Contents/MacOS/Moltenterm), or null.
// Where an update installs the gold: an installed gold still named as before (Moltenterm.app) becomes
// MoltenTerm Gold.app, in the same folder; any other name the user gave it is kept.
export function goldInstallTarget(installed: string): string {
    const match = /^(.*\/)(moltenterm)\.app$/i.exec(installed ?? "");
    return match ? match[1] + GoldBundleName : installed;
}

export function appBundleOf(execPath: string): string {
    const match = /^(.*\.app)\/Contents\/MacOS\/[^/]+$/.exec(execPath ?? "");
    return match ? match[1] : null;
}
