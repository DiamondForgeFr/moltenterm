// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// Package workfolder is the agents' work folder of a project (FR-MAT-001 AC18, #2969): .molten/work/<ticket>/ in the
// repository, git-ignored, where an agent keeps what the developer may want again (mockups, captures, reports) instead
// of a session-temporary folder that a restart empties. Every file in it is a material of the project (the Materials
// registry reads it); this package only knows the folders: where they are, how they are named, and how a file is put in
// one without ever leaving the project.
//
// Every write goes through a handle on the work folder (os.Root), opened one folder at a time, never through a link: a
// link in the folder (a cloned repository can carry one) would lead a write out of the project, or over a file the
// project tracks. A path is never resolved and then written: the folder that was checked is the folder that is written.
//
// It is read by `molten work path` (wsh) and by the registry (wavesrv), so it stays small: no registry, no RPC.
package workfolder

import (
	"bytes"
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"io/fs"
	"log"
	"os"
	"os/exec"
	pathpkg "path"
	"path/filepath"
	"slices"
	"sort"
	"strconv"
	"strings"
	"sync"
	"time"
	"unicode"

	"github.com/wavetermdev/waveterm/pkg/molten"
	"github.com/wavetermdev/waveterm/pkg/molten/spawns"
)

const (
	// The work folder is <project>/.molten/work.
	MoltenName = ".molten"
	WorkName   = "work"
	// MiscName holds what an agent shows that belongs to no ticket: misc/<YYYY-MM-DD>/.
	MiscName   = "misc"
	DayLayout  = "2006-01-02"
	IgnoreName = ".gitignore"
	// RecordName is the hidden file at the root of the work folder that keeps the hash of each file MoltenTerm last wrote
	// into a copy, so a refresh replaces a file only while it is still what MoltenTerm wrote.
	RecordName = ".written.json"
	// IgnoreText is the whole .gitignore of the work folder: it ignores itself and everything beside it, so the
	// project's own .gitignore is never touched and nothing of the folder can be committed by accident.
	IgnoreText = "*\n"
	// ExcludeLine goes to the repository's own info/exclude as well, so a work folder whose .gitignore was deleted,
	// replaced or cloned from someone else's is still ignored.
	ExcludeLine    = "/.molten/work/"
	ExcludeComment = "# MoltenTerm: the agents' work folder is never committed"
	// IgnoreWarning is said when the work folder's own .gitignore does not ignore everything.
	IgnoreWarning = "the work folder's .gitignore does not ignore everything: git may track what agents keep there"

	DirMode  = 0o700
	FileMode = 0o600

	maxSlugLen   = 40
	maxNameLen   = 120
	maxCopyTry   = 1000
	maxSmallRead = 1 << 20
	titleTimeout = 5 * time.Second
	gitTimeout   = 10 * time.Second
	ghMaxAnswer  = 64 * 1024
)

// excludeForms are the ways info/exclude can already name the work folder.
var excludeForms = []string{"/.molten/work/", "/.molten/work", ".molten/work/", ".molten/work"}

// MainRoot is the folder a project's work folder lives in: the main checkout of the repository that holds folder (a
// linked worktree is mapped back through the git common folder, so an agent working in one writes to the main
// checkout's work folder), its git root, or the folder itself when it is not in a repository. The materials registry
// keys its drawers by the same folder.
func MainRoot(folder string) string {
	if folder == "" {
		return ""
	}
	folder = filepath.Clean(folder)
	root := molten.FindGitRoot(folder)
	if root == "" {
		return folder
	}
	if main := molten.MainCheckoutOfTree(root); main != "" {
		return filepath.Clean(main)
	}
	return root
}

// ProjectRoot is MainRoot for a folder that must be in a git repository: `molten work path` never creates a folder in
// a place that is no project (the home folder, a scratch folder).
func ProjectRoot(dir string) (string, error) {
	if dir == "" || !filepath.IsAbs(dir) {
		return "", fmt.Errorf("give an absolute folder")
	}
	dir = filepath.Clean(dir)
	if molten.FindGitRoot(dir) == "" {
		return "", fmt.Errorf("%s is not inside a git repository: run this from the project's folder", dir)
	}
	return MainRoot(dir), nil
}

// Root is the work folder of a project.
func Root(project string) string {
	return filepath.Join(project, MoltenName, WorkName)
}

// Folder is a ticket's folder (or the day's misc folder) of a project's work folder.
type Folder struct {
	Project string
	Root    string
	// Path is the folder, absolute.
	Path string
	// Name is the folder under the work folder, with slashes: "2969-work-folder", "2969" or "misc/2026-12-15".
	Name   string
	Ticket int
	// Created: this call made the folder.
	Created bool
	// Warning: something the developer should know about the folder, "" when there is nothing (see IgnoreWarning).
	Warning string
}

// TicketOfName is the ticket a folder name starts with ("2969-work-folder" and "2969" are 2969), 0 for any other name.
func TicketOfName(name string) int {
	digits := 0
	for digits < len(name) && name[digits] >= '0' && name[digits] <= '9' {
		digits++
	}
	if digits == 0 || digits > 9 || (digits < len(name) && name[digits] != '-') {
		return 0
	}
	n, err := strconv.Atoi(name[:digits])
	if err != nil {
		return 0
	}
	return n
}

var accentFold = strings.NewReplacer(
	"à", "a", "á", "a", "â", "a", "ã", "a", "ä", "a", "å", "a", "æ", "ae", "ç", "c", "è", "e", "é", "e", "ê", "e", "ë", "e",
	"ì", "i", "í", "i", "î", "i", "ï", "i", "ñ", "n", "ò", "o", "ó", "o", "ô", "o", "õ", "o", "ö", "o", "ø", "o", "œ", "oe",
	"ù", "u", "ú", "u", "û", "u", "ü", "u", "ý", "y", "ÿ", "y", "ß", "ss",
)

// Slug is a ticket's title as a short folder name: lower case, letters and digits, words joined by a dash, at most 40
// characters cut at a word. "" for a title with nothing to keep.
func Slug(title string) string {
	title = accentFold.Replace(strings.ToLower(title))
	var b strings.Builder
	dash := false
	for _, r := range title {
		if (r >= 'a' && r <= 'z') || (r >= '0' && r <= '9') {
			b.WriteRune(r)
			dash = false
			continue
		}
		if !dash && b.Len() > 0 {
			b.WriteByte('-')
			dash = true
		}
	}
	slug := strings.TrimRight(b.String(), "-")
	if len(slug) > maxSlugLen {
		slug = slug[:maxSlugLen]
		if i := strings.LastIndex(slug, "-"); i > maxSlugLen/2 {
			slug = slug[:i]
		}
		slug = strings.TrimRight(slug, "-")
	}
	return slug
}

// FolderName is a ticket's folder: <N>-<short title>, or <N> alone without a title.
func FolderName(ticket int, title string) string {
	name := strconv.Itoa(ticket)
	if slug := Slug(title); slug != "" {
		return name + "-" + slug
	}
	return name
}

// SafeName makes a file name safe to write in the work folder: no separator, no character a system refuses, no control
// or direction character, not hidden, at most 120 characters with its extension kept.
func SafeName(name string) string {
	name = strings.Map(func(r rune) rune {
		switch {
		case unicode.IsControl(r) || unicode.Is(unicode.Cf, r) || unicode.Is(unicode.Zl, r) || unicode.Is(unicode.Zp, r):
			return -1
		case strings.ContainsRune(`/\:*?"<>|`, r):
			return '-'
		}
		return r
	}, name)
	name = strings.TrimLeft(strings.TrimSpace(name), ".")
	name = strings.TrimRight(name, ". ")
	if runes := []rune(name); len(runes) > maxNameLen {
		ext := filepath.Ext(name)
		if len([]rune(ext)) > 16 {
			ext = ""
		}
		keep := maxNameLen - len([]rune(ext))
		name = string(runes[:keep]) + ext
	}
	if name == "" {
		return "file"
	}
	return name
}

func realOrClean(path string) string {
	if real, err := filepath.EvalSymlinks(path); err == nil {
		return real
	}
	return filepath.Clean(path)
}

// Inside tells whether a path is in the project's work folder, links followed.
func Inside(project string, path string) bool {
	_, _, ok := Locate(project, path)
	return ok
}

// Locate says where a path is in a project's work folder: the folder it belongs to ("2969-work-folder", "misc/2026-12-15",
// "" for a file at the root of the work folder) and that folder's ticket (0 for none). ok is false for a path that is not
// in the work folder. Links are followed on both sides, so a project under a linked folder is found as well.
func Locate(project string, path string) (string, int, bool) {
	if project == "" || path == "" {
		return "", 0, false
	}
	root := realOrClean(Root(project))
	rel, err := filepath.Rel(root, realOrClean(path))
	if err != nil || rel == "." || rel == ".." || strings.HasPrefix(rel, ".."+string(filepath.Separator)) || filepath.IsAbs(rel) {
		return "", 0, false
	}
	parts := strings.Split(filepath.ToSlash(rel), "/")
	if len(parts) < 2 {
		return "", 0, true
	}
	first := parts[0]
	if first == MiscName {
		if len(parts) >= 3 {
			return MiscName + "/" + parts[1], 0, true
		}
		return MiscName, 0, true
	}
	return first, TicketOfName(first), true
}

// stepDir opens the folder name of parent as a handle of its own, and creates it when create is set and it is missing.
// It refuses a link (to a folder or to anything else) and anything that is not a folder, and it checks that the handle it
// opened is the folder it looked at, so a folder swapped for a link in between is refused too. shown is the path for
// the messages. made tells whether this call made the folder.
func stepDir(parent *os.Root, name string, shown string, create bool) (*os.Root, bool, error) {
	made := false
	info, err := parent.Lstat(name)
	if errors.Is(err, fs.ErrNotExist) && create {
		err = parent.Mkdir(name, DirMode)
		if err != nil && !errors.Is(err, fs.ErrExist) {
			return nil, false, err
		}
		made = err == nil
		info, err = parent.Lstat(name)
	}
	if err != nil {
		return nil, false, err
	}
	if info.Mode()&fs.ModeSymlink != 0 {
		return nil, false, fmt.Errorf("refused: %s is a link: the work folder holds none, so nothing is written through it", shown)
	}
	if !info.IsDir() {
		return nil, false, fmt.Errorf("refused: %s is not a folder", shown)
	}
	sub, err := parent.OpenRoot(name)
	if err != nil {
		return nil, false, err
	}
	opened, err := sub.Stat(".")
	if err != nil || !os.SameFile(info, opened) {
		sub.Close()
		return nil, false, fmt.Errorf("refused: %s changed while it was opened", shown)
	}
	return sub, made, nil
}

// descend opens the folders parts one below the other, from start, which it leaves open: the handle it returns is the
// last folder's, and the caller closes it. parts is not empty.
func descend(start *os.Root, parts []string, shown string, create bool) (*os.Root, bool, error) {
	cur, owned, made := start, false, false
	for _, part := range parts {
		if shown != "" {
			shown += "/"
		}
		shown += part
		next, m, err := stepDir(cur, part, shown, create)
		if owned {
			cur.Close()
		}
		if err != nil {
			return nil, false, err
		}
		cur, owned, made = next, true, m
	}
	return cur, made, nil
}

// openChain opens the project's folder and the folders under it. The project's own path may go through links (a
// project under /tmp, a mounted folder): it is the one thing that names the project. Nothing under it may.
func openChain(project string, parts []string, create bool) (*os.Root, bool, error) {
	if project == "" || !filepath.IsAbs(project) {
		return nil, false, fmt.Errorf("give the project's absolute folder")
	}
	start, err := os.OpenRoot(filepath.Clean(project))
	if err != nil {
		return nil, false, fmt.Errorf("the project's folder is not readable: %w", err)
	}
	if len(parts) == 0 {
		return start, false, nil
	}
	defer start.Close()
	return descend(start, parts, "", create)
}

// CheckRoot tells whether a project has a work folder, and refuses one that goes anywhere through a link: .molten and
// .molten/work are folders of the project itself.
func CheckRoot(project string) (bool, error) {
	root, _, err := openChain(project, []string{MoltenName, WorkName}, false)
	if err != nil {
		if errors.Is(err, fs.ErrNotExist) {
			return false, nil
		}
		return false, err
	}
	root.Close()
	return true, nil
}

func readSmall(root *os.Root, name string, limit int64) ([]byte, error) {
	f, err := root.Open(name)
	if err != nil {
		return nil, err
	}
	defer f.Close()
	return io.ReadAll(io.LimitReader(f, limit))
}

// ignoresEverything: the work folder's .gitignore has the line * and no line that takes anything back.
func ignoresEverything(text []byte) bool {
	star := false
	for _, line := range strings.Split(string(text), "\n") {
		line = strings.TrimSpace(line)
		switch {
		case line == "*":
			star = true
		case strings.HasPrefix(line, "!"):
			return false
		}
	}
	return star
}

// ensureIgnoreIn writes the work folder's .gitignore when there is none, and never touches one that is there: a file
// the developer edited stays as they wrote it. It tells whether it wrote the file, and warns when the one that is there
// does not ignore everything.
func ensureIgnoreIn(wr *os.Root) (bool, string, error) {
	info, err := wr.Lstat(IgnoreName)
	switch {
	case err == nil:
		if !info.Mode().IsRegular() {
			return false, "", fmt.Errorf("refused: the work folder's %s is not a plain file", IgnoreName)
		}
		text, err := readSmall(wr, IgnoreName, maxSmallRead)
		if err != nil {
			return false, "", err
		}
		if !ignoresEverything(text) {
			return false, IgnoreWarning, nil
		}
		return false, "", nil
	case !errors.Is(err, fs.ErrNotExist):
		return false, "", err
	}
	f, err := wr.OpenFile(IgnoreName, os.O_WRONLY|os.O_CREATE|os.O_EXCL, 0o644)
	if err != nil {
		if errors.Is(err, fs.ErrExist) {
			return false, "", nil
		}
		return false, "", err
	}
	_, werr := f.WriteString(IgnoreText)
	if cerr := f.Close(); werr == nil {
		werr = cerr
	}
	return werr == nil, "", werr
}

func gitOutput(project string, stdin []byte, args ...string) ([]byte, error) {
	ctx, cancel := context.WithTimeout(context.Background(), gitTimeout)
	defer cancel()
	cmd := spawns.Command(ctx, "git", append([]string{"--no-optional-locks"}, args...)...)
	cmd.Dir = project
	// A GIT_DIR handed down by a hook or a shell would make git answer for, and write into, another repository.
	cmd.Env = spawns.GitEnv("GIT_OPTIONAL_LOCKS=0", "GIT_TERMINAL_PROMPT=0")
	if stdin != nil {
		cmd.Stdin = bytes.NewReader(stdin)
	}
	return cmd.Output()
}

// EnsureExclude adds the work folder to the repository's own info/exclude (in the git common folder, so a worktree and
// its main checkout share it), once. It is what keeps the folder out of git when its .gitignore is gone, cloned from
// elsewhere or made to take things back. Nothing happens in a folder that is in no repository.
func EnsureExclude(project string) error {
	if molten.FindGitRoot(project) == "" {
		return nil
	}
	out, err := gitOutput(project, nil, "rev-parse", "--git-common-dir")
	if err != nil {
		return fmt.Errorf("git did not name its folder: %w", err)
	}
	common := strings.TrimSpace(string(out))
	if common == "" {
		return fmt.Errorf("git did not name its folder")
	}
	if !filepath.IsAbs(common) {
		common = filepath.Join(project, common)
	}
	gitRoot, err := os.OpenRoot(common)
	if err != nil {
		return err
	}
	defer gitRoot.Close()
	info, _, err := stepDir(gitRoot, "info", "info", true)
	if err != nil {
		return err
	}
	defer info.Close()
	var existing []byte
	stat, err := info.Lstat("exclude")
	switch {
	case err == nil:
		if !stat.Mode().IsRegular() {
			return fmt.Errorf("refused: info/exclude is not a plain file")
		}
		if existing, err = readSmall(info, "exclude", maxSmallRead); err != nil {
			return err
		}
	case !errors.Is(err, fs.ErrNotExist):
		return err
	}
	for _, line := range strings.Split(string(existing), "\n") {
		if slices.Contains(excludeForms, strings.TrimSpace(line)) {
			return nil
		}
	}
	f, err := info.OpenFile("exclude", os.O_WRONLY|os.O_APPEND|os.O_CREATE, 0o644)
	if err != nil {
		return err
	}
	text := ExcludeComment + "\n" + ExcludeLine + "\n"
	if len(existing) > 0 && !bytes.HasSuffix(existing, []byte("\n")) {
		text = "\n" + text
	}
	_, werr := f.WriteString(text)
	if cerr := f.Close(); werr == nil {
		werr = cerr
	}
	return werr
}

// IgnoredByGit checks, with git itself, that every path (relative to the project, slashes) is ignored: a file that git
// would track is never written, whatever the work folder's .gitignore says. A path git tracks already counts as not
// ignored. It says nothing against a folder that is in no repository, and refuses when git does not answer.
func IgnoredByGit(project string, rels []string) error {
	if len(rels) == 0 || molten.FindGitRoot(project) == "" {
		return nil
	}
	var in bytes.Buffer
	for _, rel := range rels {
		in.WriteString(rel)
		in.WriteByte(0)
	}
	out, err := gitOutput(project, in.Bytes(), "check-ignore", "-z", "--stdin")
	var exit *exec.ExitError
	if err != nil && !(errors.As(err, &exit) && exit.ExitCode() == 1) {
		return fmt.Errorf("refused: git did not say whether the work folder is ignored: %w", err)
	}
	ignored := map[string]bool{}
	for _, path := range strings.Split(string(out), "\x00") {
		if path != "" {
			ignored[path] = true
		}
	}
	for _, rel := range rels {
		if !ignored[rel] {
			return fmt.Errorf("refused: git would track %s: the work folder is not ignored there", rel)
		}
	}
	return nil
}

func protectIn(project string, wr *os.Root) (string, error) {
	_, warning, err := ensureIgnoreIn(wr)
	if err != nil {
		return "", fmt.Errorf("writing the work folder's .gitignore: %w", err)
	}
	if err := EnsureExclude(project); err != nil {
		log.Printf("molten: the work folder is not in the repository's info/exclude: %v\n", err)
	}
	return warning, nil
}

// Protect makes sure git ignores the work folder of a project: its .gitignore (written when missing, never edited) and
// the repository's info/exclude. It returns a warning for a .gitignore that does not ignore everything. The folder must
// exist.
func Protect(project string) (string, error) {
	wr, _, err := openChain(project, []string{MoltenName, WorkName}, false)
	if err != nil {
		return "", err
	}
	defer wr.Close()
	return protectIn(project, wr)
}

// existingTicketFolder is the folder a ticket already has: <N>, or <N>-<anything>; the first by name when several.
func existingTicketFolder(wr *os.Root, ticket int) string {
	dir, err := wr.Open(".")
	if err != nil {
		return ""
	}
	defer dir.Close()
	entries, err := dir.ReadDir(-1)
	if err != nil {
		return ""
	}
	var names []string
	for _, e := range entries {
		if !e.IsDir() || e.Type()&fs.ModeSymlink != 0 {
			continue
		}
		if TicketOfName(e.Name()) == ticket {
			names = append(names, e.Name())
		}
	}
	if len(names) == 0 {
		return ""
	}
	sort.Strings(names)
	return names[0]
}

// Ensure finds or makes the folder of a ticket in the project's work folder (misc/<day> for ticket 0), and writes the
// work folder's .gitignore the first time. A ticket that has a folder keeps it whatever its title is now; titleOf, which
// may be nil, is asked only when the folder is made, and an empty answer gives the folder <N> alone. A link anywhere on
// the way (.molten, the work folder, the ticket's folder) is refused before anything is made through it.
func Ensure(project string, ticket int, titleOf func(ticket int) string, day time.Time) (Folder, error) {
	if project == "" || !filepath.IsAbs(project) {
		return Folder{}, fmt.Errorf("give the project's absolute folder")
	}
	if ticket < 0 || ticket > 999999999 {
		return Folder{}, fmt.Errorf("%d is not a ticket number", ticket)
	}
	project = filepath.Clean(project)
	wr, _, err := openChain(project, []string{MoltenName, WorkName}, true)
	if err != nil {
		return Folder{}, err
	}
	defer wr.Close()
	warning, err := protectIn(project, wr)
	if err != nil {
		return Folder{}, err
	}
	name := MiscName + "/" + day.Format(DayLayout)
	if ticket > 0 {
		name = existingTicketFolder(wr, ticket)
		if name == "" {
			title := ""
			if titleOf != nil {
				title = titleOf(ticket)
			}
			name = FolderName(ticket, title)
		}
	}
	fr, created, err := descend(wr, strings.Split(name, "/"), MoltenName+"/"+WorkName, true)
	if err != nil {
		return Folder{}, err
	}
	fr.Close()
	root := Root(project)
	return Folder{Project: project, Root: root, Path: filepath.Join(root, filepath.FromSlash(name)), Name: name, Ticket: ticket, Created: created, Warning: warning}, nil
}

// Gh runs the user's gh in a folder; a variable so tests answer without one.
var Gh = func(ctx context.Context, dir string, args ...string) ([]byte, error) {
	program, err := exec.LookPath("gh")
	if err != nil {
		return nil, err
	}
	cmd := spawns.Command(ctx, program, args...)
	cmd.Dir = dir
	// Nothing may wait for a prompt: this runs for an agent that reads one line.
	cmd.Env = append(os.Environ(), "GH_PROMPT_DISABLED=1", "GH_NO_UPDATE_NOTIFIER=1", "NO_COLOR=1", "GIT_TERMINAL_PROMPT=0")
	out, err := cmd.Output()
	if err != nil {
		return nil, err
	}
	if len(out) > ghMaxAnswer {
		return nil, fmt.Errorf("gh answer too large")
	}
	return out, nil
}

// TicketTitle reads a ticket's title with gh, in the project's folder; "" when gh does not answer (not installed, not
// signed in, no network, no such ticket), and the folder is then <N> alone.
func TicketTitle(dir string, ticket int) string {
	ctx, cancel := context.WithTimeout(context.Background(), titleTimeout)
	defer cancel()
	out, err := Gh(ctx, dir, "issue", "view", strconv.Itoa(ticket), "--json", "title", "--jq", ".title")
	if err != nil {
		return ""
	}
	return strings.TrimSpace(string(out))
}

// Piece is a file of a shown thing: the file itself, or a file it needs. Rel is where it sits next to the main file
// (slashes, no climbing); the main file, the first piece, takes its own name.
type Piece struct {
	Src string
	Rel string
}

// errTaken: the name is in use, and a copy never takes the place of a file.
var errTaken = errors.New("the name is taken")

// errEdited: the file changed since it was last read, so it is no longer what MoltenTerm wrote.
var errEdited = errors.New("the file was edited")

func hashFile(path string) ([32]byte, error) {
	var sum [32]byte
	f, err := os.Open(path)
	if err != nil {
		return sum, err
	}
	defer f.Close()
	h := sha256.New()
	if _, err := io.Copy(h, f); err != nil {
		return sum, err
	}
	copy(sum[:], h.Sum(nil))
	return sum, nil
}

func hashIn(root *os.Root, name string) ([32]byte, error) {
	var sum [32]byte
	f, err := root.Open(name)
	if err != nil {
		return sum, err
	}
	defer f.Close()
	h := sha256.New()
	if _, err := io.Copy(h, f); err != nil {
		return sum, err
	}
	copy(sum[:], h.Sum(nil))
	return sum, nil
}

// parentOf opens the folder a relative file path sits in (slashes, below root), one folder at a time, none of them a
// link. The file's name and a function that closes the handle come with it.
func parentOf(root *os.Root, rel string, create bool) (*os.Root, string, func(), error) {
	dir, name := pathpkg.Split(rel)
	dir = strings.TrimSuffix(dir, "/")
	if dir == "" || dir == "." {
		return root, name, func() {}, nil
	}
	h, _, err := descend(root, strings.Split(dir, "/"), "", create)
	if err != nil {
		return nil, "", nil, err
	}
	return h, name, func() { h.Close() }, nil
}

// lstatRel looks at a file of the copy without following anything: fs.ErrNotExist when it, or a folder above it, is not
// there, any other error for a link on the way.
func lstatRel(root *os.Root, rel string) (fs.FileInfo, error) {
	parent, name, closeParent, err := parentOf(root, rel, false)
	if err != nil {
		return nil, err
	}
	defer closeParent()
	return parent.Lstat(name)
}

// sameIn: the file of the copy is a plain file holding what src holds.
func sameIn(root *os.Root, rel string, src string) bool {
	parent, name, closeParent, err := parentOf(root, rel, false)
	if err != nil {
		return false
	}
	defer closeParent()
	info, err := parent.Lstat(name)
	if err != nil || !info.Mode().IsRegular() {
		return false
	}
	srcInfo, err := os.Stat(src)
	if err != nil || !srcInfo.Mode().IsRegular() || srcInfo.Size() != info.Size() {
		return false
	}
	want, err := hashFile(src)
	if err != nil {
		return false
	}
	got, err := hashIn(parent, name)
	return err == nil && got == want
}

// copyTo writes src as name in a folder, through a temporary file of the same folder, so a reader never sees half a
// file, and returns the hash of what it wrote. The file is never written over a name that is taken (errTaken): it is
// linked into place, which fails when the name exists, and only replace renames over it (the main file of a refresh, and
// a file that is still what MoltenTerm wrote). When still is set, the file is read once more just before the rename and
// left as it is (errEdited) unless it still has that hash.
func copyTo(parent *os.Root, name string, src string, replace bool, still *[32]byte) ([32]byte, error) {
	var sum [32]byte
	if info, err := parent.Lstat(name); err == nil {
		if !replace {
			return sum, errTaken
		}
		if !info.Mode().IsRegular() {
			return sum, fmt.Errorf("refused: %s is not a plain file", name)
		}
	} else if !errors.Is(err, fs.ErrNotExist) {
		return sum, err
	}
	in, err := os.Open(src)
	if err != nil {
		return sum, err
	}
	defer in.Close()
	if info, err := in.Stat(); err != nil || !info.Mode().IsRegular() {
		return sum, fmt.Errorf("refused: %s is not a plain file", filepath.Base(src))
	}
	tmp := fmt.Sprintf("%s.tmp-%d", name, time.Now().UnixNano())
	out, err := parent.OpenFile(tmp, os.O_WRONLY|os.O_CREATE|os.O_EXCL, FileMode)
	if err != nil {
		return sum, err
	}
	defer parent.Remove(tmp)
	h := sha256.New()
	_, err = io.Copy(io.MultiWriter(out, h), in)
	if err == nil {
		err = out.Sync()
	}
	if cerr := out.Close(); err == nil {
		err = cerr
	}
	if err != nil {
		return sum, err
	}
	copy(sum[:], h.Sum(nil))
	if replace {
		if still != nil {
			if now, err := hashIn(parent, name); err != nil || now != *still {
				return sum, errEdited
			}
		}
		return sum, parent.Rename(tmp, name)
	}
	err = parent.Link(tmp, name)
	switch {
	case err == nil:
		return sum, nil
	case errors.Is(err, fs.ErrExist):
		return sum, errTaken
	}
	// A file system with no hard links: the name was free a moment ago, and still is unless someone made it since.
	if _, lerr := parent.Lstat(name); lerr == nil {
		return sum, errTaken
	}
	return sum, parent.Rename(tmp, name)
}

func writeRel(root *os.Root, rel string, src string, replace bool, still *[32]byte) ([32]byte, error) {
	parent, name, closeParent, err := parentOf(root, rel, true)
	if err != nil {
		return [32]byte{}, err
	}
	defer closeParent()
	return copyTo(parent, name, src, replace, still)
}

// hashRel is the hash of a file of the copy, reached with no link on the way.
func hashRel(root *os.Root, rel string) ([32]byte, error) {
	parent, name, closeParent, err := parentOf(root, rel, false)
	if err != nil {
		return [32]byte{}, err
	}
	defer closeParent()
	return hashIn(parent, name)
}

// recordLock serialises the read-merge-write of the record: one process writes the work folders, many goroutines call.
var recordLock sync.Mutex

type record struct {
	Files map[string]string `json:"files"`
}

// readRecord is what the record at the root of the work folder says MoltenTerm last wrote, by path under the work folder.
// A record that is not there, not a plain file or not readable says nothing, and so nothing is ever replaced on its word.
func readRecord(wr *os.Root) map[string]string {
	info, err := wr.Lstat(RecordName)
	if err != nil || !info.Mode().IsRegular() {
		return map[string]string{}
	}
	data, err := readSmall(wr, RecordName, maxSmallRead)
	if err != nil {
		return map[string]string{}
	}
	var rec record
	if json.Unmarshal(data, &rec) != nil || rec.Files == nil {
		return map[string]string{}
	}
	return rec.Files
}

// recordWrites keeps the hash of each file just written (by path under the work folder). It is written like any file of
// the copy: through the handle, with git asked first, and never over anything but a plain file of its own.
func recordWrites(project string, wr *os.Root, written map[string][32]byte) error {
	if len(written) == 0 {
		return nil
	}
	if err := IgnoredByGit(project, workPath(RecordName)); err != nil {
		return err
	}
	recordLock.Lock()
	defer recordLock.Unlock()
	if info, err := wr.Lstat(RecordName); err == nil && !info.Mode().IsRegular() {
		return fmt.Errorf("refused: the work folder's %s is not a plain file", RecordName)
	}
	known := readRecord(wr)
	for rel, sum := range written {
		known[rel] = hex.EncodeToString(sum[:])
	}
	data, err := json.Marshal(record{Files: known})
	if err != nil {
		return err
	}
	tmp := fmt.Sprintf("%s.tmp-%d", RecordName, time.Now().UnixNano())
	f, err := wr.OpenFile(tmp, os.O_WRONLY|os.O_CREATE|os.O_EXCL, FileMode)
	if err != nil {
		return err
	}
	defer wr.Remove(tmp)
	_, err = f.Write(data)
	if cerr := f.Close(); err == nil {
		err = cerr
	}
	if err != nil {
		return err
	}
	return wr.Rename(tmp, RecordName)
}

func keepRecord(project string, wr *os.Root, written map[string][32]byte) {
	if err := recordWrites(project, wr, written); err != nil {
		log.Printf("molten: what was written in the work folder is not recorded, so a later refresh keeps those files as they are: %v\n", err)
	}
}

// targets is where each piece goes when the main file goes to mainRel: the main file there, the others next to it
// (slashes, relative to the same folder).
func targets(mainRel string, pieces []Piece) ([]string, error) {
	rtn := make([]string, len(pieces))
	rtn[0] = mainRel
	dir := pathpkg.Dir(mainRel)
	for i := 1; i < len(pieces); i++ {
		rel := pathpkg.Clean(pieces[i].Rel)
		if rel == "." || !filepath.IsLocal(filepath.FromSlash(rel)) {
			return nil, fmt.Errorf("refused: %s leaves the folder it is copied to", pieces[i].Rel)
		}
		rtn[i] = pathpkg.Join(dir, rel)
	}
	return rtn, nil
}

func stemOf(name string) string {
	stem := strings.TrimSuffix(name, filepath.Ext(name))
	if stem == "" {
		return name
	}
	return stem
}

func folderParts(name string) ([]string, error) {
	if name == "" || !filepath.IsLocal(filepath.FromSlash(name)) {
		return nil, fmt.Errorf("refused: %q is no folder of the work folder", name)
	}
	return strings.Split(name, "/"), nil
}

func workPath(rels ...string) []string {
	rtn := make([]string, len(rels))
	for i, rel := range rels {
		rtn[i] = MoltenName + "/" + WorkName + "/" + rel
	}
	return rtn
}

// Place puts a shown file in a folder: alone as its own name when it has no other piece, else in a folder of its name
// that keeps the pieces' layout, so a page still finds its images. Nothing is ever overwritten: a name taken by another
// content gets "-2", "-3"; the same content under the name is the same copy, so showing a file twice copies it once.
// The folder is opened again, one folder at a time with no link on the way, and every write is relative to it, so a
// folder that was swapped for a link since Ensure made it is refused, not followed. Git must ignore each file it writes.
// It returns the main file's path and whether it wrote anything.
func Place(folder Folder, pieces []Piece) (string, bool, error) {
	if len(pieces) == 0 {
		return "", false, fmt.Errorf("nothing to copy")
	}
	parts, err := folderParts(folder.Name)
	if err != nil {
		return "", false, err
	}
	wr, _, err := openChain(folder.Project, []string{MoltenName, WorkName}, false)
	if err != nil {
		return "", false, err
	}
	defer wr.Close()
	fr, _, err := descend(wr, parts, MoltenName+"/"+WorkName, false)
	if err != nil {
		return "", false, err
	}
	defer fr.Close()
	base := SafeName(filepath.Base(pieces[0].Src))
	multi := len(pieces) > 1
	for n := 1; n <= maxCopyTry; n++ {
		var mainRel string
		if multi {
			stem := SafeName(stemOf(base))
			if n > 1 {
				stem = fmt.Sprintf("%s-%d", stem, n)
			}
			mainRel = stem + "/" + base
		} else if n == 1 {
			mainRel = base
		} else {
			mainRel = fmt.Sprintf("%s-%d%s", stemOf(base), n, filepath.Ext(base))
		}
		rels, err := targets(mainRel, pieces)
		if err != nil {
			return "", false, err
		}
		_, err = lstatRel(fr, rels[0])
		if err != nil && !errors.Is(err, fs.ErrNotExist) {
			return "", false, err
		}
		if err == nil {
			if placed := sameCopy(fr, rels, pieces); placed {
				return filepath.Join(folder.Path, filepath.FromSlash(mainRel)), false, nil
			}
			continue
		}
		inProject := make([]string, len(rels))
		for i, rel := range rels {
			// A link on the way is refused here, in our words: git would refuse the path beyond it in its own.
			if _, err := lstatRel(fr, rel); err != nil && !errors.Is(err, fs.ErrNotExist) {
				return "", false, err
			}
			inProject[i] = MoltenName + "/" + WorkName + "/" + folder.Name + "/" + rel
		}
		if err := IgnoredByGit(folder.Project, inProject); err != nil {
			return "", false, err
		}
		taken := false
		written := map[string][32]byte{}
		for i, p := range pieces {
			sum, err := writeRel(fr, rels[i], p.Src, false, nil)
			if err == nil {
				written[folder.Name+"/"+rels[i]] = sum
				continue
			}
			if !errors.Is(err, errTaken) {
				keepRecord(folder.Project, wr, written)
				return "", false, err
			}
			if i == 0 {
				taken = true
				break
			}
		}
		keepRecord(folder.Project, wr, written)
		if taken {
			continue
		}
		return filepath.Join(folder.Path, filepath.FromSlash(mainRel)), true, nil
	}
	return "", false, fmt.Errorf("no free name for %s in %s", base, folder.Name)
}

func sameCopy(root *os.Root, rels []string, pieces []Piece) bool {
	for i, p := range pieces {
		if !sameIn(root, rels[i], p.Src) {
			return false
		}
	}
	return true
}

// relInWork is a path's place under the project's work folder, with slashes: "2969-x/index/index.html".
func relInWork(project string, path string) (string, bool) {
	for _, pair := range [][2]string{{Root(project), path}, {realOrClean(Root(project)), realOrClean(path)}} {
		rel, err := filepath.Rel(pair[0], pair[1])
		if err == nil && rel != "." && filepath.IsLocal(rel) {
			return filepath.ToSlash(rel), true
		}
	}
	return "", false
}

// Refresh brings a copy Place made up to date with its source, in place, so the copy stays one: its main file is
// written over, a piece it lacks is added, and a piece that is there and differs is written over only while it still holds
// what MoltenTerm wrote last (the record of the work folder says so); a file edited in the copy keeps its edit. Every
// replacement is a rename through the folder handle, of a plain file reached with no link on the way, and git must ignore
// the path. It makes sure the work folder is ignored first. It tells whether anything changed. The copy must be in the
// project's work folder.
func Refresh(project string, main string, pieces []Piece) (bool, error) {
	if len(pieces) == 0 || !Inside(project, main) {
		return false, fmt.Errorf("refused: %s is not in the work folder", main)
	}
	mainRel, ok := relInWork(project, main)
	if !ok {
		return false, fmt.Errorf("refused: %s is not in the work folder", main)
	}
	rels, err := targets(mainRel, pieces)
	if err != nil {
		return false, err
	}
	wr, _, err := openChain(project, []string{MoltenName, WorkName}, false)
	if err != nil {
		return false, err
	}
	defer wr.Close()
	if _, err := protectIn(project, wr); err != nil {
		return false, err
	}
	known := readRecord(wr)
	var todo []refreshWrite
	for i, p := range pieces {
		info, err := lstatRel(wr, rels[i])
		if errors.Is(err, fs.ErrNotExist) {
			todo = append(todo, refreshWrite{i: i})
			continue
		}
		if err != nil {
			return false, err
		}
		if info.Mode()&fs.ModeSymlink != 0 {
			return false, fmt.Errorf("refused: %s is a link: the work folder holds none, so nothing is written through it", rels[i])
		}
		if !info.Mode().IsRegular() {
			return false, fmt.Errorf("refused: %s is not a plain file", rels[i])
		}
		if sameIn(wr, rels[i], p.Src) {
			continue
		}
		if i == 0 {
			todo = append(todo, refreshWrite{i: i, replace: true})
			continue
		}
		// A file other than the main one is replaced only while it is what MoltenTerm wrote: if it differs, whoever works
		// in the copy edited it, and their edit stays.
		current, err := hashRel(wr, rels[i])
		if err != nil || known[rels[i]] != hex.EncodeToString(current[:]) {
			log.Printf("molten: %s was edited in the copy, so it is kept as it is\n", rels[i])
			continue
		}
		todo = append(todo, refreshWrite{i: i, replace: true, still: &current})
	}
	if len(todo) == 0 {
		return false, nil
	}
	writes := make([]string, len(todo))
	for j, w := range todo {
		writes[j] = rels[w.i]
	}
	if err := IgnoredByGit(project, workPath(writes...)); err != nil {
		return false, err
	}
	changed := false
	written := map[string][32]byte{}
	defer func() { keepRecord(project, wr, written) }()
	for _, w := range todo {
		sum, err := writeRel(wr, rels[w.i], pieces[w.i].Src, w.replace, w.still)
		switch {
		case errors.Is(err, errTaken):
			continue
		case errors.Is(err, errEdited):
			log.Printf("molten: %s was edited in the copy while it was refreshed, so it is kept as it is\n", rels[w.i])
			continue
		case err != nil:
			return changed, err
		}
		written[rels[w.i]] = sum
		changed = true
	}
	return changed, nil
}

// refreshWrite is a file of a copy that a refresh writes: i is its piece; replace says it is renamed over a file that is
// there, and still the hash that file must still have for that.
type refreshWrite struct {
	i       int
	replace bool
	still   *[32]byte
}
