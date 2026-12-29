#!/bin/sh
# Copyright 2026, DiamondForge
# SPDX-License-Identifier: AGPL-3.0-only
#
# Builds a Moltenterm gold from the current commit and delivers it where the installed gold looks for updates (#64):
# ~/Library/Application Support/Moltenterm Local Builds/gold/ (MOLTENTERM_GOLD_DIR overrides it). macOS only.
#
# Signing (#224): with the "MoltenTerm Local" identity (MOLTENTERM_SIGNING_IDENTITY overrides the name), created once by
# scripts/moltenterm-local-signing-identity.sh. With it, macOS keeps the Files and Folders and Full Disk Access grants
# from one gold to the next; ad hoc, the fallback, it forgets them at every gold.
#
# usage: scripts/moltenterm-build-gold.sh [--allow-dirty]
set -e
cd "$(dirname "$0")/.."

if [ "$(uname)" != "Darwin" ]; then
    echo "the gold delivery is macOS only" >&2
    exit 1
fi
if [ "$1" != "--allow-dirty" ] && [ -n "$(git status --porcelain --untracked-files=no)" ]; then
    echo "the tree has uncommitted changes: commit them, or pass --allow-dirty" >&2
    exit 1
fi

# The gold is built with the toolchain go.mod pins, like CI (#258): GOTOOLCHAIN makes go fetch it when the local one
# differs. A GOTOOLCHAIN already set by the caller is kept, and the check fails when it selects another version.
GOTOOLCHAIN=${GOTOOLCHAIN:-$(node scripts/moltenterm-go-toolchain.mjs)}
export GOTOOLCHAIN
node scripts/moltenterm-go-toolchain.mjs --check

BUILD_ID=$(date +%s)
# A build run (Mission Control) works in a worktree detached at the commit: it names the branch the commit was taken from,
# the trunk or a release line (FR-REL-009), for the app's identity and the manifest. By hand, the checked-out branch does.
MOLTENTERM_BUILD_BRANCH=${MOLTEN_BUILD_BRANCH:-}
export MOLTENTERM_BUILD_BRANCH
ARCH=$(uname -m)
[ "$ARCH" = "x86_64" ] && ARCH=x64

echo "▶ phase: build"
# codesign refuses an identity the system does not trust, so only a VALID one is used: the check never creates one, as
# creating it needs the developer's approval and the build may run detached.
SIGNING_IDENTITY=${MOLTENTERM_SIGNING_IDENTITY:-MoltenTerm Local}
if MOLTENTERM_SIGNING_IDENTITY="$SIGNING_IDENTITY" ./scripts/moltenterm-local-signing-identity.sh --check; then
    MAC_IDENTITY=$SIGNING_IDENTITY
    echo "signing: $SIGNING_IDENTITY"
else
    MAC_IDENTITY=-
    echo "⚠ warning: no valid code-signing identity \"$SIGNING_IDENTITY\": this gold is signed ad hoc, and macOS will" >&2
    echo "  forget the permissions given to the previous one; an installed gold also refuses it as an update (#663)." >&2
    echo "  Run scripts/moltenterm-local-signing-identity.sh once." >&2
fi

task build:backend
# electron-builder ships all of dist/bin: wsh and molten binaries left by builds of other versions must not ride along
# (#184, #458).
VERSION=$(node version.cjs)
for f in dist/bin/wsh-* dist/bin/molten-*; do
    [ -e "$f" ] || continue
    case "$f" in
        dist/bin/wsh-"$VERSION"-* | dist/bin/molten-"$VERSION"-*) ;;
        *) rm -f "$f" ;;
    esac
done
MOLTENTERM_BUILD_CHANNEL=gold MOLTENTERM_BUILD_ID=$BUILD_ID npm run build:prod
# The third-party notices (#2126): electron-builder ships them, and its afterPack hook refuses a package without them.
node scripts/moltenterm-notices.mjs
# The gold has an icon and a name of its own (scripts/moltenterm-gen-icons.mjs, #191), so it is told apart from dev
# builds in the Dock and in Spotlight.
# electron-builder signs every nested helper and framework before the app, with the entitlements of the config. A
# self-signed identity has no "Developer ID Application:" prefix; electron-builder still takes it as a non-Apple
# certificate when it is named.
# The gold has its own bundle identifier (#509, GoldIdentifier in frontend/util/moltenterm-gold.ts), so that a release
# installed beside it never takes over its privacy grants; the build channel gives it its own folders.
CSC_IDENTITY_AUTO_DISCOVERY=false npx electron-builder -c electron-builder.config.cjs -c.buildVersion="$BUILD_ID" \
    -c.appId=fr.diamondforge.moltenterm.gold \
    -c.productName="MoltenTerm Gold" -c.mac.icon=build/moltenterm/icon-gold.icns -c.mac.identity="$MAC_IDENTITY" \
    -p never --mac dir --"$ARCH"

APP_DIR=make/mac-$ARCH
[ "$ARCH" = "x64" ] && APP_DIR=make/mac

echo "▶ phase: deliver"
APP=$(ls -d "$APP_DIR"/*.app | head -1)
codesign --verify --deep --strict "$APP"
codesign -d -r- "$APP" 2>&1 | grep "designated"
node scripts/moltenterm-gold-deliver.mjs --app "$APP" --build-id "$BUILD_ID"
# The delivered copy is the gold; the one electron-builder left would be found by Spotlight as another MoltenTerm.
rm -rf "$APP"
