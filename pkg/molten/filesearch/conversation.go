// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

package filesearch

import (
	"strings"

	"github.com/wavetermdev/waveterm/pkg/molten/termupdate"
)

// The conversation view's @ list (FR-CONV-003, AC-9, #3070) reads the same search as the file panel and `molten files`: the
// same rules for hidden entries, .git and node_modules, links listed and never followed, and the same cut. termupdate cannot
// import this package (it would close a cycle through wcore), so this one hands it the search when wavesrv links it.
func init() {
	termupdate.UseFileSearch(func(folder string, pattern string, recursive bool) ([]termupdate.FileMatch, bool, error) {
		res, err := Search(folder, pattern, recursive, false)
		if err != nil {
			return nil, false, err
		}
		rtn := make([]termupdate.FileMatch, 0, len(res.Matches))
		for _, m := range res.Matches {
			rtn = append(rtn, termupdate.FileMatch{Name: m.Name, IsDir: m.IsFolder(), Link: strings.HasPrefix(m.ModeStr, "L")})
		}
		return rtn, res.Truncated, nil
	})
}
