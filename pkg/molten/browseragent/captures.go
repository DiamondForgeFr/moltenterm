// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

package browseragent

import (
	"bytes"
	"encoding/base64"
	"errors"
	"fmt"
	"image"
	"image/jpeg"
	"image/png"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"sync"
	"time"

	"github.com/wavetermdev/waveterm/pkg/molten/mcpbrowser"
)

// The pictures of `molten browser` (#3044): a screenshot or a zoom a command asks for is written to a file, whose path
// the command prints, instead of being sent to the terminal. A picture of a page may hold what the developer is signed
// in to see, so it never piles up and never lands in the project: the files are MoltenTerm's, in a folder of its own
// data for each agent session, and MoltenTerm deletes them itself,
//   - when the agent forgets them (`molten browser forget`), or asked for it with --forget-after-read, which has them
//     deleted when the terminal runs a browser command once they are a minute old: a sub-agent shares its lead's token,
//     so a command that runs in parallel must not delete a picture its sibling has not read yet;
//   - 10 minutes after they were written;
//   - when the session ends, its folder with them;
//   - at start, whatever an earlier run left.
// The store tells time from its own clock, which the tests replace, never by waiting.

const (
	// CaptureDirName is the folder of the data folder's `molten` folder that holds the pictures (mcpbrowser.CaptureDir
	// names it for the launcher too).
	CaptureDirName = mcpbrowser.CaptureDirName

	captureTtl        = 10 * time.Minute
	captureSweepEvery = time.Minute
	// captureReadAge is how old a picture asked to go once read must be before a command deletes it: the time to read it.
	captureReadAge = time.Minute

	captureDirMode  = 0o700
	captureFileMode = 0o600

	mimePng  = "image/png"
	mimeJpeg = "image/jpeg"
)

type captureFile struct {
	session string
	block   string
	written time.Time
	// forgetNext: the agent asked for the picture to go once read: it goes with the terminal's next command.
	forgetNext bool
}

type captureStore struct {
	root string
	now  func() time.Time
	ttl  time.Duration
	// readAge: forgetRead leaves a picture younger than this alone.
	readAge time.Duration

	lock  sync.Mutex
	files map[string]*captureFile
	seq   int
}

func makeCaptureStore(root string, now func() time.Time) *captureStore {
	return &captureStore{root: filepath.Clean(root), now: now, ttl: captureTtl, readAge: captureReadAge, files: make(map[string]*captureFile)}
}

// clear deletes what an earlier run of MoltenTerm left in the folder, and makes it ready. It refuses a folder that is
// not the one MoltenTerm names for the pictures: it never empties a folder it did not make.
func (c *captureStore) clear() error {
	if filepath.Base(c.root) != CaptureDirName {
		return fmt.Errorf("%s is not a folder of pictures", c.root)
	}
	if err := os.RemoveAll(c.root); err != nil {
		return err
	}
	c.lock.Lock()
	defer c.lock.Unlock()
	c.files = make(map[string]*captureFile)
	return os.MkdirAll(c.root, captureDirMode)
}

func (c *captureStore) sessionDir(session string) string {
	return filepath.Join(c.root, session)
}

// pictureBytes turns what a capture holds (base64, JPEG or PNG) into the PNG file's bytes; a JPEG that cannot be read
// as one is kept as it came, with its own extension.
func pictureBytes(item mcpbrowser.ContentItem) ([]byte, string, error) {
	raw, err := base64.StdEncoding.DecodeString(item.Data)
	if err != nil || len(raw) == 0 {
		return nil, "", errors.New(mcpbrowser.ErrPictureNotSaved)
	}
	switch item.MimeType {
	case mimePng:
		return raw, mimePng, nil
	case mimeJpeg:
		img, err := jpeg.Decode(bytes.NewReader(raw))
		if err != nil {
			return raw, mimeJpeg, nil
		}
		return encodePng(img, raw)
	}
	return nil, "", errors.New(mcpbrowser.ErrPictureNotSaved)
}

func encodePng(img image.Image, original []byte) ([]byte, string, error) {
	var out bytes.Buffer
	if err := png.Encode(&out, img); err != nil {
		return original, mimeJpeg, nil
	}
	return out.Bytes(), mimePng, nil
}

func pictureExtension(mime string) string {
	if mime == mimeJpeg {
		return ".jpg"
	}
	return ".png"
}

// write keeps one picture in the session's folder and returns its file. The folder and the file are the developer's
// alone to read.
func (c *captureStore) write(session string, block string, item mcpbrowser.ContentItem, forgetAfterRead bool) (mcpbrowser.CliFile, error) {
	data, mime, err := pictureBytes(item)
	if err != nil {
		return mcpbrowser.CliFile{}, err
	}
	c.lock.Lock()
	defer c.lock.Unlock()
	dir := c.sessionDir(session)
	if err := os.MkdirAll(dir, captureDirMode); err != nil {
		return mcpbrowser.CliFile{}, errors.New(mcpbrowser.ErrPictureNotSaved)
	}
	c.seq++
	path := filepath.Join(dir, fmt.Sprintf("picture-%04d%s", c.seq, pictureExtension(mime)))
	tmp := path + ".tmp"
	if err := os.WriteFile(tmp, data, captureFileMode); err != nil {
		return mcpbrowser.CliFile{}, errors.New(mcpbrowser.ErrPictureNotSaved)
	}
	if err := os.Rename(tmp, path); err != nil {
		os.Remove(tmp)
		return mcpbrowser.CliFile{}, errors.New(mcpbrowser.ErrPictureNotSaved)
	}
	c.files[path] = &captureFile{session: session, block: block, written: c.now(), forgetNext: forgetAfterRead}
	return mcpbrowser.CliFile{Path: path, Mimetype: mime, Bytes: len(data)}, nil
}

// removeLocked deletes a file the store wrote and no longer knows it.
func (c *captureStore) removeLocked(path string) bool {
	delete(c.files, path)
	err := os.Remove(path)
	return err == nil
}

// forgetRead deletes the pictures of a terminal that asked to go once read and that are at least readAge old. It runs at
// the start of the terminal's commands. The next command is not proof that the picture was read: a sub-agent runs its
// commands with its lead's token, so a command that starts while a sibling is still reading would delete the picture
// under it. A younger picture stays, and goes with a later command, or with its lifetime at the latest.
func (c *captureStore) forgetRead(block string) {
	c.lock.Lock()
	defer c.lock.Unlock()
	cutoff := c.now().Add(-c.readAge)
	for path, f := range c.files {
		if f.block == block && f.forgetNext && !f.written.After(cutoff) {
			c.removeLocked(path)
		}
	}
}

// forget deletes pictures of a terminal: the ones named, or all of them. A file that is not a picture of this
// terminal's is refused without being read or touched, and then nothing is deleted at all; a picture already gone is
// no error.
func (c *captureStore) forget(block string, paths []string, all bool) (mcpbrowser.CliForgetResult, error) {
	c.lock.Lock()
	defer c.lock.Unlock()
	var rtn mcpbrowser.CliForgetResult
	var named []string
	for _, name := range paths {
		path := filepath.Clean(name)
		f, known := c.files[path]
		switch {
		case known && f.block != block:
			return rtn, errors.New(mcpbrowser.ErrNotAPicture)
		case known:
			named = append(named, path)
		case c.insideRoot(path):
			rtn.Gone++
		default:
			return rtn, errors.New(mcpbrowser.ErrNotAPicture)
		}
	}
	if all {
		for path, f := range c.files {
			if f.block == block && !slices.Contains(named, path) {
				named = append(named, path)
			}
		}
	}
	for _, path := range named {
		if c.removeLocked(path) {
			rtn.Forgotten++
		} else {
			rtn.Gone++
		}
	}
	return rtn, nil
}

// insideRoot says whether a path is a file of the folder of pictures, one folder down: where a picture of a session of
// this run, or of an earlier one, was.
func (c *captureStore) insideRoot(path string) bool {
	rel, err := filepath.Rel(c.root, path)
	if err != nil || rel == "." || strings.HasPrefix(rel, "..") {
		return false
	}
	return len(strings.Split(rel, string(filepath.Separator))) == 2
}

// endSession deletes the folder of a session that ended, and what it held.
func (c *captureStore) endSession(session string) {
	c.lock.Lock()
	defer c.lock.Unlock()
	for path, f := range c.files {
		if f.session == session {
			delete(c.files, path)
		}
	}
	os.RemoveAll(c.sessionDir(session))
}

// sweep deletes the pictures older than their lifetime, and the folders they leave empty.
func (c *captureStore) sweep() int {
	c.lock.Lock()
	defer c.lock.Unlock()
	cutoff := c.now().Add(-c.ttl)
	removed := 0
	touched := map[string]bool{}
	for path, f := range c.files {
		if f.written.After(cutoff) {
			continue
		}
		touched[f.session] = true
		if c.removeLocked(path) {
			removed++
		}
	}
	for session := range touched {
		os.Remove(c.sessionDir(session))
	}
	return removed
}

func (c *captureStore) count() int {
	c.lock.Lock()
	defer c.lock.Unlock()
	return len(c.files)
}
