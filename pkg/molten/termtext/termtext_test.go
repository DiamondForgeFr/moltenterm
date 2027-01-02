// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

package termtext

import "testing"

func TestStripEscapes(t *testing.T) {
	in := "a\x1b[31mred\x1b[0m b\x1b]0;a title\x07c \x1b]8;;http://x\x1b\\link\x1b=d"
	want := "ared bc linkd"
	if got := string(StripEscapes([]byte(in))); got != want {
		t.Errorf("got %q want %q", got, want)
	}
	if got := string(StripEscapes([]byte("cut\x1b"))); got != "cut" {
		t.Errorf("a trailing escape: %q", got)
	}
}

func TestPlain(t *testing.T) {
	tests := []struct{ name, in, want string }{
		{"clean text is untouched", "plain\ttext\nsecond line é 日本", "plain\ttext\nsecond line é 日本"},
		{"colours", "\x1b[1;31merror\x1b[0m: no", "error: no"},
		{"cursor moves and clears", "a\x1b[2K\x1b[1Gb\x1b[?25l", "ab"},
		{"title and hyperlink (OSC)", "\x1b]0;evil title\x07x\x1b]8;;http://a\x1b\\y", "xy"},
		{"device control string", "p\x1bP1$r0m\x1b\\q", "pq"},
		{"application command and privacy message", "p\x1b_Gi=1;data\x1b\\q\x1b^note\x1b\\r", "pqr"},
		{"two-byte escapes", "a\x1b=b\x1b>c\x1b(Bd", "abcd"},
		{"carriage returns", "line one\r\nline two\roverwritten", "line one\nline twooverwritten"},
		{"other C0 controls and DEL", "a\x00b\x01c\x07d\x08e\x7ff", "abcdef"},
		{"C1 controls", "a\u0080b\u009bc\u009fd", "abcd"},
		{"invalid UTF-8", "a\xffb\xc3", "ab"},
		{"an unterminated sequence ends the text", "ok\x1b]0;never ends", "ok"},
		{"a lone escape at the end", "ok\x1b", "ok"},
	}
	for _, tt := range tests {
		if got := Plain(tt.in); got != tt.want {
			t.Errorf("%s: got %q want %q", tt.name, got, tt.want)
		}
	}
}

func TestRevealHidden(t *testing.T) {
	tests := []struct{ name, in, want string }{
		{"plain text", "go test ./...", "go test ./..."},
		{"ordinary accents and scripts", "café 日本語 Ελλάδα", "café 日本語 Ελλάδα"},
		{"a right-to-left override", "rm \u202egpj.txt", "rm <U+202E>gpj.txt"},
		{"the other bidirectional controls", "a\u202a\u202b\u202c\u202d\u2066\u2067\u2068\u2069b\u200e\u200f\u061c", "a<U+202A><U+202B><U+202C><U+202D><U+2066><U+2067><U+2068><U+2069>b<U+200E><U+200F><U+061C>"},
		{"zero-width characters", "a\u200bb\u200cc\u2060d\ufeffe\u00adf", "a<U+200B>b<U+200C>c<U+2060>d<U+FEFF>e<U+00AD>f"},
		{"a joiner between letters", "a\u200db", "a<U+200D>b"},
		{"a family emoji", "👨\u200d👩\u200d👧 ok", "👨\u200d👩\u200d👧 ok"},
		{"an emoji with a variation selector and a joiner", "❤\ufe0f\u200d🔥", "❤\ufe0f\u200d🔥"},
		{"a joiner after an emoji, then a letter", "👨\u200dx", "👨<U+200D>x"},
		{"a joiner at the end", "ab\u200d", "ab<U+200D>"},
		{"the other ignorable characters", "a\u034fb\u206a\u206fc\u17b4d\u180be\u2065f\ufff0\ufff9g\U0001bca0h\U0001d173i\U000e0100j", "a<U+034F>b<U+206A><U+206F>c<U+17B4>d<U+180B>e<U+2065>f<U+FFF0><U+FFF9>g<U+1BCA0>h<U+1D173>i<U+E0100>j"},
		{"blanks that are no space", "a\u2800b\ufffcc\U0001d159d\U00013441e\U00016fe4f", "a<U+2800>b<U+FFFC>c<U+1D159>d<U+13441>e<U+16FE4>f"},
		{"a Braille text, and the spaces of a text", "\u2801\u28ff a\u00a0: b\u202f! \u3000", "\u2801\u28ff a\u00a0: b\u202f! \u3000"},
		{"variation selectors in a word", "a\ufe0fb\ufe00c 1\ufe0f2", "a<U+FE0F>b<U+FE00>c 1<U+FE0F>2"},
		{"variation selectors of emoji", "⚠\ufe0f ©\ufe0f 1\ufe0f\u20e3 ☎\ufe0e", "⚠\ufe0f ©\ufe0f 1\ufe0f\u20e3 ☎\ufe0e"},
		{"a second selector after an emoji", "⚠\ufe0f\ufe0f", "⚠\ufe0f<U+FE0F>"},
		{"Hangul fillers", "a\u115fb\u1160c\u3164d\uffa0e", "a<U+115F>b<U+1160>c<U+3164>d<U+FFA0>e"},
		{"ordinary Hangul", "\ud55c\uae00 \u1112\u1161", "\ud55c\uae00 \u1112\u1161"},
		{"tag characters", "a\U000e0041\U000e007fb", "a<U+E0041><U+E007F>b"},
		{"control characters", "ls\r\x1b[2K\x00\x7f\u0085 -a", "ls<U+000D><U+001B>[2K<U+0000><U+007F><U+0085> -a"},
		{"a tab and a line feed", "a\tb\nc", "a\tb\nc"},
		{"the line ends of a Windows file", "a\r\nb\r\n", "a\r\nb\r\n"},
		{"a carriage return alone", "a\r\r\nb\r", "a<U+000D>\r\nb<U+000D>"},
		{"the line and paragraph separators", "a\u2028b\u2029c", "a<U+2028>b<U+2029>c"},
		{"invalid UTF-8 is left", "a\xffb\u200b", "a\xffb<U+200B>"},
	}
	for _, tt := range tests {
		if got := RevealHidden(tt.in); got != tt.want {
			t.Errorf("%s: got %q want %q", tt.name, got, tt.want)
		}
	}
}
