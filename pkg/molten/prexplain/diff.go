// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

package prexplain

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"path"
	"regexp"
	"sort"
	"strconv"
	"strings"
	"unicode/utf8"

	"github.com/wavetermdev/waveterm/pkg/molten"
	"github.com/wavetermdev/waveterm/pkg/molten/milestones"
)

// The diff the agent reads is cut to a fixed size. GitHub lists the changed files of a pull request with each file's
// patch; the most telling files come first (source, then tests, then configuration, then documents, each by the size of
// its change), and each file's patch is cut and the whole stays under maxDiffRunes. Left out altogether: lock files,
// generated files, binaries, files that usually hold secrets (their names are not listed, only counted), and any line
// that looks like a secret. What is left out of the diff is told to the agent in the prompt, so it does not guess it.

const (
	filesPerPage = 50
	maxFilePages = 3
	// The patches' total, and each one's, in runes.
	maxDiffRunes      = 24000
	maxFilePatchRunes = 3000
	// A file whose patch would leave less room than this is not shown.
	minPatchRunes = 200
	// The files named in the prompt's list.
	maxListedFiles = 60
	maxPathRunes   = 200

	leftLock      = "lock"
	leftGenerated = "generated"
	leftBinary    = "binary"
	leftSecret    = "secret"
	// leftNoPatch: GitHub gave no patch (a file too large for it, or one it counts as binary).
	leftNoPatch = "nopatch"

	secretLineMark = "[line left out: it looks like a secret]"
)

// The kinds of file, most telling first.
const (
	kindSource = iota
	kindTest
	kindConfig
	kindDoc
	kindOther
)

type diffFile struct {
	path      string
	oldPath   string
	status    string
	additions int
	deletions int
	patch     string
	kind      int
	// left: why the file is not shown (left…), "" when it is.
	left string
}

type ghFile struct {
	Filename         string `json:"filename"`
	PreviousFilename string `json:"previous_filename"`
	Status           string `json:"status"`
	Additions        int    `json:"additions"`
	Deletions        int    `json:"deletions"`
	Patch            string `json:"patch"`
}

// diff is what the prompt shows of the changed files.
type diff struct {
	// files are the ones shown, in order, with their cut patch; listed are those named in the list (never a secret
	// file), in the same order; more counts the listed files that did not fit the list.
	shown  []diffFile
	listed []diffFile
	more   int
	// seen is how many files GitHub listed that were read; unread: the files of the pull request past those.
	seen   int
	unread int
	// left counts the files not shown, by reason.
	left map[string]int
	// cut: some patches were cut or not shown for the size.
	cut bool
}

var (
	lockNames = map[string]bool{
		"package-lock.json": true, "npm-shrinkwrap.json": true, "yarn.lock": true, "pnpm-lock.yaml": true, "bun.lock": true,
		"bun.lockb": true, "go.sum": true, "go.work.sum": true, "cargo.lock": true, "gemfile.lock": true,
		"poetry.lock": true, "pipfile.lock": true, "uv.lock": true, "composer.lock": true, "mix.lock": true,
		"pubspec.lock": true, "podfile.lock": true, "flake.lock": true, "packages.lock.json": true,
	}
	generatedNames    = map[string]bool{"gotypes.d.ts": true, "wshclientapi.ts": true}
	generatedSuffixes = []string{".pb.go", "_pb2.py", ".pb.ts", ".min.js", ".min.css", ".js.map", ".css.map", ".g.dart", ".snap"}
	generatedDirs     = map[string]bool{
		"node_modules": true, "vendor": true, "dist": true, "build": true, ".next": true, "coverage": true, "__generated__": true,
		"generated": true, "__snapshots__": true, "target": true, ".gradle": true, "out": true,
	}
	binaryExts = map[string]bool{
		".png": true, ".jpg": true, ".jpeg": true, ".gif": true, ".webp": true, ".ico": true, ".bmp": true, ".tiff": true,
		".icns": true, ".svg": true, ".woff": true, ".woff2": true, ".ttf": true, ".otf": true, ".eot": true, ".mp3": true,
		".mp4": true, ".mov": true, ".wav": true, ".ogg": true, ".webm": true, ".zip": true, ".gz": true, ".tar": true,
		".tgz": true, ".7z": true, ".rar": true, ".exe": true, ".dll": true, ".so": true, ".dylib": true, ".bin": true,
		".wasm": true, ".class": true, ".jar": true, ".pdf": true, ".sqlite": true, ".db": true, ".glb": true, ".gltf": true,
		".psd": true, ".sketch": true, ".fig": true,
	}
	// The files that hold keys, certificates and credentials, by name or by extension.
	secretExts = map[string]bool{
		".pem": true, ".key": true, ".p12": true, ".pfx": true, ".jks": true, ".keystore": true, ".crt": true, ".cer": true,
		".der": true, ".p8": true, ".ppk": true, ".kdbx": true, ".gpg": true, ".asc": true, ".tfvars": true, ".tfstate": true,
	}
	secretNames = map[string]bool{
		".npmrc": true, ".pypirc": true, ".netrc": true, ".pgpass": true, ".htpasswd": true, ".dockercfg": true,
		"id_rsa": true, "id_dsa": true, "id_ecdsa": true, "id_ed25519": true, "kubeconfig": true, "credentials": true,
		".git-credentials": true, "secrets": true,
	}
	// A name that says "secret" is a secret's file only when it is data: a source file about secrets is still code.
	dataExts   = map[string]bool{"": true, ".json": true, ".yaml": true, ".yml": true, ".toml": true, ".env": true, ".ini": true, ".txt": true, ".properties": true, ".xml": true, ".conf": true, ".cfg": true, ".plist": true}
	secretWord = regexp.MustCompile(`(?i)secret|credential|password|passwd|private[_-]?key|service[_-]?account|api[_-]?key`)
	testRegex  = regexp.MustCompile(`(?i)(^|/)(tests?|__tests__|spec|e2e)/|(_test\.[a-z]+|\.(test|spec)\.[a-z]+|(^|/)test_[^/]*|_spec\.[a-z]+)$`)
	docExts    = map[string]bool{".md": true, ".mdx": true, ".rst": true, ".adoc": true, ".txt": true}
	configExts = map[string]bool{".json": true, ".yaml": true, ".yml": true, ".toml": true, ".ini": true, ".cfg": true, ".conf": true, ".lock": true, ".mod": true, ".gradle": true, ".xml": true, ".plist": true}
	sourceExts = map[string]bool{
		".go": true, ".ts": true, ".tsx": true, ".js": true, ".jsx": true, ".mjs": true, ".cjs": true, ".py": true, ".rs": true,
		".java": true, ".kt": true, ".swift": true, ".c": true, ".h": true, ".cc": true, ".cpp": true, ".hpp": true, ".cs": true,
		".rb": true, ".php": true, ".sh": true, ".bash": true, ".zsh": true, ".css": true, ".scss": true, ".sass": true,
		".less": true, ".html": true, ".vue": true, ".svelte": true, ".sql": true, ".lua": true, ".dart": true, ".ex": true, ".exs": true,
	}
	generatedHeader = regexp.MustCompile(`(?i)(code generated\b.*\bdo not edit|^\W{0,4}(auto-?)?generated (by|from)\b|@generated\b)`)

	// What a secret looks like inside a line: a provider's token, a key's header, credentials in an address, a value
	// given to a name that says it is a secret, a long opaque string.
	secretLineRegexes = []*regexp.Regexp{
		molten.GitHubTokenRe,
		regexp.MustCompile(`\b(?:AKIA|ASIA|AGPA|AIDA|AROA|ANPA|ANVA)[A-Z0-9]{16}\b`),
		regexp.MustCompile(`\bxox[abprs]-[A-Za-z0-9-]{10,}`),
		regexp.MustCompile(`\b[spr]k_(?:live|test)_[A-Za-z0-9]{10,}`),
		regexp.MustCompile(`\bsk-[A-Za-z0-9_-]{20,}`),
		regexp.MustCompile(`\bAIza[0-9A-Za-z_-]{35}`),
		regexp.MustCompile(`\beyJ[A-Za-z0-9_-]{8,}\.eyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]*`),
		regexp.MustCompile(`-----BEGIN [A-Z ]*PRIVATE KEY`),
		regexp.MustCompile(`(?i)\bbearer\s+[A-Za-z0-9._~+/=-]{16,}`),
		regexp.MustCompile(`[A-Za-z][A-Za-z0-9+.-]*://[^\s/:@]+:[^\s/@]+@`),
		regexp.MustCompile(`(?i)\b[\w.-]*(?:pass(?:word|wd)?|secret|token|api[_-]?key|apikey|access[_-]?key|private[_-]?key|credential)[\w.-]*["']?\s*[:=]\s*(?:["'][^"'\s]{8,}["']|[A-Za-z0-9+/=_-]{16,})`),
	}
	opaqueRegex = regexp.MustCompile(`[A-Za-z0-9+_=]{40,}`)
	digitRegex  = regexp.MustCompile(`[0-9]`)
	letterRegex = regexp.MustCompile(`[A-Za-z]`)
)

// classifyPath tells what a file is for the ranking (kind…), and why it is left out of the diff, if it is.
func classifyPath(p string) (int, string) {
	lower := strings.ToLower(p)
	base := path.Base(lower)
	ext := path.Ext(base)
	for _, dir := range strings.Split(path.Dir(lower), "/") {
		if dir == ".ssh" || dir == ".aws" || dir == ".gnupg" {
			return kindOther, leftSecret
		}
	}
	switch {
	case base == ".env" || strings.HasPrefix(base, ".env."), strings.HasSuffix(base, ".env"):
		return kindOther, leftSecret
	case secretExts[ext], secretNames[base], strings.HasPrefix(base, "id_rsa"), strings.HasPrefix(base, "id_ed25519"), strings.HasPrefix(base, "terraform.tfstate"):
		return kindOther, leftSecret
	case dataExts[ext] && secretWord.MatchString(base):
		return kindOther, leftSecret
	case lockNames[base], ext == ".lock":
		return kindConfig, leftLock
	case generatedNames[base]:
		return kindOther, leftGenerated
	case binaryExts[ext]:
		return kindOther, leftBinary
	}
	for _, suffix := range generatedSuffixes {
		if strings.HasSuffix(base, suffix) {
			return kindOther, leftGenerated
		}
	}
	for _, dir := range strings.Split(path.Dir(lower), "/") {
		if generatedDirs[dir] {
			return kindOther, leftGenerated
		}
	}
	switch {
	case testRegex.MatchString(lower):
		return kindTest, ""
	case docExts[ext]:
		return kindDoc, ""
	case sourceExts[ext]:
		return kindSource, ""
	case configExts[ext] || strings.HasPrefix(base, "."):
		return kindConfig, ""
	}
	return kindOther, ""
}

// secretLine: a line of a patch that looks like a secret. The patch's own markers (+, -, a space) are not part of it.
func secretLine(line string) bool {
	for _, re := range secretLineRegexes {
		if re.MatchString(line) {
			return true
		}
	}
	for _, run := range opaqueRegex.FindAllString(line, -1) {
		if digitRegex.MatchString(run) && letterRegex.MatchString(run) {
			return true
		}
	}
	return false
}

// cleanPatch is a patch as the prompt shows it: a line that looks like a secret is left out, a link, address or mention
// is dropped, and the whole is cut at a line to maxRunes. cut tells whether lines were left past it.
func cleanPatch(patch string, maxRunes int) (string, bool) {
	patch = strings.ToValidUTF8(strings.ReplaceAll(patch, "\r\n", "\n"), "")
	var b strings.Builder
	used := 0
	cut := false
	for _, line := range strings.Split(patch, "\n") {
		if secretLine(line) {
			mark := ""
			if line != "" && (line[0] == '+' || line[0] == '-' || line[0] == ' ') {
				mark = line[:1]
			}
			line = mark + secretLineMark
		} else {
			line = milestones.WithoutPersonalData(line)
		}
		line = milestones.CutRunes(strings.TrimRight(line, " \t"), 400)
		size := utf8.RuneCountInString(line) + 1
		if used+size > maxRunes {
			cut = true
			break
		}
		used += size
		b.WriteString(line)
		b.WriteByte('\n')
	}
	return strings.TrimRight(b.String(), "\n"), cut
}

// headerGenerated: the first lines of a patch say a tool wrote the file.
func headerGenerated(patch string) bool {
	for i, line := range strings.Split(patch, "\n") {
		if i >= 12 {
			break
		}
		if strings.HasPrefix(line, "+") && generatedHeader.MatchString(strings.TrimLeft(line, "+ /#*")) {
			return true
		}
	}
	return false
}

// readFiles reads the changed files of a pull request with their patches: up to maxFilePages pages, as many as the pull
// request has. seen is how many were read.
func readFiles(ctx context.Context, gh ghFunc, dir string, repo string, number int, total int) ([]ghFile, error) {
	if gh == nil {
		return nil, errors.New("gh is not installed")
	}
	var files []ghFile
	for page := 1; page <= maxFilePages; page++ {
		out, err := gh(ctx, dir, "api", fmt.Sprintf("repos/%s/pulls/%d/files?per_page=%d&page=%d", repo, number, filesPerPage, page))
		if err != nil {
			return nil, err
		}
		var batch []ghFile
		if err := json.Unmarshal(out, &batch); err != nil {
			return nil, errors.New("gh api files: unreadable answer")
		}
		files = append(files, batch...)
		if len(batch) < filesPerPage || (total > 0 && len(files) >= total) {
			break
		}
	}
	return files, nil
}

// planDiff chooses what of the files the prompt shows. total is the number of files GitHub says the pull request has.
func planDiff(files []ghFile, total int) diff {
	d := diff{left: map[string]int{}, seen: len(files)}
	if total > len(files) {
		d.unread = total - len(files)
	}
	var candidates []diffFile
	for _, f := range files {
		p := strings.TrimSpace(f.Filename)
		if p == "" || strings.ContainsRune(p, 0) {
			continue
		}
		kind, left := classifyPath(p)
		file := diffFile{
			path: p, status: f.Status, additions: max(0, f.Additions), deletions: max(0, f.Deletions), kind: kind, left: left,
		}
		if prev := strings.TrimSpace(f.PreviousFilename); prev != "" {
			if _, prevLeft := classifyPath(prev); prevLeft == leftSecret {
				file.left = leftSecret
			}
			file.oldPath = prev
		}
		if file.left == "" {
			switch {
			case f.Patch == "":
				file.left = leftNoPatch
			case headerGenerated(f.Patch):
				file.left = leftGenerated
			default:
				file.patch = f.Patch
			}
		}
		if file.left != "" {
			d.left[file.left]++
		}
		if file.left == leftSecret {
			continue
		}
		candidates = append(candidates, file)
	}
	sort.SliceStable(candidates, func(i, j int) bool {
		a, b := candidates[i], candidates[j]
		if (a.left == "") != (b.left == "") {
			return a.left == ""
		}
		if a.kind != b.kind {
			return a.kind < b.kind
		}
		if ac, bc := a.additions+a.deletions, b.additions+b.deletions; ac != bc {
			return ac > bc
		}
		return a.path < b.path
	})
	remaining := maxDiffRunes
	for _, f := range candidates {
		if len(d.listed) < maxListedFiles {
			d.listed = append(d.listed, f)
		} else {
			d.more++
		}
		if f.left != "" {
			continue
		}
		if remaining < minPatchRunes {
			d.cut = true
			continue
		}
		patch, cut := cleanPatch(f.patch, min(maxFilePatchRunes, remaining))
		if patch == "" {
			continue
		}
		d.cut = d.cut || cut
		remaining -= utf8.RuneCountInString(patch)
		f.patch = patch
		d.shown = append(d.shown, f)
	}
	return d
}

func (f diffFile) label() string {
	name := milestones.CutRunes(milestones.OneLine(milestones.WithoutPersonalData(f.path)), maxPathRunes)
	text := name + " (" + f.status + ", +" + strconv.Itoa(f.additions) + " -" + strconv.Itoa(f.deletions) + ")"
	if f.oldPath != "" && f.oldPath != f.path {
		text += " from " + milestones.CutRunes(milestones.OneLine(milestones.WithoutPersonalData(f.oldPath)), maxPathRunes)
	}
	return text
}
