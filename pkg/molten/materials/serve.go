// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

package materials

import (
	"fmt"
	"os"
	"path/filepath"
	"strings"

	"github.com/wavetermdev/waveterm/pkg/wavebase"
)

// The check before the backend serves a material's page to the viewer (FR-MAT-019, #3004). The file is named by a path
// and its kind by its extension, so a page that was a regular file when it was kept can be replaced by a link to
// something else (a `.env`, a key) and still be served as HTML. A page is served only when:
//   - the file itself is not a link and is a regular file;
//   - a file of the drawer still resolves inside the drawer, whatever the folders above it were turned into;
//   - any other file (an original in place) passes the rule of the capture (`forbidden`), on its resolved path as well as
//     on the path as it was given, so a link to a credential is refused through any name.
//
// The drawer is MoltenTerm's own data for `forbidden`, which keeps files from being copied into it: its own files are
// vetted by their place instead.

// ServedFile vets a local file with the folders of this computer: the home folder, MoltenTerm's data and configuration
// folders and the drawer of the materials.
func ServedFile(path string) error {
	home, _ := os.UserHomeDir()
	return MakeServedCheck(home, []string{wavebase.GetWaveDataDir(), wavebase.GetWaveConfigDir()}, StoreRoot())(path)
}

// MakeServedCheck is the check of ServedFile for the folders it is given: home, the folders that are MoltenTerm's own
// (as MakeRegistry takes them) and the drawer.
func MakeServedCheck(home string, own []string, drawer string) func(path string) error {
	g := makeGuard(home, append(append([]string{}, own...), drawer))
	drawerReal := realOrClean(drawer)
	return func(path string) error {
		if path == "" || !filepath.IsAbs(path) || strings.ContainsRune(path, 0) || len(path) > 4096 {
			return fmt.Errorf("not an absolute path")
		}
		clean := filepath.Clean(path)
		info, err := os.Lstat(clean)
		if err != nil {
			return fmt.Errorf("no such file")
		}
		if info.Mode()&os.ModeSymlink != 0 {
			return fmt.Errorf("a link is never served")
		}
		if !info.Mode().IsRegular() {
			return fmt.Errorf("not a regular file")
		}
		real, err := filepath.EvalSymlinks(clean)
		if err != nil {
			return fmt.Errorf("no such file")
		}
		if within(clean, drawer) || within(clean, drawerReal) {
			if !within(real, drawerReal) {
				return fmt.Errorf("leaves the drawer")
			}
			return nil
		}
		for _, name := range []string{real, clean} {
			if why := g.forbidden(name); why != "" {
				return fmt.Errorf("never served: %s", why)
			}
		}
		return nil
	}
}
