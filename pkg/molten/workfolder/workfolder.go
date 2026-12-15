// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// Package workfolder is the agents' work folder of a project (FR-MAT-001 AC18, #2969): .molten/work/<ticket>/ in the
// repository, git-ignored, where an agent keeps what the developer may want again (mockups, captures, reports) instead
// of a session-temporary folder that a restart empties. Every file in it is a material of the project (the Materials
// registry reads it); this package only knows the folders: where they are, how they are named, and how a file is put in
// one without ever leaving the project.
//
// It is read by `molten work path` (wsh) and by the registry (wavesrv), so it stays small: no registry, no RPC.
package workfolder

import (
	"context"
	"crypto/sha256"
	"errors"
	"fmt"
	"io"
	"io/fs"
	"os"
	"os/exec"
	"path/filepath"
	"sort"
	"strconv"
	"strings"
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
	// IgnoreText is the whole .gitignore of the work folder: it ignores itself and everything beside it, so the
	// project's own .gitignore is never touched and nothing of the folder can be committed by accident.
	IgnoreText = "*\n"

	DirMode  = 0o700
	FileMode = 0o600

	maxSlugLen   = 40
	maxNameLen   = 120
	maxCopyTry   = 1000
	titleTimeout = 5 * time.Second
	ghMaxAnswer  = 64 * 1024
)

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

func within(dir string, path string) bool {
	rel, err := filepath.Rel(dir, path)
	return err == nil && rel != ".." && !strings.HasPrefix(rel, ".."+string(filepath.Separator)) && !filepath.IsAbs(rel)
}

func realOrClean(path string) string {
	if real, err := filepath.EvalSymlinks(path); err == nil {
		return real
	}
	return filepath.Clean(path)
}

// insideProject refuses a path that leads out of the project: the part of it that exists is resolved, links followed,
// and must be under the project's own real path. A link that dangles is refused too, as a place the folder would be
// made through.
func insideProject(project string, path string) error {
	realProject, err := filepath.EvalSymlinks(project)
	if err != nil {
		return fmt.Errorf("the project's folder is not readable: %w", err)
	}
	probe := filepath.Clean(path)
	for {
		real, err := filepath.EvalSymlinks(probe)
		if err == nil {
			if !within(realProject, real) {
				return fmt.Errorf("refused: %s is outside the project", path)
			}
			return nil
		}
		if info, lerr := os.Lstat(probe); lerr == nil && info.Mode()&os.ModeSymlink != 0 {
			return fmt.Errorf("refused: %s goes through a link that leads nowhere", path)
		}
		parent := filepath.Dir(probe)
		if parent == probe {
			return fmt.Errorf("refused: %s is not under the project", path)
		}
		probe = parent
	}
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

// EnsureIgnore writes the work folder's .gitignore when there is none, and never touches one that is there: a file the
// developer edited stays as they wrote it, and a work folder is never left without one, since a public repository must
// not receive what agents keep in it. It tells whether it wrote the file.
func EnsureIgnore(root string) (bool, error) {
	path := filepath.Join(root, IgnoreName)
	if _, err := os.Lstat(path); err == nil {
		return false, nil
	} else if !errors.Is(err, fs.ErrNotExist) {
		return false, err
	}
	f, err := os.OpenFile(path, os.O_WRONLY|os.O_CREATE|os.O_EXCL, 0o644)
	if err != nil {
		if errors.Is(err, fs.ErrExist) {
			return false, nil
		}
		return false, err
	}
	_, werr := f.WriteString(IgnoreText)
	if cerr := f.Close(); werr == nil {
		werr = cerr
	}
	return werr == nil, werr
}

// existingTicketFolder is the folder a ticket already has: <N>, or <N>-<anything>; the first by name when several.
func existingTicketFolder(root string, ticket int) string {
	entries, err := os.ReadDir(root)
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
// may be nil, is asked only when the folder is made, and an empty answer gives the folder <N> alone. A path that leads
// outside the project (the work folder or the ticket's folder is a link out) is refused before anything is made.
func Ensure(project string, ticket int, titleOf func(ticket int) string, day time.Time) (Folder, error) {
	if project == "" || !filepath.IsAbs(project) {
		return Folder{}, fmt.Errorf("give the project's absolute folder")
	}
	if ticket < 0 || ticket > 999999999 {
		return Folder{}, fmt.Errorf("%d is not a ticket number", ticket)
	}
	project = filepath.Clean(project)
	root := Root(project)
	if err := insideProject(project, root); err != nil {
		return Folder{}, err
	}
	if err := os.MkdirAll(root, DirMode); err != nil {
		return Folder{}, err
	}
	if err := insideProject(project, root); err != nil {
		return Folder{}, err
	}
	if _, err := EnsureIgnore(root); err != nil {
		return Folder{}, fmt.Errorf("writing the work folder's .gitignore: %w", err)
	}
	name := MiscName + "/" + day.Format(DayLayout)
	if ticket > 0 {
		name = existingTicketFolder(root, ticket)
		if name == "" {
			title := ""
			if titleOf != nil {
				title = titleOf(ticket)
			}
			name = FolderName(ticket, title)
		}
	}
	path := filepath.Join(root, filepath.FromSlash(name))
	if err := insideProject(project, path); err != nil {
		return Folder{}, err
	}
	_, statErr := os.Lstat(path)
	created := errors.Is(statErr, fs.ErrNotExist)
	if err := os.MkdirAll(path, DirMode); err != nil {
		return Folder{}, err
	}
	if err := insideProject(project, path); err != nil {
		return Folder{}, err
	}
	return Folder{Project: project, Root: root, Path: path, Name: name, Ticket: ticket, Created: created}, nil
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

func sameFile(a string, b string) bool {
	ia, err := os.Stat(a)
	if err != nil || !ia.Mode().IsRegular() {
		return false
	}
	ib, err := os.Stat(b)
	if err != nil || !ib.Mode().IsRegular() || ia.Size() != ib.Size() {
		return false
	}
	ha, err := hashFile(a)
	if err != nil {
		return false
	}
	hb, err := hashFile(b)
	return err == nil && ha == hb
}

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

// copyInto writes src to dst through a temporary file renamed into place, so a reader never sees half a file and a link
// planted at dst is replaced, not followed.
func copyInto(src string, dst string) error {
	if err := os.MkdirAll(filepath.Dir(dst), DirMode); err != nil {
		return err
	}
	in, err := os.Open(src)
	if err != nil {
		return err
	}
	defer in.Close()
	tmp := fmt.Sprintf("%s.tmp-%d", dst, time.Now().UnixNano())
	out, err := os.OpenFile(tmp, os.O_WRONLY|os.O_CREATE|os.O_EXCL, FileMode)
	if err != nil {
		return err
	}
	_, err = io.Copy(out, in)
	if err == nil {
		err = out.Sync()
	}
	if cerr := out.Close(); err == nil {
		err = cerr
	}
	if err == nil {
		err = os.Rename(tmp, dst)
	}
	if err != nil {
		os.Remove(tmp)
	}
	return err
}

// target is where each piece goes when the main file goes to main: the main file there, the others next to it.
func targets(main string, pieces []Piece) ([]string, error) {
	rtn := make([]string, len(pieces))
	rtn[0] = main
	dir := filepath.Dir(main)
	for i := 1; i < len(pieces); i++ {
		rel := filepath.Clean(filepath.FromSlash(pieces[i].Rel))
		if !filepath.IsLocal(rel) {
			return nil, fmt.Errorf("refused: %s leaves the folder it is copied to", pieces[i].Rel)
		}
		rtn[i] = filepath.Join(dir, rel)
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

// Place puts a shown file in a folder: alone as its own name when it has no other piece, else in a folder of its name
// that keeps the pieces' layout, so a page still finds its images. Nothing is ever overwritten: a name taken by another
// content gets "-2", "-3"; the same content under the name is the same copy, so showing a file twice copies it once. It
// returns the main file's path and whether it wrote anything.
func Place(folder Folder, pieces []Piece) (string, bool, error) {
	if len(pieces) == 0 {
		return "", false, fmt.Errorf("nothing to copy")
	}
	if err := insideProject(folder.Project, folder.Path); err != nil {
		return "", false, err
	}
	base := SafeName(filepath.Base(pieces[0].Src))
	multi := len(pieces) > 1
	for n := 1; n <= maxCopyTry; n++ {
		var main string
		if multi {
			stem := SafeName(stemOf(base))
			if n > 1 {
				stem = fmt.Sprintf("%s-%d", stem, n)
			}
			main = filepath.Join(folder.Path, stem, base)
		} else if n == 1 {
			main = filepath.Join(folder.Path, base)
		} else {
			main = filepath.Join(folder.Path, fmt.Sprintf("%s-%d%s", stemOf(base), n, filepath.Ext(base)))
		}
		dsts, err := targets(main, pieces)
		if err != nil {
			return "", false, err
		}
		if _, err := os.Lstat(main); errors.Is(err, fs.ErrNotExist) {
			for i, p := range pieces {
				if err := copyInto(p.Src, dsts[i]); err != nil {
					return "", false, err
				}
			}
			return main, true, nil
		}
		same := true
		for i, p := range pieces {
			if !sameFile(p.Src, dsts[i]) {
				same = false
				break
			}
		}
		if same {
			return main, false, nil
		}
	}
	return "", false, fmt.Errorf("no free name for %s in %s", base, folder.Name)
}

// Refresh brings a copy Place made up to date with its source: the pieces that changed are written over it, in place,
// so the copy stays one. It tells whether anything changed. The copy must be in the project's work folder.
func Refresh(project string, main string, pieces []Piece) (bool, error) {
	if len(pieces) == 0 || !Inside(project, main) {
		return false, fmt.Errorf("refused: %s is not in the work folder", main)
	}
	if err := insideProject(project, main); err != nil {
		return false, err
	}
	dsts, err := targets(main, pieces)
	if err != nil {
		return false, err
	}
	changed := false
	for i, p := range pieces {
		if sameFile(p.Src, dsts[i]) {
			continue
		}
		if err := copyInto(p.Src, dsts[i]); err != nil {
			return changed, err
		}
		changed = true
	}
	return changed, nil
}
