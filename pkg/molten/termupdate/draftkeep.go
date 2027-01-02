// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

package termupdate

import (
	"bytes"
	"encoding/json"
	"errors"
	"fmt"
	"io/fs"
	"log"
	"os"
	"slices"
	"time"

	"github.com/wavetermdev/waveterm/pkg/util/fileutil"
)

// How the file of a terminal's draft is written (#3212). What a message of the outbox did is only worth what the file says of it
// after a stop: Enter is pressed on none that the file does not know as entered, and the field gives none that it cannot hold.

const (
	// asideSuffix and a number name a file that could not be read, put aside before another one takes its place.
	asideSuffix = ".aside"
	maxAside    = 3

	// A write that failed is tried again, further and further apart.
	keepWaitMin = time.Second
	keepWaitMax = 30 * time.Second
)

// latest is the state the file is to hold.
func (p *draftPane) latest() (s draftState, closed bool) {
	p.lock.Lock()
	defer p.lock.Unlock()
	return p.state, p.closed
}

// save writes the last state, which may be a later one than the caller's: the file holds it once save returns with no error.
func (d *draftDesk) save(p *draftPane) error {
	p.saving.Lock()
	defer p.saving.Unlock()
	state, closed := p.latest()
	return d.write(p, state, closed)
}

// write is save for a caller that has p.saving.
func (d *draftDesk) write(p *draftPane, state draftState, closed bool) error {
	if d.path(p.blockId) == "" {
		return nil
	}
	err := d.writeFile(p, state, closed)
	if failed := err != nil; p.failed.Swap(failed) != failed && failed {
		log.Printf("molten: the draft of block %s could not be kept: %v\n", p.blockId, err)
	}
	return err
}

func (d *draftDesk) writeFile(p *draftPane, state draftState, closed bool) error {
	path := d.path(p.blockId)
	if closed {
		for n := range maxAside {
			os.Remove(asideName(path, n))
		}
	}
	if closed || state.bare() {
		if !closed && p.saved == nil {
			return nil
		}
		if err := os.Remove(path); err != nil && !os.IsNotExist(err) {
			return err
		}
		p.saved = nil
		return nil
	}
	data, err := json.Marshal(state)
	if err != nil || bytes.Equal(data, p.saved) {
		return err
	}
	if err := os.MkdirAll(d.dir, 0700); err != nil {
		return err
	}
	if p.unread {
		if err := putAside(path); err != nil {
			return err
		}
		p.unread = false
	}
	if err := fileutil.AtomicWriteFile(path, data, 0600); err != nil {
		return err
	}
	p.saved = data
	return nil
}

func asideName(path string, n int) string { return fmt.Sprintf("%s%s%d", path, asideSuffix, n+1) }

// putAside keeps a file that could not be read: it may hold messages. There are at most maxAside, of which the oldest goes first.
func putAside(path string) error {
	name, oldest := "", time.Time{}
	for n := range maxAside {
		info, err := os.Lstat(asideName(path, n))
		if errors.Is(err, fs.ErrNotExist) {
			name = asideName(path, n)
			break
		}
		if err != nil {
			return err
		}
		if name == "" || info.ModTime().Before(oldest) {
			name, oldest = asideName(path, n), info.ModTime()
		}
	}
	if err := os.Rename(path, name); err != nil && !errors.Is(err, fs.ErrNotExist) {
		return err
	}
	return nil
}

// draftUndo is what a change that could not be kept is taken back to.
type draftUndo struct {
	state   draftState
	behind  string
	rev     int64
	clients []draftClient
	edits   int
	taken   []string
	read    []OutboxRead
}

func (p *draftPane) undo() draftUndo {
	return draftUndo{state: p.state, behind: p.behind, rev: p.rev, clients: slices.Clone(p.clients), edits: p.edits, taken: p.taken, read: p.read}
}

func (p *draftPane) undoes(was draftUndo) {
	p.state, p.behind, p.rev, p.clients, p.edits, p.taken, p.read = was.state, was.behind, was.rev, was.clients, was.edits, was.taken, was.read
}

// changeKept is change for what must not be if the file does not have it: nothing changed when it gives an error.
func (d *draftDesk) changeKept(blockId string, fn func(p *draftPane)) (view DraftView, err error) {
	told := false
	// It reads the file first, if nobody did.
	p := d.with(blockId, func(*draftPane) {})
	func() {
		p.saving.Lock()
		defer p.saving.Unlock()
		p.lock.Lock()
		defer p.lock.Unlock()
		was := p.undo()
		told = d.applies(p, fn)
		if err = d.write(p, p.state, p.closed); err != nil {
			p.undoes(was)
			d.images.set(blockId, imageIds(p.state))
			told = false
		}
		view = viewOf(p)
	}()
	d.afterSave(blockId, err)
	d.tells(blockId, told, view.Rev)
	return view, err
}

// keeps: the file holds the last state, or cannot.
func (d *draftDesk) keeps(blockId string) error {
	err := d.save(d.pane(blockId))
	d.tellsKept(blockId)
	return err
}

func (d *draftDesk) afterSave(blockId string, err error) {
	d.tellsKept(blockId)
	if err != nil && d.notKept != nil {
		d.notKept(blockId)
	}
}

// tellsKept: the windows hear when the disk stops taking what they change, and when it takes it again.
func (d *draftDesk) tellsKept(blockId string) {
	told, rev := false, int64(0)
	d.with(blockId, func(p *draftPane) {
		if now := p.failed.Load(); !p.closed && now != p.unkept {
			p.unkept, told = now, true
			p.rev++
		}
		rev = p.rev
	})
	d.tells(blockId, told, rev)
}

// keepsTrying writes again the draft of a terminal whose write failed, until one works.
func (u *Updater) keepsTrying(blockId string) {
	p := u.drafts.pane(blockId)
	if p.retrying.Swap(true) {
		return
	}
	u.background("keepsDraft", func() {
		defer func() {
			// A write that failed since the last look counted on this worker.
			if p.retrying.Store(false); p.failed.Load() {
				u.keepsTrying(blockId)
			}
		}()
		for wait := keepWaitMin; p.failed.Load(); wait = min(2*wait, keepWaitMax) {
			u.env.Sleep(wait)
			if u.drafts.keeps(blockId) == nil {
				u.drafts.wakesBox(blockId)
			}
		}
	})
}
