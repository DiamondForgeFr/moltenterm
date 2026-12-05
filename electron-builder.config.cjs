const { Arch } = require("electron-builder");
const pkg = require("./package.json");
const fs = require("fs");
const path = require("path");
const { ElectronFuses } = require("./build/moltenterm/electron-fuses.cjs"); // MOLTENTERM-PATCH (#1975)
const { verifyPackagedLicenses } = require("./build/moltenterm/package-licenses.cjs"); // MOLTENTERM-PATCH (#2126)

const windowsShouldSign = !!process.env.SM_CODE_SIGNING_CERT_SHA1_HASH;
// MOLTENTERM-PATCH (#507): set only by scripts/macos-signing/package.mjs, inside its ephemeral signing session. Without
// it the build is unchanged: ad hoc in release.yml (`-c.mac.identity=-`), unsigned or local identity elsewhere.
const macDeveloperIdSigning = process.env.MOLTENTERM_MACOS_SIGNING === "developer-id";

/**
 * @type {import('electron-builder').Configuration}
 * @see https://www.electron.build/configuration/configuration
 */
const config = {
    appId: pkg.build.appId,
    productName: pkg.productName,
    executableName: pkg.productName,
    artifactName: "${productName}-${platform}-${arch}-${version}.${ext}",
    generateUpdatesFilesForAllChannels: true,
    npmRebuild: false,
    nodeGypRebuild: false,
    electronCompile: false,
    // MOLTENTERM-PATCH (#1975): the fuses of every packaged build, flipped right before signing; the set and its reasons
    // are in build/moltenterm/electron-fuses.cjs, and scripts/moltenterm-check-fuses.mjs reads them back.
    electronFuses: ElectronFuses,
    // MOLTENTERM-PATCH (#2829): only the Chromium locales of the interface languages MoltenTerm ships ("en" keeps
    // en-US and en-GB). The interface language comes from app.getPreferredSystemLanguages(), which the bundle's
    // localizations do not change; the others cost about 7.7 MB (Linux) to 7.9 MB (macOS) per package.
    electronLanguages: ["en", "fr"],
    files: [
        {
            from: "./dist",
            to: "./dist",
            // MOLTENTERM-PATCH (#458): the small molten program (cmd/molten) ships next to wsh.
            // MOLTENTERM-PATCH (#2126): dist/licenses holds the build's licence work files; the notices ship as a resource.
            filter: [
                "**/*",
                "!bin/*",
                "bin/wavesrv.${arch}*",
                "bin/wsh*",
                "bin/molten-*",
                "!tsunamiscaffold/**/*",
                "!licenses/**/*",
            ],
        },
        {
            from: ".",
            to: ".",
            filter: ["package.json"],
        },
        "!node_modules", // We don't need electron-builder to package in Node modules as Vite has already bundled any code that our program is using.
    ],
    extraResources: [
        {
            from: "dist/tsunamiscaffold",
            to: "tsunamiscaffold",
        },
        // MOLTENTERM-PATCH (#1870): the licence texts travel with every build (AGPL-3.0 for MoltenTerm's files, Apache-2.0
        // for Wave's, the mods permission, the notices and the trademark policy).
        {
            from: ".",
            to: "licenses",
            filter: ["LICENSE", "LICENSE-APACHE", "LICENSE-EXCEPTION", "NOTICE", "TRADEMARKS.md"],
        },
        // MOLTENTERM-PATCH (#2126): the third-party notices (scripts/moltenterm-notices.mjs), which the About panel opens.
        // Electron's and Chromium's licence files are kept by electron-builder; afterPack checks all of them.
        {
            from: "dist/licenses",
            to: "licenses",
            filter: ["THIRD-PARTY-NOTICES.txt"],
        },
    ],
    directories: {
        output: "make",
    },
    asarUnpack: [
        "dist/bin/**/*", // wavesrv and wsh binaries
        "dist/schema/**/*", // schema files for Monaco editor
    ],
    mac: {
        target: [
            {
                target: "zip",
                arch: ["arm64", "x64"],
            },
            {
                target: "dmg",
                arch: ["arm64", "x64"],
            },
        ],
        category: "public.app-category.developer-tools",
        icon: "build/moltenterm/icon.icns", // MOLTENTERM-PATCH (#4)
        minimumSystemVersion: "13.0.0", // MOLTENTERM-PATCH (#1590): Electron 45 requires macOS 13 or later.
        mergeASARs: true,
        singleArchFiles: "**/dist/bin/wavesrv.*",
        entitlements: "build/entitlements.mac.plist",
        entitlementsInherit: "build/entitlements.mac.plist",
        // MOLTENTERM-PATCH (#507): the identity is the certificate fingerprint the session imported (CSC_NAME); the sign
        // hook refuses anything else, and notarization uses the session's API key (APPLE_API_KEY*).
        ...(macDeveloperIdSigning && {
            identity: process.env.CSC_NAME,
            hardenedRuntime: true,
            forceCodeSigning: true,
            notarize: true,
            sign: "./scripts/macos-signing/builder-hooks.cjs",
        }),
        // MOLTENTERM-PATCH (#4): permission prompts name the product from package.json.
        extendInfo: {
            NSContactsUsageDescription: `A CLI application running in ${pkg.productName} wants to use your contacts.`,
            NSRemindersUsageDescription: `A CLI application running in ${pkg.productName} wants to use your reminders.`,
            NSLocationWhenInUseUsageDescription:
                `A CLI application running in ${pkg.productName} wants to use your location information while active.`,
            NSLocationAlwaysUsageDescription:
                `A CLI application running in ${pkg.productName} wants to use your location information, even in the background.`,
            NSCameraUsageDescription: `A CLI application running in ${pkg.productName} wants to use the camera.`,
            NSMicrophoneUsageDescription: `A CLI application running in ${pkg.productName} wants to use your microphone.`,
            NSCalendarsUsageDescription: `A CLI application running in ${pkg.productName} wants to use Calendar data.`,
            NSLocationUsageDescription: `A CLI application running in ${pkg.productName} wants to use your location information.`,
            NSAppleEventsUsageDescription: `A CLI application running in ${pkg.productName} wants to use AppleScript.`,
        },
    },
    linux: {
        artifactName: "${name}-${platform}-${arch}-${version}.${ext}",
        category: "TerminalEmulator",
        icon: "build/moltenterm/icon.png", // MOLTENTERM-PATCH (#4)
        executableName: pkg.name,
        target: ["zip", "deb", "rpm", "snap", "AppImage", "pacman"],
        synopsis: pkg.description,
        // MOLTENTERM-PATCH (#508): a deb needs a maintainer with an address, which package.json's author lacks.
        maintainer: process.env.MOLTENTERM_MAINTAINER || "DiamondForge <noreply@github.com>",
        description: null,
        desktop: {
            entry: {
                Name: pkg.productName,
                Comment: pkg.description,
                Keywords: "developer;terminal;emulator;",
                Categories: "Development;Utility;",
            },
        },
        executableArgs: ["--enable-features", "UseOzonePlatform", "--ozone-platform-hint", "auto"], // Hint Electron to use Ozone abstraction layer for native Wayland support
    },
    deb: {
        afterInstall: "build/moltenterm/deb-postinstall.tpl", // MOLTENTERM-PATCH (#4): Moltenterm paths
    },
    win: {
        target: ["nsis", "msi", "zip"],
        icon: "build/moltenterm/icon.png", // MOLTENTERM-PATCH (#4)
        // MOLTENTERM-PATCH (#508): no Windows build is published yet (#289); a signed one names its own publisher,
        // never Wave's.
        signtoolOptions: windowsShouldSign && {
            signingHashAlgorithms: ["sha256"],
            publisherName: process.env.MOLTENTERM_WIN_PUBLISHER || "DiamondForge",
            certificateSubjectName: process.env.MOLTENTERM_WIN_PUBLISHER || "DiamondForge",
            certificateSha1: process.env.SM_CODE_SIGNING_CERT_SHA1_HASH,
        },
    },
    appImage: {
        license: "LICENSE",
    },
    snap: {
        base: "core22",
        confinement: "classic",
        allowNativeWayland: true,
        artifactName: "${name}_${version}_${arch}.${ext}",
    },
    rpm: {
        // this should remove /usr/lib/.build-id/ links which can conflict with other electron apps like slack
        fpm: ["--rpm-rpmbuild-define", "_build_id_links none"],
    },
    // MOLTENTERM-PATCH (#5): no update feed. `null` rather than a deleted key:
    // without the key, electron-builder infers a GitHub feed from the git remote.
    publish: null,
    afterPack: (context) => {
        verifyPackagedLicenses(context); // MOLTENTERM-PATCH (#2126)
        // This is a workaround to restore file permissions to the wavesrv binaries on macOS after packaging the universal binary.
        if (context.electronPlatformName === "darwin" && context.arch === Arch.universal) {
            const packageBinDir = path.resolve(
                context.appOutDir,
                `${pkg.productName}.app/Contents/Resources/app.asar.unpacked/dist/bin`
            );

            // Reapply file permissions to the wavesrv binaries in the final app package
            fs.readdirSync(packageBinDir, {
                recursive: true,
                withFileTypes: true,
            })
                .filter((f) => f.isFile() && f.name.startsWith("wavesrv"))
                .forEach((f) => fs.chmodSync(path.resolve(f.parentPath ?? f.path, f.name), 0o755)); // 0o755 corresponds to -rwxr-xr-x
        }
    },
};

module.exports = config;
