// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

package mission

import (
	"strings"
	"testing"
	"time"
)

// Abandoning a release line from the Project panel (FR-REL-010 AC-3) is `molten release unfreeze` run by the same engine:
// refused while the line holds a fix the trunk lacks (FR-REL-006), and nothing is deleted then. The projects are the
// release line builds': a bare origin and a checkout in the test's temporary folder, no GitHub.

// cutLine cuts rc-1.2.0 on origin at the trunk's head with the record of its freeze, and adds no fix.
func (l *lineBuild) cutLine(t *testing.T) string {
	t.Helper()
	gitIn(t, l.dir, "fetch", "-q", "origin")
	cut := gitIn(t, l.dir, "rev-parse", "origin/develop")
	gitIn(t, l.dir, "push", "-q", "--atomic", "origin", cut+":refs/heads/rc-1.2.0", "+"+cut+":refs/molten/freeze/1.2.0")
	return cut
}

// cutBranchWithoutFreezeRecord pushes rc-1.2.0 to origin at the trunk's head and no record of a freeze with it.
func (l *lineBuild) cutBranchWithoutFreezeRecord(t *testing.T) {
	t.Helper()
	gitIn(t, l.dir, "fetch", "-q", "origin")
	cut := gitIn(t, l.dir, "rev-parse", "origin/develop")
	gitIn(t, l.dir, "push", "-q", "origin", cut+":refs/heads/rc-1.2.0")
	gitIn(t, l.dir, "fetch", "-q", "origin")
}

func (l *lineBuild) freezeRecord(t *testing.T) string {
	t.Helper()
	return gitIn(t, l.origin, "for-each-ref", "--format=%(objectname)", "refs/molten/freeze/1.2.0")
}

func TestUnfreezeLineRefusesWhileTheLineHoldsAFixTheTrunkLacks(t *testing.T) {
	t.Parallel()
	l := makeLineBuild(t)
	_, head := l.openLine(t)

	err := l.r.UnfreezeLine(LineUnfreezeRequest{Dir: l.dir, Version: "1.2.0"})
	if err == nil {
		t.Fatalf("a fix of the line is not on develop: abandoning must be refused")
	}
	for _, want := range []string{"nothing was deleted", "fixes not carried yet", "carry them to develop first"} {
		if !strings.Contains(err.Error(), want) {
			t.Fatalf("the refusal says %q: %v", want, err)
		}
	}
	if got := l.originRef(t, "rc-1.2.0"); got != head {
		t.Fatalf("the refused abandon left the line at %q, want %s", got, head)
	}
	if got := l.freezeRecord(t); got == "" {
		t.Fatalf("the refused abandon deleted the record of the freeze")
	}
}

func TestUnfreezeLineDeletesTheBranchAndTheRecordOfALineWithNoFixToCarry(t *testing.T) {
	t.Parallel()
	l := makeLineBuild(t)
	l.cutLine(t)
	l.r.lock.Lock()
	l.r.linesSeen = map[string]lineSeen{l.dir: {at: time.Now()}}
	l.r.lock.Unlock()

	if err := l.r.UnfreezeLine(LineUnfreezeRequest{Dir: l.dir, Version: "1.2.0"}); err != nil {
		t.Fatalf("a line with nothing to carry is abandoned: %v", err)
	}
	if got := l.originRef(t, "rc-1.2.0"); got != "" {
		t.Fatalf("rc-1.2.0 is still on origin at %s", got)
	}
	if got := l.freezeRecord(t); got != "" {
		t.Fatalf("the record of the freeze is still on origin at %s", got)
	}
	l.r.lock.Lock()
	_, kept := l.r.linesSeen[l.dir]
	l.r.lock.Unlock()
	if kept {
		t.Fatalf("the sources of the builds were kept: the Build menu would still offer the abandoned line")
	}
}

func TestUnfreezeLineSaysWhenThereIsNoSuchLine(t *testing.T) {
	t.Parallel()
	l := makeLineBuild(t)
	err := l.r.UnfreezeLine(LineUnfreezeRequest{Dir: l.dir, Version: "1.2.0"})
	if err == nil || !strings.Contains(err.Error(), "origin has no release line rc-1.2.0") {
		t.Fatalf("the refusal names the line it did not find: %v", err)
	}
}

func TestLineActionsRefuseAFolderThatIsNotAProject(t *testing.T) {
	t.Parallel()
	l := makeLineBuild(t)
	if err := l.r.UnfreezeLine(LineUnfreezeRequest{Dir: "relative/path", Version: "1.2.0"}); err == nil {
		t.Fatalf("a relative folder is refused")
	}
	if _, err := l.r.FreezeLine(LineFreezeRequest{Dir: "relative/path", Version: "1.2.0"}); err == nil {
		t.Fatalf("a relative folder is refused")
	}
	if _, err := l.r.CarryToLine(LineCarryRequest{Dir: "relative/path", Ticket: 5}); err == nil {
		t.Fatalf("a relative folder is refused")
	}
	if _, err := l.r.FreezePreviewOf(FreezePreviewRequest{Dir: "relative/path"}); err == nil {
		t.Fatalf("a relative folder is refused")
	}
}

func TestFreezePreviewOfSaysItCannotReadTheMilestonesOffGithub(t *testing.T) {
	t.Parallel()
	l := makeLineBuild(t)
	for _, req := range []FreezePreviewRequest{{Dir: l.dir}, {Dir: l.dir, Choice: true}, {Dir: l.dir, At: "abc1234"}} {
		got, err := l.r.FreezePreviewOf(req)
		if got != nil || err == nil || !strings.Contains(err.Error(), "milestones") {
			t.Fatalf("with no GitHub there is no milestone to freeze, and the confirmation says why: %+v %v (%+v)", got, err, req)
		}
	}
}
