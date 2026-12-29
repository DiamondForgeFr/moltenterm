// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

package filetransfer

import (
	"crypto/rand"
	"encoding/hex"
	"errors"
	"fmt"
	"io/fs"
	"path/filepath"
	"regexp"
	"strings"
	"unicode/utf8"
)

const (
	stagePrefix  = ".moltenterm-xfer-"
	backupPrefix = ".moltenterm-old-"
	// maxKeepBoth bounds the search for a free "name (N)": a folder that holds this many copies of one name is not a
	// real folder, and an endless loop on a file system that answers "taken" for everything is worse.
	maxKeepBoth = 10000
	// maxNameBytes is the longest name the common file systems take (255 bytes, or 255 UTF-16 units, which is never
	// more bytes than that in UTF-8 for the characters that matter). Keep both shortens the stem to stay within it.
	maxNameBytes = 255
)

var copySuffix = regexp.MustCompile(` \((\d+)\)$`)

func randomSuffix() string {
	var b [6]byte
	if _, err := rand.Read(b[:]); err != nil {
		panic(fmt.Sprintf("filetransfer: no randomness: %v", err))
	}
	return hex.EncodeToString(b[:])
}

// splitName cuts a file name before its extension. A folder has none. ".bashrc" has none. "a.tar.gz" has ".tar.gz":
// the common double extensions stay together.
func splitName(name string, dir bool) (stem string, ext string) {
	if dir {
		return name, ""
	}
	ext = filepath.Ext(name)
	if ext == name || ext == "" {
		return name, ""
	}
	stem = strings.TrimSuffix(name, ext)
	if strings.HasSuffix(strings.ToLower(stem), ".tar") && len(stem) > len(".tar") {
		stem = stem[:len(stem)-len(".tar")]
		ext = name[len(stem):]
	}
	return stem, ext
}

// numberedName is "stem (N)ext": "glossary (2).md". A stem that already ends in " (N)" is numbered again, not nested
// ("glossary (2).md" becomes "glossary (3).md", never "glossary (2) (2).md").
func numberedName(name string, dir bool, n int) string {
	stem, ext := splitName(name, dir)
	if loc := copySuffix.FindStringIndex(stem); loc != nil && loc[0] > 0 {
		stem = stem[:loc[0]]
	}
	number := fmt.Sprintf(" (%d)", n)
	if room := maxNameBytes - len(number) - len(ext); len(stem) > room {
		stem = cutAtRune(stem, room)
	}
	return stem + number + ext
}

// cutAtRune shortens s to at most n bytes without cutting a character in two.
func cutAtRune(s string, n int) string {
	if n <= 0 {
		return ""
	}
	if n >= len(s) {
		return s
	}
	for n > 0 && !utf8.RuneStart(s[n]) {
		n--
	}
	return s[:n]
}

// freeName is the first "name (N)", N from 2, that nothing holds in dir (a dangling link holds its name).
func freeName(fsys FS, dir string, name string, isDir bool) (string, error) {
	for n := 2; n < maxKeepBoth; n++ {
		candidate := numberedName(name, isDir, n)
		_, err := fsys.Lstat(filepath.Join(dir, candidate))
		if err == nil {
			continue
		}
		if errors.Is(err, fs.ErrNotExist) {
			return candidate, nil
		}
		return "", err
	}
	return "", fmt.Errorf("no free name for %q in %q", name, dir)
}
