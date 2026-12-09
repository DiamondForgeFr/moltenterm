// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// The Electron fuses of a packaged build (#1975, FR-BRW-014). electron-builder flips them in the Electron binary right
// before it signs the app (`electronFuses` in electron-builder.config.cjs), and scripts/moltenterm-check-fuses.mjs reads
// them back from the packaged app: this file is the one place that says which are on and which are off.
//
// Dev runs (`task dev`, `task start`, the perf and accessibility scripts) use the binary in node_modules/electron, whose
// fuses stay at Electron's defaults: they keep `--inspect` and `ELECTRON_RUN_AS_NODE`. Only the packaged app is hardened.

const FuseWireOrder = [
    "runAsNode",
    "enableCookieEncryption",
    "enableNodeOptionsEnvironmentVariable",
    "enableNodeCliInspectArguments",
    "enableEmbeddedAsarIntegrityValidation",
    "onlyLoadAppFromAsar",
    "loadBrowserProcessSpecificV8Snapshot",
    "grantFileProtocolExtraPrivileges",
];

const ElectronFuses = {
    // A same-user process could otherwise run its own script under MoltenTerm's signature
    // (`ELECTRON_RUN_AS_NODE=1 MoltenTerm -e ...`), with the privacy grants and keychain access of the app.
    runAsNode: false,
    // Cookie values are written encrypted with the key the system keychain keeps for the app ("MoltenTerm Safe Storage"),
    // so a program that reads the profile folder gets no signed-in session (#2058). A one-way switch: Chromium still
    // reads the rows an earlier version wrote in clear, and emain/moltenterm-cookie-encryption.ts rewrites them once.
    // Turned off again, the encrypted cookies could not be read and every sign-in would be lost.
    enableCookieEncryption: true,
    // NODE_OPTIONS (`--require`, `--inspect`...) and NODE_EXTRA_CA_CERTS are read by the main process otherwise.
    enableNodeOptionsEnvironmentVariable: false,
    // `--inspect`, `--inspect-brk`... and SIGUSR1 would open the main process to any local program otherwise.
    enableNodeCliInspectArguments: false,
    // The app code is app.asar, checked against the hash electron-builder writes into the app (macOS and Windows; Linux
    // ignores the fuse), and nothing else: an `app` folder beside it is never loaded.
    enableEmbeddedAsarIntegrityValidation: true,
    onlyLoadAppFromAsar: true,
    // Still on, as it was. Since #2847 the app page is no longer loaded with loadFile(): the app scheme serves it
    // (emain/moltenterm-app-scheme.ts), and it needs nothing from this fuse. Turning the fuse off would change what a
    // `file:` page of the browser panel may do (a local page the developer allowed, FR-BRW-014, #1978: no fetch(), no
    // service worker, no cross-file request), which is a decision of its own and was not taken there.
    grantFileProtocolExtraPrivileges: true,
};

module.exports = { ElectronFuses, FuseWireOrder };
