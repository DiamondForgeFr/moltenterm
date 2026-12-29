// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

package brainstorm

import (
	"regexp"
	"strings"
)

const resumeFileWords = `brainstorm-resume(?:-[a-z0-9-]{0,64}-[0-9a-f]{16})?\.md`

// The words a resume puts before the developer's first message (the page's "boss.brainstorm.resumedLead", #3108) are for
// his agent: they name the brief to read. Until the page stopped keeping them, a resumed brainstorm saved them as the
// developer's own words, and each later resume fed them back. A conversation read from disk gives them up again, on an
// exact match of that sentence in English or in French (a no-break space before its colon and inside its quotes), whose
// file name is one MoltenTerm writes: nothing the developer typed is ever taken, and the note of his graph changes that
// came after the lead is left as it was kept. The sentence of the versions before the brief had a name ("Brainstorm
// resumed: “title”.", the title alone) is matched too, unless what follows is the start of a sentence that names a file
// MoltenTerm did not write (notBefore).
var resumeLeads = []struct {
	lead      *regexp.Regexp
	notBefore string
}{
	{regexp.MustCompile(`^Brainstorm resumed: “[^\n]*?”\. Its brief is the file ` + resumeFileWords + ` in your folder\. `), ""},
	{regexp.MustCompile(`^Brainstorm repris[\x{00A0} ]: «[\x{00A0} ][^\n]*?[\x{00A0} ]»\. Son brief est le fichier ` + resumeFileWords + ` de votre dossier\. `), ""},
	{regexp.MustCompile(`^Brainstorm resumed: “[^\n]*?”\. `), "Its brief is the file "},
	{regexp.MustCompile(`^Brainstorm repris[\x{00A0} ]: «[\x{00A0} ][^\n]*?[\x{00A0} ]»\. `), "Son brief est le fichier "},
}

// withoutResumeLead is the text of a kept turn of the developer without the lead of a resume. A turn that is nothing but
// that lead stays as it is.
func withoutResumeLead(text string) string {
	for _, candidate := range resumeLeads {
		loc := candidate.lead.FindStringIndex(text)
		if loc == nil {
			continue
		}
		rest := strings.TrimSpace(text[loc[1]:])
		if rest == "" || (candidate.notBefore != "" && strings.HasPrefix(rest, candidate.notBefore)) {
			continue
		}
		return rest
	}
	return text
}
