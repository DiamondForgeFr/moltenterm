// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

package termupdate

import (
	"errors"
	"strings"
	"sync/atomic"
	"testing"

	"github.com/wavetermdev/waveterm/pkg/molten"
)

// What a refusal says is left in the agent's prompt (#3070, review of step 5b): the window words it, so the result must say
// what MoltenTerm really typed. Typed is the text, Pasted is the paste of the images, and the text is typed after all of them:
// a refusal before it can never say Typed.

// failingKey makes the terminal refuse the keys that match, as a terminal that is gone does.
func failingKey(match func(data string) bool) func(env *Env) {
	return func(env *Env) {
		send := env.SendInput
		env.SendInput = func(blockId string, data []byte) error {
			if match(string(data)) {
				return errors.New("the terminal is gone")
			}
			return send(blockId, data)
		}
	}
}

func TestWhatARefusalLeftInThePromptIsTheTextOnlyWhenTheTextWasTyped(t *testing.T) {
	var dialog atomic.Bool
	for name, tc := range map[string]struct {
		text          string
		images        []string
		tweak         func(fx *imageFixture) []func(env *Env)
		typed, pasted bool
	}{
		"a dialog while the first image is awaited": {
			text: "Look", images: []string{"img1"}, pasted: true,
			tweak: func(fx *imageFixture) []func(env *Env) {
				return []func(env *Env){
					afterKey(pasteStart+"/", func() { dialog.Store(true) }),
					func(env *Env) { env.RequestInFlight = func(string) bool { return dialog.Load() } },
				}
			},
		},
		"a human's key after the second image was pasted": {
			text: "Look", images: []string{"img1", "img2"}, pasted: true,
			tweak: func(fx *imageFixture) []func(env *Env) {
				return []func(env *Env){fx.agentDraws(firstNew), afterKey(pasteStart+"/", func() {
					if strings.Contains(typedKeys(fx.f), "img2") {
						fx.watch.input("b1", []byte("x"))
					}
				})}
			},
		},
		"the text refused after the images": {
			text: "Look", images: []string{"img1"}, pasted: true,
			tweak: func(fx *imageFixture) []func(env *Env) {
				return []func(env *Env){fx.agentDraws(firstNew), failingKey(func(data string) bool { return strings.HasPrefix(data, pasteStart+" Look") })}
			},
		},
		"Enter refused after the images and the text": {
			text: "Look", images: []string{"img1"}, typed: true, pasted: true,
			tweak: func(fx *imageFixture) []func(env *Env) {
				return []func(env *Env){fx.agentDraws(firstNew), failingKey(func(data string) bool { return data == "\r" })}
			},
		},
		"Enter refused after images alone": {
			text: "", images: []string{"img1"}, pasted: true,
			tweak: func(fx *imageFixture) []func(env *Env) {
				return []func(env *Env){fx.agentDraws(firstNew), failingKey(func(data string) bool { return data == "\r" })}
			},
		},
		"Enter refused after a text alone": {
			text: "Look", typed: true,
			tweak: func(fx *imageFixture) []func(env *Env) {
				return []func(env *Env){failingKey(func(data string) bool { return data == "\r" })}
			},
		},
		"a text alone refused": {
			text: "Look",
			tweak: func(fx *imageFixture) []func(env *Env) {
				return []func(env *Env){failingKey(func(data string) bool { return strings.HasPrefix(data, pasteStart+"Look") })}
			},
		},
	} {
		dialog.Store(false)
		fx := makeImageFixture()
		fx.prime()
		tweaks := append([]func(env *Env){fx.live()}, tc.tweak(fx)...)
		out := imageSend(fx.updater(tweaks...), tc.text, tc.images...)
		if out.Result != InputRefused || out.Submitted {
			t.Errorf("%s: got %+v, typed %q", name, out, typedKeys(fx.f))
			continue
		}
		if out.Typed != tc.typed || out.Pasted != tc.pasted {
			t.Errorf("%s: Typed %v and Pasted %v, want %v and %v (%+v, typed %q)", name, out.Typed, out.Pasted, tc.typed, tc.pasted, out, typedKeys(fx.f))
		}
	}
}

// An image that was not taken says in its own words what is in the prompt and what the next send does: the result is neither
// Typed nor Pasted, so that the window adds nothing that could say it twice or contradict it.
func TestTheRefusalsThatLeaveThePasteInThePromptSayItInTheirOwnWords(t *testing.T) {
	for name, tc := range map[string]struct {
		slow, own, landed, keyFails bool
		code                        string
		pressed                     string
	}{
		"left":       {false, false, false, false, "termupdate.conversation.image.missingleft", ""},
		"slow, left": {true, false, false, false, "termupdate.conversation.image.slowleft", ""},
		"kept":       {false, true, true, true, "termupdate.conversation.image.missingkept", "\x03"},
		"slow, kept": {true, true, true, true, "termupdate.conversation.image.slowkept", "\x03"},
	} {
		fx := makeImageFixture()
		u := fx.updater(func(env *Env) {
			env.InputState = func(string) AgentInputState { return AgentInputState{Own: tc.own, Known: true} }
		})
		var pressed []string
		out := u.imageMissing(imageTyping{
			blockId: "b1", name: "Jules", agent: molten.AgentIdClaude,
			wrap: func(r AgentInputResult) AgentInputResult { return r },
			key: func(typed bool, data string) *ConversationResult {
				pressed = append(pressed, data)
				if !tc.keyFails {
					return nil
				}
				res := convRefusal(refusedGone("Jules"), true)
				return &res
			},
		}, PasteWatch{Landed: func() bool { return tc.landed }}, tc.slow)
		if out == nil || out.Result != InputRefused || out.Reason != InputReasonImageMissing || out.Offer != OfferGoto || out.Submitted ||
			out.MessageText == nil || out.MessageText.Code != tc.code {
			t.Errorf("%s: got %+v", name, out)
			continue
		}
		if out.Typed || out.Pasted {
			t.Errorf("%s: Typed %v and Pasted %v: the window would add a line about the prompt to words that say it", name, out.Typed, out.Pasted)
		}
		if got := strings.Join(pressed, "|"); got != tc.pressed {
			t.Errorf("%s: pressed %q, want %q", name, got, tc.pressed)
		}
	}
}
