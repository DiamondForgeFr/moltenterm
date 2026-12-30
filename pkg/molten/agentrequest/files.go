// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

package agentrequest

import (
	"errors"
	"io"
	"os"
	"path/filepath"
	"strings"
	"syscall"
	"time"

	"github.com/wavetermdev/waveterm/pkg/molten/termtext"
)

// The files of a request (its brief, the outcome line, the comments' pictures) are in a folder the agent reads and writes,
// so nothing read there is trusted: each read is confined to MoltenTerm's own data folder, follows no link, opens regular
// files only and stops at a size.

const (
	// FoldersDirName is where the folders of the requests are, in MoltenTerm's data folder (pkg/molten/agenthandoff writes
	// them); each one's name starts with the time it was made, as FolderTimeLayout writes it.
	FoldersDirName   = "handoffs"
	FolderTimeLayout = "20060102-150405"
	// PicturesDirName is the folder of the comments' pictures, in a request's folder.
	PicturesDirName = "pictures"

	maxBriefBytes   = 128 * 1024
	maxOutcomeBytes = 4 * 1024
	maxOutcomeRunes = 300
	maxPictureBytes = 8 * 1024 * 1024
	maxPictures     = 40

	needsYouPrefix = "needs you:"
)

// OutcomeDone and OutcomeNeedsYou are what an outcome line says. must match
// frontend/moltenterm-shell/conversation/request-model.ts
const (
	OutcomeDone     = "done"
	OutcomeNeedsYou = "needsyou"
)

// Outcome is the line the agent wrote when it ended the request, in its own words.
type Outcome struct {
	State string `json:"state"`
	Text  string `json:"text,omitempty"`
}

var errNotAFile = errors.New("not a file of the request")

// PictureExts are the pictures a request keeps, with the type a window draws them as.
var PictureExts = map[string]string{".png": "image/png", ".jpg": "image/jpeg", ".jpeg": "image/jpeg", ".webp": "image/webp"}

// readInside reads the file name (slash separated, relative) under root, its first max bytes. No part of the path may be a
// link, and only a regular file is read. whole: a longer file is an error rather than cut.
func readInside(root string, name string, max int64, whole bool) ([]byte, error) {
	name = filepath.FromSlash(name)
	if !filepath.IsLocal(name) {
		return nil, errNotAFile
	}
	dir, err := os.OpenRoot(root)
	if err != nil {
		return nil, err
	}
	defer dir.Close()
	parts := strings.Split(filepath.Clean(name), string(filepath.Separator))
	for i := range parts {
		info, err := dir.Lstat(filepath.Join(parts[:i+1]...))
		if err != nil {
			return nil, err
		}
		if last := i == len(parts)-1; (last && !info.Mode().IsRegular()) || (!last && !info.IsDir()) {
			return nil, errNotAFile
		}
	}
	// Without O_NONBLOCK, a file swapped for a pipe after the Lstat would hold the open for ever.
	f, err := dir.OpenFile(name, os.O_RDONLY|syscall.O_NONBLOCK, 0)
	if err != nil {
		return nil, err
	}
	defer f.Close()
	info, err := f.Stat()
	if err != nil {
		return nil, err
	}
	if !info.Mode().IsRegular() {
		return nil, errNotAFile
	}
	data, err := io.ReadAll(io.LimitReader(f, max+1))
	if err != nil {
		return nil, err
	}
	if int64(len(data)) > max {
		if whole {
			return nil, errNotAFile
		}
		data = data[:max]
	}
	return data, nil
}

// readOutcome is the first line of an outcome file, nil when the agent wrote none.
func readOutcome(root string, name string) *Outcome {
	data, err := readInside(root, name, maxOutcomeBytes, false)
	if err != nil {
		return nil
	}
	for _, line := range strings.Split(strings.ToValidUTF8(string(data), ""), "\n") {
		line = oneLine(line, maxOutcomeRunes)
		if line == "" {
			continue
		}
		if len(line) >= len(needsYouPrefix) && strings.EqualFold(line[:len(needsYouPrefix)], needsYouPrefix) {
			return &Outcome{State: OutcomeNeedsYou, Text: strings.TrimSpace(line[len(needsYouPrefix):])}
		}
		return &Outcome{State: OutcomeDone, Text: line}
	}
	return nil
}

func plainText(data []byte) string {
	return termtext.RevealHidden(termtext.Plain(strings.ToValidUTF8(string(data), "")))
}

// KeptPicture is a picture as a comment names it: its name in the request's folder, and the sum of what was written.
type KeptPicture struct {
	Name string
	Sum  string
}

// KeepPictures writes the comments' pictures in a request's folder, beside its brief, so they are kept and swept with it.
// It gives the ones written, by comment. The sums are taken from the pictures themselves, not read back: the agent can
// write in that folder too.
func KeepPictures(folder string, pictures []Picture) map[int]KeptPicture {
	kept := map[int]KeptPicture{}
	if len(pictures) == 0 || len(pictures) > maxPictures {
		return kept
	}
	if err := os.Mkdir(filepath.Join(folder, PicturesDirName), 0700); err != nil {
		return kept
	}
	for _, p := range pictures {
		ext := strings.ToLower(p.Ext)
		if p.N <= 0 || len(p.Data) == 0 || len(p.Data) > maxPictureBytes || PictureExts[ext] == "" {
			continue
		}
		name := PictureName(p.N, ext)
		if err := os.WriteFile(filepath.Join(folder, filepath.FromSlash(name)), p.Data, 0600); err == nil {
			kept[p.N] = KeptPicture{Name: name, Sum: textSum(string(p.Data))}
		}
	}
	return kept
}

// SweepFolders removes the folders of the requests made more than Retention ago, their pictures with them. The name says
// when one was made: its own date moves each time the agent writes in it, which would keep the pictures longer.
func SweepFolders(root string, now time.Time) {
	if info, err := os.Lstat(root); err != nil || !info.IsDir() {
		return
	}
	entries, err := os.ReadDir(root)
	if err != nil {
		return
	}
	for _, entry := range entries {
		info, err := entry.Info()
		if err != nil || !info.IsDir() {
			continue
		}
		if now.Sub(folderMade(entry.Name(), info.ModTime())) >= Retention {
			os.RemoveAll(filepath.Join(root, entry.Name()))
		}
	}
}

func folderMade(name string, changed time.Time) time.Time {
	if len(name) < len(FolderTimeLayout) {
		return changed
	}
	made, err := time.ParseInLocation(FolderTimeLayout, name[:len(FolderTimeLayout)], time.Local)
	if err != nil || made.After(changed) {
		return changed
	}
	return made
}
