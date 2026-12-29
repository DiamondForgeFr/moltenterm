// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

package materials

import (
	"context"
	"errors"
	"fmt"
	"io/fs"
	"log"
	"os"
	"path/filepath"
	"regexp"
	"strings"
	"time"

	"github.com/wavetermdev/waveterm/pkg/molten"
	"github.com/wavetermdev/waveterm/pkg/molten/spawns"
	"github.com/wavetermdev/waveterm/pkg/molten/uimsg"
	"github.com/wavetermdev/waveterm/pkg/molten/workfolder"
	"github.com/wavetermdev/waveterm/pkg/panichandler"
)

// The work folder as a source of materials (FR-MAT-001 AC2 and AC18, FR-MAT-003 AC5, #2969): <project>/.molten/work/<ticket>/,
// in the repository and git-ignored, is where an agent keeps what the developer may want again. Every file in it is a
// material of the project (signal 7), with the ticket of its folder. A local file an agent shows (named in an answer,
// signal 3, or opened in MoltenTerm's browser as a file: page, signal 4) is copied into the folder of the ticket at hand
// once, and the registry points to that copy.

const (
	// A pass over a work folder reads this many files at most, this deep.
	maxWorkScan  = 2000
	maxWorkDepth = 8
	// A window that lists the materials asks for a pass no more often than this, per drawer.
	workScanEvery = 5 * time.Second
	// A pass raises this many entries of the notification center at most: the first look at a folder is not a flood.
	maxScanNotices = 20
	gitListTimeout = 10 * time.Second

	// NoticeSource is the source of the entries a new work file raises: quiet, never a toast.
	NoticeSource = "materials"
)

// A file a copy is being written to, or that a tool leaves behind: never a material.
var tempCopyRegex = regexp.MustCompile(`\.tmp-[0-9]+$`)

// gitTracked lists the files git tracks under a project's work folder, as absolute paths: a tracked file is the
// repository's, never a material (AC12 of FR-MAT-001). nil when git does not answer or the project is not a repository.
func gitTracked(project string) map[string]bool {
	if molten.FindGitRoot(project) == "" {
		return nil
	}
	ctx, cancel := context.WithTimeout(context.Background(), gitListTimeout)
	defer cancel()
	cmd := spawns.Command(ctx, "git", "--no-optional-locks", "ls-files", "-z", "--", filepath.Join(workfolder.MoltenName, workfolder.WorkName))
	cmd.Dir = project
	cmd.Env = spawns.GitEnv("GIT_OPTIONAL_LOCKS=0", "GIT_TERMINAL_PROMPT=0")
	out, err := cmd.Output()
	if err != nil {
		return nil
	}
	rtn := map[string]bool{}
	for _, rel := range strings.Split(string(out), "\x00") {
		if rel != "" {
			rtn[filepath.Join(project, filepath.FromSlash(rel))] = true
		}
	}
	return rtn
}

func piecesOf(files []plannedFile) []workfolder.Piece {
	rtn := make([]workfolder.Piece, 0, len(files))
	for i, f := range files {
		p := workfolder.Piece{Src: f.src}
		if i > 0 {
			p.Rel = filepath.ToSlash(f.rel)
		}
		rtn = append(rtn, p)
	}
	return rtn
}

// placeInWork copies a local file an agent shows (named in an answer, opened as a page) into the work folder of the ticket
// at hand, or misc/<date> when there is none, and returns the sighting pointing to that copy. The copy is made once: a
// file inside the work folder is never copied again, the same file shown again refreshes its copy in place, and the
// same content under the same name is the same copy. Only a file in a place where files get lost (a temporary folder, an
// agent's worktree: mayBeLost) is copied into the repository's folder, unless the agent asked for it on purpose
// (explicit, `molten material add`): any other file is the developer's own, kept where it is as a reference, never
// copied into the project. What cannot be copied stays as it was seen (the registry then keeps it as it always did): a
// file that is not a material, over the limit of an automatic copy, holding a secret, or that git would track.
func (r *Registry) placeInWork(c Capture, explicit bool) Capture {
	if c.Path == "" || c.Folder == "" || c.Link != "" || molten.FindGitRoot(c.Folder) == "" {
		return c
	}
	real, kind, _, _, err := r.resolveSource(c.Path, false)
	if err != nil || real == "" || workfolder.Inside(c.Folder, real) {
		return c
	}
	if !explicit && !r.guard.mayBeLost(real) {
		return c
	}
	files, total := r.planFiles(real, kind, c.Linked, c.Sources)
	limit := r.limits.AutoCopy
	if c.Requested {
		limit = r.limits.RequestedCopy
	}
	if total > limit || (!c.AllowSecret && filesHoldSecret(files)) {
		return c
	}
	pieces := piecesOf(files)
	if m, found := r.store.matchShown(c.Project, "", "", "", real); found && m.Original != "" && workfolder.Inside(c.Folder, m.Original) {
		if _, err := workfolder.Refresh(c.Folder, m.Original, pieces); err != nil {
			log.Printf("molten: work copy of %s not refreshed: %v\n", filepath.Base(real), err)
			return c
		}
		c.Shown, c.Path, c.Linked, c.Sources, c.InWork = real, m.Original, nil, nil, true
		return c
	}
	folder, err := workfolder.Ensure(c.Folder, c.Ticket, func(ticket int) string { return r.ticketTitle(c.Folder, ticket) }, r.now())
	if err != nil {
		log.Printf("molten: work folder not made: %v\n", err)
		return c
	}
	main, _, err := workfolder.Place(folder, pieces)
	if err != nil {
		log.Printf("molten: %s not copied into the work folder: %v\n", filepath.Base(real), err)
		return c
	}
	c.Shown, c.Path, c.Linked, c.Sources, c.InWork = real, main, nil, nil, true
	return c
}

// refreshWork brings a material's copy in the work folder up to date with the file as it was shown: a page often receives
// its captures after it was shown, so the end of the turn copies the shown file again over its copy, in place.
func (r *Registry) refreshWork(m molten.Material, folder string) {
	if m.Shown == "" || m.Original == "" || folder == "" {
		return
	}
	real, kind, _, _, err := r.resolveSource(m.Shown, false)
	if err != nil || real == "" {
		return
	}
	files, total := r.planFiles(real, kind, nil, nil)
	if total > r.limits.AutoCopy || filesHoldSecret(files) {
		return
	}
	if _, err := workfolder.Refresh(folder, m.Original, piecesOf(files)); err != nil {
		log.Printf("molten: work copy of %s not refreshed: %v\n", filepath.Base(real), err)
	}
}

// keepWritten records a file an agent wrote in the work folder of its project (signal 7, with the agent known).
func (r *Registry) keepWritten(base Capture, path string) {
	if _, err := os.Lstat(path); err != nil {
		return
	}
	c := base
	c.Source, c.Path, c.Unkept = molten.MaterialSourceWork, path, KindOfPath(path) == ""
	if _, _, err := r.capture(c); err != nil && !errors.Is(err, ErrNotMaterial) {
		log.Printf("molten: work file not kept: %v\n", err)
	}
}

// OpenedPage is signal 4: an agent opened a local page (a file: address) in MoltenTerm's browser. The file is copied into
// the work folder of the ticket at hand and kept (FR-MAT-003 AC5). A remote terminal's files are not this computer's, and
// an address that is not a file of a kept type is not a material.
func (r *Registry) OpenedPage(blockId string, address string) (molten.Material, error) {
	local, ok := LocalFile(address)
	if !ok {
		return molten.Material{}, errors.New("only a file: address of this computer is kept")
	}
	bc := r.context(blockId)
	if bc == nil {
		return molten.Material{}, errors.New("no such terminal")
	}
	if KindOfPath(local.Path) == "" {
		return molten.Material{}, notMaterial("not a kind of file Materials keeps")
	}
	c, remote := r.who(blockId, "", bc)
	if remote {
		return molten.Material{}, errors.New("a remote terminal's files are not on this computer")
	}
	c.Source, c.Path = molten.MaterialSourceOpened, local.Path
	c = r.placeInWork(c, false)
	m, _, err := r.capture(c)
	if err != nil {
		return molten.Material{}, err
	}
	if m.Id == "" {
		return molten.Material{}, errors.New("not kept")
	}
	if m.Shown != "" && r.guard.mayBeLost(m.Shown) {
		r.lock.Lock()
		if len(bc.turn) < maxTurnMaterials {
			bc.turn[m.Id] = true
		}
		r.lock.Unlock()
	}
	return m, nil
}

type workItem struct {
	path string
	real string
	kind string
}

// listWork lists the files of a work folder that a pass reads: regular files only (no link is followed, so nothing
// outside the folder is ever read), no hidden file (the folder's own .gitignore among them), no file git tracks. Every
// entry it looks at counts toward limit, the folders and the files it skips as well, so a folder full of hidden files, of
// links or of empty folders costs a bounded walk.
func listWork(root string, tracked map[string]bool, limit int) []workItem {
	var items []workItem
	visited := 0
	filepath.WalkDir(root, func(path string, d fs.DirEntry, err error) error {
		if path != root {
			visited++
			if visited > limit {
				return filepath.SkipAll
			}
		}
		if err != nil {
			if d != nil && d.IsDir() {
				return filepath.SkipDir
			}
			return nil
		}
		if path == root {
			return nil
		}
		name := d.Name()
		if d.IsDir() {
			rel, _ := filepath.Rel(root, path)
			if strings.HasPrefix(name, ".") || strings.Count(filepath.ToSlash(rel), "/") >= maxWorkDepth {
				return filepath.SkipDir
			}
			return nil
		}
		if !d.Type().IsRegular() || strings.HasPrefix(name, ".") || tempCopyRegex.MatchString(name) || name == "Thumbs.db" || name == "desktop.ini" || tracked[path] {
			return nil
		}
		real, err := filepath.EvalSymlinks(path)
		if err != nil {
			return nil
		}
		items = append(items, workItem{path: path, real: real, kind: KindOfPath(real)})
		return nil
	})
	return items
}

// ScanWork reads a project's work folder (signal 7): each file in it is a material carrying its ticket, copied when seen
// and copied again when it changes; a file of a type Materials never keeps is listed as "Not copied: type"; the files
// of the folder count toward the limits and nothing is ever evicted (a full registry keeps the new ones as references).
// It tells how many materials it made or changed. A file read before and unchanged since costs a stat.
func (r *Registry) ScanWork(key string, folder string) (int, error) {
	r.scanLock.Lock()
	defer r.scanLock.Unlock()
	if key == "" || folder == "" {
		return 0, nil
	}
	exists, err := workfolder.CheckRoot(folder)
	if err != nil {
		return 0, fmt.Errorf("the work folder of %s is not read: %w", filepath.Base(folder), err)
	}
	if !exists {
		return 0, nil
	}
	// Git must answer: a file it tracks is the repository's, never a material, and a pass that cannot tell reads nothing.
	tracked := r.trackedOf(folder)
	if tracked == nil {
		return 0, nil
	}
	if _, err := workfolder.Protect(folder); err != nil {
		return 0, fmt.Errorf("the work folder of %s is not read: %w", filepath.Base(folder), err)
	}
	limit := r.scanLimit
	if limit <= 0 {
		limit = maxWorkScan
	}
	items := listWork(workfolder.Root(folder), tracked, limit)
	have := r.store.originals(key)
	plans := map[string][]plannedFile{}
	assets := map[string]bool{}
	for _, it := range items {
		if it.kind != molten.MaterialKindPage {
			continue
		}
		files, _ := r.planFiles(it.real, it.kind, nil, nil)
		plans[it.real] = files
		for _, f := range files[min(1, len(files)):] {
			if linkedOnlyExt[strings.ToLower(filepath.Ext(f.src))] {
				assets[f.src] = true
			}
		}
	}
	changed, notices := 0, 0
	for _, it := range items {
		// The styles, scripts and fonts a page of the folder loads belong to that page's copy, not to the list.
		if it.kind == "" && assets[it.real] {
			continue
		}
		files := plans[it.real]
		if files == nil {
			files = []plannedFile{{src: it.real, rel: filepath.Base(it.real)}}
		}
		stamp := stampOf(files)
		existing, known := have[it.real]
		if known && existing.Stamp == stamp && settled(existing) {
			continue
		}
		c := Capture{Project: key, Folder: folder, Source: molten.MaterialSourceWork, Path: it.path, InWork: true, Unkept: it.kind == ""}
		if !known {
			notices++
			c.NoNotice = notices > maxScanNotices
		} else {
			c.NoNotice = true
		}
		_, did, err := r.capture(c)
		if err != nil {
			if !errors.Is(err, ErrNotMaterial) {
				log.Printf("molten: work file %s not kept: %v\n", filepath.Base(it.path), err)
			}
			continue
		}
		if did {
			changed++
		}
	}
	return changed, nil
}

// settled: a material of a file that has not changed needs no look at all, whatever came of its copy; only a copy that
// failed is tried again. A file that found no room stays a reference until it changes or the developer keeps it
// (Make room, Keep a copy): a full registry would otherwise read every such file again at each pass.
func settled(m molten.Material) bool {
	switch m.Copy {
	case molten.MaterialCopyType, molten.MaterialCopySecret, molten.MaterialCopyTooLarge, molten.MaterialCopySpaceFull:
		return true
	case molten.MaterialCopyKept:
		return len(m.Versions) > 0
	}
	return false
}

func (r *Registry) trackedOf(project string) map[string]bool {
	if r.tracked == nil {
		return nil
	}
	return r.tracked(project)
}

// scanOf reads the work folder of a pane's project in the background, at the end of its agent's turn.
func (r *Registry) scanOf(bc *blockCtx) {
	_, key, folder := r.contextIdentity(bc)
	r.scanSoon(key, folder, true)
}

func spawnScan(fn func()) {
	go func() {
		defer func() {
			panichandler.PanicHandler("molten:materials:scan", recover())
		}()
		fn()
	}()
}

func spawnIndexRead(fn func()) {
	go func() {
		defer func() {
			panichandler.PanicHandler("molten:materials:read", recover())
		}()
		fn()
	}()
}

func spawnTitleLookup(fn func()) {
	go func() {
		defer func() {
			panichandler.PanicHandler("molten:materials:title", recover())
		}()
		fn()
	}()
}

// scanSoon runs a pass over a drawer's work folder in the background. One runs at a time per drawer; a request that
// comes while one runs makes it run again when it ends, so a file written meanwhile is read. Without force it is asked
// no more than every few seconds: a window that lists the materials asks each time it refreshes.
func (r *Registry) scanSoon(key string, folder string, force bool) {
	if key == "" || folder == "" || r.spawn == nil {
		return
	}
	r.lock.Lock()
	if r.scanning[key] {
		r.rescan[key] = true
		r.lock.Unlock()
		return
	}
	if !force {
		if last, ok := r.scanAt[key]; ok && r.now().Sub(last) < workScanEvery {
			r.lock.Unlock()
			return
		}
	}
	r.scanning[key] = true
	r.scanAt[key] = r.now()
	r.lock.Unlock()
	r.spawn(func() {
		for {
			if _, err := r.ScanWork(key, folder); err != nil {
				log.Printf("molten: %v\n", err)
			}
			r.lock.Lock()
			again := r.rescan[key]
			delete(r.rescan, key)
			if !again {
				delete(r.scanning, key)
				r.scanAt[key] = r.now()
				r.lock.Unlock()
				return
			}
			r.lock.Unlock()
		}
	})
}

// noticeKept raises the quiet entry of the notification center for a new file of a work folder: stored already read,
// never a toast (FR-MAT-003 AC2).
func (r *Registry) noticeKept(m molten.Material) {
	if r.notify == nil {
		return
	}
	folder := m.WorkFolder
	if folder == "" {
		folder = workfolder.MoltenName + "/" + workfolder.WorkName
	}
	input := molten.NotificationInput{
		Key:         "materials:" + m.Id,
		Source:      NoticeSource,
		Kind:        "info",
		Title:       m.Title + " is in Materials",
		TitleText:   uimsg.Make("materials.notice.title", "title", m.Title),
		Message:     "A new file in the work folder " + folder + ".",
		MessageText: uimsg.Make("materials.notice.work", "folder", folder),
		WorkspaceId: m.WorkspaceId,
		Quiet:       true,
	}
	if m.Agent != "" {
		input.Message = m.Agent + " put a new file in the work folder " + folder + "."
		input.MessageText = uimsg.Make("materials.notice.workBy", "agent", m.Agent, "folder", folder)
	}
	r.notify(input)
}
