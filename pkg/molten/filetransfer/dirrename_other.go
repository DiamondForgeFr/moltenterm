// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

//go:build !linux && !darwin

package filetransfer

import (
	"os"
	"path/filepath"
)

// safeMerge is false where no call moves an entry between two opened folders without resolving a path (os.Root renames
// inside one folder tree only): a folder is not merged into another there, because the merge could not promise to stay
// out of a folder swapped for a link, and Replace is not offered for it (CodeUnsupported).
const safeMerge = false

func (d *osDir) renameTo(oldName string, to Dir, newName string, noReplace bool) error {
	return &os.LinkError{Op: "rename", Old: filepath.Join(d.path, oldName), New: filepath.Join(to.Path(), newName), Err: errNoSafeWalk}
}
