// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

package termupdate

import (
	"context"
	"errors"
	"fmt"
	"regexp"
	"strings"
	"testing"
	"time"

	"github.com/wavetermdev/waveterm/pkg/molten"
	"github.com/wavetermdev/waveterm/pkg/molten/companion"
)

// #3194: every refused message leaves one line in the log, with the code of its reason and what the checks read, and nothing
// of what was written.

func logged(lines *[]string) func(env *Env) {
	return func(env *Env) {
		env.Logf = func(format string, args ...any) { *lines = append(*lines, fmt.Sprintf(format, args...)) }
		env.ImageProgress = func(string) (int64, int64) { return 700, 1000 }
	}
}

// A line is words of the code with a number, a boolean or a code each: nothing else fits in it.
var tracedLine = regexp.MustCompile(`^molten: conversation message refused:( [a-z]+=(-|-?\d+(/\d+)?|[a-z]+(\d+/\d+)?))+\n$`)

func TestEveryRefusedMessageLeavesALineWithItsReasonAndItsStep(t *testing.T) {
	const secret = "Zaphod's plan"
	working := func(fx *imageFixture) {
		fx.f.setRun(func(run *molten.AgentRunInfo) { run.State = molten.AgentStateWorking })
	}
	for name, tc := range map[string]struct {
		setup  func(fx *imageFixture)
		tweak  func(fx *imageFixture) func(env *Env)
		images []string
		want   []string
	}{
		"an image that is gone": {images: []string{"gone"}, want: []string{"reason=imagegone step=request", "agent=-", "images=1 chars=13"}},
		"the agent works": {setup: working, images: []string{"img1"},
			want: []string{"reason=working step=gate", "agent=claude", "state=working byhook=true precise=true rest=- request=false queue=false"}},
		"a prompt that is not known": {images: []string{"img1"},
			setup: func(fx *imageFixture) { fx.redraws(12, 12); fx.redraws(900, 900) },
			want: []string{"reason=unknownprompt step=prompt", "rest=unknown", "known=false doubt=900 own=false foreign=false restored=false menu=false shell=false",
				"base=known transcript=4 read=700/1000", "drawn=900 heard=false"}},
		"a transcript that cannot be read": {images: []string{"img1"},
			tweak: func(fx *imageFixture) func(env *Env) {
				return func(env *Env) {
					env.ImageMax = func(context.Context, string) (int, error) { return 0, errors.New("/Users/zaphod/session.jsonl") }
				}
			},
			want: []string{"reason=imagebase step=base", "base=unknown transcript=0"}},
		"a transcript still being read": {images: []string{"img1"},
			tweak: func(fx *imageFixture) func(env *Env) {
				return func(env *Env) {
					env.ImageMax = func(context.Context, string) (int, error) { return 0, companion.ErrImagesReading }
				}
			},
			want: []string{"reason=imagereading step=base", "base=reading", "read=700/1000"}},
		"a second image not taken": {images: []string{"img1", "img2"},
			tweak: func(fx *imageFixture) func(env *Env) {
				return afterKey(pasteStart+imageDir+"img1", func() { fx.watch.output("b1", []byte("[Image #5]")) })
			},
			want: []string{"reason=imagemissing step=image2/2", "base=known transcript=4 floor=4", "wanted=2 counted=1 last=5 stray=false echoed=false"}},
		"the text refused": {images: []string{"img1"},
			tweak: func(fx *imageFixture) func(env *Env) {
				return func(env *Env) {
					fx.agentDraws(firstNew)(env)
					failingKey(func(data string) bool { return strings.Contains(data, "Zaphod") })(env)
				}
			},
			want: []string{"step=text", "pasted=true", "counted=1"}},
		"Enter refused": {
			tweak: func(fx *imageFixture) func(env *Env) {
				return failingKey(func(data string) bool { return data == "\r" })
			},
			want: []string{"step=enter", "images=0", "typed=true"}},
	} {
		fx := makeImageFixture()
		if tc.setup != nil {
			tc.setup(fx)
		}
		var lines []string
		tweaks := []func(env *Env){fx.live(), logged(&lines)}
		if tc.tweak != nil {
			tweaks = append(tweaks, tc.tweak(fx))
		}
		if out := imageSend(fx.updater(tweaks...), secret, tc.images...); out.Result != InputRefused {
			t.Errorf("%s: got %+v", name, out)
			continue
		}
		if len(lines) != 1 || !tracedLine.MatchString(lines[0]) {
			t.Errorf("%s: logged %q", name, lines)
			continue
		}
		for _, want := range tc.want {
			if !strings.Contains(lines[0], want) {
				t.Errorf("%s: %q is not in %q", name, want, lines[0])
			}
		}
	}
}

func TestARefusedImageLeavesItsReasonAndItsSize(t *testing.T) {
	want := "molten: conversation image refused: reason=toolarge size=9 ms=2"
	if got := refusedStageLine("toolarge", 9, 2*time.Millisecond); got != want {
		t.Fatalf("got %q, want %q", got, want)
	}
}

func TestASentMessageLeavesNoLine(t *testing.T) {
	fx := makeImageFixture()
	var lines []string
	if out := imageSend(fx.updater(fx.live(), fx.agentDraws(firstNew), logged(&lines)), "Look", "img1"); out.Result != InputSent || len(lines) != 0 {
		t.Fatalf("got %+v, logged %q", out, lines)
	}
}
