// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

package pipelinesetup

import (
	"os"
	"path/filepath"
	"strings"
	"testing"

	"github.com/wavetermdev/waveterm/pkg/molten"
)

// What a project publishes (#2800): a packager's config lists the targets of every platform, so a target counts only
// when a workflow that packages the app builds for its platform. The documentation says "Published to" from them.

const electronConfigAllPlatforms = `module.exports = {
    mac: { target: [{ target: "dmg", arch: ["arm64", "x64"] }] },
    linux: { target: ["zip", "deb", "AppImage"] },
    win: { target: ["nsis", "msi", "zip"] },
};`

const releaseOnMacAndLinux = `on:
  push:
    tags: ['v*']
jobs:
  macos:
    runs-on: macos-latest
    steps:
      - run: task package -- --mac zip dmg
  linux:
    runs-on: ${{ matrix.runner }}
    strategy:
      matrix:
        runner: [ubuntu-latest, ubuntu-24.04-arm]
    steps:
      - run: npx electron-builder --linux AppImage deb
`

const windowsJob = `  windows:
    runs-on: windows-latest
    steps:
      - run: npx electron-builder --win nsis msi
`

const testsOnWindows = `on:
  pull_request:
jobs:
  test:
    runs-on: windows-latest
    steps:
      - run: npm test
`

func targetIdsOf(t *testing.T, files map[string]string) []string {
	t.Helper()
	dir := t.TempDir()
	writeFiles(t, dir, files)
	var ids []string
	for _, target := range detectTargets(dir, ReadWorkflows(dir)) {
		ids = append(ids, target.Id)
	}
	return ids
}

func TestOnlyTheTargetsOfThePlatformsAWorkflowBuildsAreDetected(t *testing.T) {
	t.Parallel()
	cases := []struct {
		name  string
		files map[string]string
		want  string
	}{
		{"macOS and Linux built: no Windows installer", map[string]string{
			"electron-builder.config.cjs":   electronConfigAllPlatforms,
			".github/workflows/release.yml": releaseOnMacAndLinux,
		}, "dmg,linux,githubrelease"},
		{"Windows built too", map[string]string{
			"electron-builder.config.cjs":   electronConfigAllPlatforms,
			".github/workflows/release.yml": releaseOnMacAndLinux + windowsJob,
		}, "dmg,linux,nsis,msi,githubrelease"},
		{"a workflow that only tests on Windows builds no installer", map[string]string{
			"electron-builder.config.cjs":   electronConfigAllPlatforms,
			".github/workflows/release.yml": releaseOnMacAndLinux,
			".github/workflows/test.yml":    testsOnWindows,
		}, "dmg,linux,githubrelease"},
		{"a packaging workflow that names no platform: every target of the config", map[string]string{
			"electron-builder.config.cjs":   electronConfigAllPlatforms,
			".github/workflows/release.yml": "on:\n  push:\n    tags: ['v*']\njobs:\n  b:\n    runs-on: x\n    steps:\n      - run: npx electron-builder --publish always\n",
		}, "dmg,linux,nsis,msi,githubrelease"},
		{"a self-hosted runner builds for who knows what", map[string]string{
			"electron-builder.config.cjs":   electronConfigAllPlatforms,
			".github/workflows/release.yml": releaseOnMacAndLinux + "  other:\n    runs-on: [self-hosted, builder]\n    steps:\n      - run: npx electron-builder\n",
		}, "dmg,linux,nsis,msi,githubrelease"},
		{"no workflow: every target of the config", map[string]string{
			"electron-builder.config.cjs": electronConfigAllPlatforms,
		}, "dmg,linux,nsis,msi"},
		{"Tauri's all bundles, built on macOS and Linux", map[string]string{
			"src-tauri/tauri.conf.json": `{ "bundle": { "targets": "all" } }`,
			".github/workflows/release.yml": "on:\n  push:\n    tags: ['v*']\njobs:\n  b:\n    strategy:\n      matrix:\n        os: [macos-latest, ubuntu-22.04]\n    runs-on: ${{ matrix.os }}\n" +
				"    steps:\n      - uses: tauri-apps/tauri-action@v0\n",
		}, "dmg,linux,githubrelease"},
	}
	for _, c := range cases {
		c := c
		t.Run(c.name, func(t *testing.T) {
			t.Parallel()
			if got := strings.Join(targetIdsOf(t, c.files), ","); got != c.want {
				t.Fatalf("targets %s, want %s", got, c.want)
			}
		})
	}
}

func TestTheDocumentSaysPublishedToWhatTheWorkflowsBuild(t *testing.T) {
	t.Parallel()
	dir := t.TempDir()
	writeFiles(t, dir, map[string]string{
		"electron-builder.config.cjs":   electronConfigAllPlatforms,
		".github/workflows/release.yml": releaseOnMacAndLinux,
	})
	p := &molten.Pipeline{Name: "app"}
	f := DetectWith(dir, molten.PipelineReport{Present: true, Valid: true, Pipeline: p})
	doc := BuildTechDoc(TechDocInput{Pipeline: p, Facts: f, Change: TechDocChange{Date: "2026-12-03", Kind: TechDocChangeUpdate, Template: TemplateVersion}})
	if !strings.Contains(doc, "- **Published to:** DMG image, Linux packages, GitHub Release.\n") || strings.Contains(doc, "NSIS") || strings.Contains(doc, "MSI") {
		t.Fatalf("the overview:\n%s", doc[:strings.Index(doc, "## Flow diagram")])
	}
}

// The repository's own document: it is generated from these facts, so one that still names an installer no workflow
// builds, or misses one that it does, is out of date: regenerate it through the pipeline update.
func TestTheCommittedDocumentSaysPublishedToWhatTheReleaseWorkflowBuilds(t *testing.T) {
	t.Parallel()
	root := filepath.Join("..", "..", "..")
	committed, err := os.ReadFile(filepath.Join(root, filepath.FromSlash(TechDocPath)))
	if err != nil {
		t.Fatal(err)
	}
	workflows := ReadWorkflows(root)
	facts := Facts{TagPrefix: "v", Workflows: workflows, Targets: detectTargets(root, workflows)}
	var overview strings.Builder
	writeOverview(&overview, TechDocInput{Facts: facts}, wordsOf(TechDocLangEn), Options{})
	var want string
	for _, line := range strings.Split(overview.String(), "\n") {
		if strings.HasPrefix(line, "- **Published to:**") {
			want = line
		}
	}
	if want == "" {
		t.Fatalf("the generator says nothing of where the project is published:\n%s", overview.String())
	}
	if !strings.Contains(string(committed), want+"\n") {
		t.Fatalf("%s lacks the line %q: regenerate it through the pipeline update", TechDocPath, want)
	}
}
