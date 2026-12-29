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
	// number is the file's place in the list, from 1: MoltenTerm's own word for it, which the diff of the file repeats
	// instead of the name somebody gave it.
	number int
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
		".secret": true, ".secrets": true,
	}
	secretNames = map[string]bool{
		".npmrc": true, ".pypirc": true, ".netrc": true, ".pgpass": true, ".htpasswd": true, ".dockercfg": true,
		"id_rsa": true, "id_dsa": true, "id_ecdsa": true, "id_ed25519": true, "kubeconfig": true, "credentials": true,
		".git-credentials": true, "secrets": true, "settings.xml": true, ".envrc": true, ".boto": true, ".s3cfg": true,
		".vault-token": true, "wp-config.php": true,
	}
	// The folders whose every file is a login or a key.
	secretDirs = map[string]bool{".ssh": true, ".aws": true, ".gnupg": true, ".kube": true, ".azure": true, ".gcloud": true}
	// A name that says "secret" is a secret's file only when it is data: a source file about secrets is still code.
	dataExts   = map[string]bool{"": true, ".json": true, ".yaml": true, ".yml": true, ".toml": true, ".env": true, ".ini": true, ".txt": true, ".properties": true, ".xml": true, ".conf": true, ".cfg": true, ".plist": true}
	secretWord = regexp.MustCompile(`(?i)secret|credential|password|passwd|private[_-]?key|service[_-]?account|api[_-]?key|(?:auth|access|refresh|bearer|session)[_-]?tokens?|signing[_-]?key|encryption[_-]?key|master[_-]?key`)
	// A text file named like a key, a token or a password holds one: "key.txt", "api-keys.txt", "token.txt".
	secretTextWord = regexp.MustCompile(`(?i)(?:^|[^a-z])(?:keys?|tokens?|secrets?|passwords?|passwd|logins?|pass|pwd|id_rsa|apikeys?)(?:[^a-z]|$)`)
	testRegex      = regexp.MustCompile(`(?i)(^|/)(tests?|__tests__|spec|e2e)/|(_test\.[a-z]+|\.(test|spec)\.[a-z]+|(^|/)test_[^/]*|_spec\.[a-z]+)$`)
	docExts        = map[string]bool{".md": true, ".mdx": true, ".rst": true, ".adoc": true, ".txt": true}
	configExts     = map[string]bool{".json": true, ".yaml": true, ".yml": true, ".toml": true, ".ini": true, ".cfg": true, ".conf": true, ".lock": true, ".mod": true, ".gradle": true, ".xml": true, ".plist": true}
	sourceExts     = map[string]bool{
		".go": true, ".ts": true, ".tsx": true, ".js": true, ".jsx": true, ".mjs": true, ".cjs": true, ".py": true, ".rs": true,
		".java": true, ".kt": true, ".swift": true, ".c": true, ".h": true, ".cc": true, ".cpp": true, ".hpp": true, ".cs": true,
		".rb": true, ".php": true, ".sh": true, ".bash": true, ".zsh": true, ".css": true, ".scss": true, ".sass": true,
		".less": true, ".html": true, ".vue": true, ".svelte": true, ".sql": true, ".lua": true, ".dart": true, ".ex": true, ".exs": true,
	}
	generatedHeader = regexp.MustCompile(`(?i)(code generated\b.*\bdo not edit|^\W{0,4}(auto-?)?generated (by|from)\b|@generated\b)`)
)

// classifyPath tells what a file is for the ranking (kind…), and why it is left out of the diff, if it is.
func classifyPath(p string) (int, string) {
	lower := strings.ToLower(p)
	base := path.Base(lower)
	ext := path.Ext(base)
	dirs := strings.Split(path.Dir(lower), "/")
	for i, dir := range dirs {
		switch {
		case secretDirs[dir]:
			return kindOther, leftSecret
		case dir == ".docker" && base == "config.json", dir == "gh" && i > 0 && dirs[i-1] == ".config" && base == "hosts.yml":
			return kindOther, leftSecret
		case dir == "config" && (base == "database.yml" || base == "database.yaml"):
			return kindOther, leftSecret
		}
	}
	switch {
	case base == ".env" || strings.HasPrefix(base, ".env."), strings.HasSuffix(base, ".env"):
		return kindOther, leftSecret
	case secretExts[ext], secretNames[base], strings.HasPrefix(base, "id_rsa"), strings.HasPrefix(base, "id_ed25519"), strings.HasPrefix(base, "terraform.tfstate"), strings.HasPrefix(base, "terraform.tfvars"):
		return kindOther, leftSecret
	case secretExtInName(base):
		return kindOther, leftSecret
	case dataExts[ext] && secretWord.MatchString(base):
		return kindOther, leftSecret
	case ext == ".txt" && secretTextWord.MatchString(strings.TrimSuffix(base, ext)):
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

// secretExtInName: a key's extension anywhere in a name, "server.key.bak", "cert.pem.old", "prod.tfvars.json".
func secretExtInName(base string) bool {
	parts := strings.Split(base, ".")
	for _, part := range parts[1:] {
		if secretExts["."+part] {
			return true
		}
	}
	return false
}

// cleanPatch is a patch as the prompt shows it: a private key is left out whole, a line that looks like a secret is left
// out, a link, address or mention is dropped, and the whole is cut at a line to maxRunes. cut tells whether lines were
// left past it.
func cleanPatch(patch string, maxRunes int) (string, bool) {
	patch = stripInvisible(strings.ToValidUTF8(strings.ReplaceAll(patch, "\r\n", "\n"), ""))
	var b strings.Builder
	used := 0
	cut := false
	lines := strings.Split(patch, "\n")
	inKey := keyLines(lines)
	for i, line := range lines {
		if inKey[i] && i > 0 && inKey[i-1] {
			continue
		}
		switch {
		case inKey[i]:
			line = patchMarker(line) + keyMark
		case secretLine(line):
			line = patchMarker(line) + secretLineMark
		default:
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
		if secretName(p) {
			left = leftSecret
		}
		file := diffFile{
			path: p, status: f.Status, additions: max(0, f.Additions), deletions: max(0, f.Deletions), kind: kind, left: left,
		}
		// A file renamed from a secret's name or to it is a secret's file, by either name.
		if prev := strings.TrimSpace(f.PreviousFilename); prev != "" {
			if _, prevLeft := classifyPath(prev); prevLeft == leftSecret || secretName(prev) {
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
	for i, f := range candidates {
		f.number = i + 1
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

// secretName: a file's name that carries a secret itself (a token in a path), whatever the file is.
func secretName(name string) bool {
	return secretLine(name) || keyBeginRegex.MatchString(name)
}

// pathWords is a file's name as the agent reads it: one line, no hidden character, no address, nothing that looks like a
// secret.
func pathWords(name string) string {
	if secretName(name) {
		return nameMark
	}
	return milestones.CutRunes(milestones.OneLine(milestones.WithoutPersonalData(stripInvisible(name))), maxPathRunes)
}

// facts is what MoltenTerm knows of a file: its status and its counts.
func (f diffFile) facts() string {
	return safeStatus(f.status) + ", +" + strconv.Itoa(f.additions) + " -" + strconv.Itoa(f.deletions)
}

// names are the names the pull request gave the file, quoted: they are a stranger's words, so they stand between quotes on
// the line, after what MoltenTerm says of the file.
func (f diffFile) names() string {
	text := "name given by the pull request: " + quoted(pathWords(f.path))
	if f.oldPath != "" && f.oldPath != f.path {
		text += ", renamed from " + quoted(pathWords(f.oldPath))
	}
	return text
}

// safeStatus is a file's status as GitHub names it, nothing else.
func safeStatus(status string) string {
	switch status {
	case "added", "removed", "modified", "renamed", "copied", "changed", "unchanged":
		return status
	}
	return "changed"
}
