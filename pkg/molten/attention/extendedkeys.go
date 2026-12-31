// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

package attention

import (
	"regexp"
	"strconv"
)

// The keys a terminal writes in a longer form once a program asked for it, as Claude Code does (#3203): `CSI code ;
// modifiers[:event] u` (the kitty keyboard protocol) and `CSI 27 ; modifiers ; code ~` (xterm's modifyOtherKeys). Enter is
// then `ESC [13u` and Escape `ESC [27u`.

const (
	keyTab         = 9
	keyEnter       = 13
	keyEscape      = 27
	keyKeypadEnter = 57414

	modShift = 1
	modCtrl  = 4
	// Caps Lock and Num Lock are modifiers of the protocol that change no key read here.
	modLocks = 64 | 128

	keyReleased = "3"
)

var (
	shiftTabKey   = []byte("\x1b[Z")
	kittyKeyRegex = regexp.MustCompile(`^\x1b\[(\d{1,7})(?::[\d:]*)?(?:;(\d{0,3})(?::(\d))?(?:;[\d:]*)?)?u$`)
	xtermKeyRegex = regexp.MustCompile(`^\x1b\[27;(\d{1,3});(\d{1,7})~$`)
)

type extendedKey struct {
	code int
	mods int
}

func (k extendedKey) has(mod int) bool {
	return k.mods&mod != 0
}

// readExtendedKey reads a key pressed, alone, in one of the two forms. False for anything else, a key let go included.
func readExtendedKey(data []byte) (extendedKey, bool) {
	if len(data) < 4 || data[0] != 0x1b {
		return extendedKey{}, false
	}
	code, mods := "", ""
	if m := kittyKeyRegex.FindSubmatch(data); m != nil {
		if string(m[3]) == keyReleased {
			return extendedKey{}, false
		}
		code, mods = string(m[1]), string(m[2])
	} else if m := xtermKeyRegex.FindSubmatch(data); m != nil {
		code, mods = string(m[2]), string(m[1])
	} else {
		return extendedKey{}, false
	}
	k := extendedKey{}
	k.code, _ = strconv.Atoi(code)
	if n, err := strconv.Atoi(mods); err == nil && n > 0 {
		k.mods = (n - 1) &^ modLocks
	}
	return k, true
}

// plainKey gives Enter and Escape, pressed with no modifier, in the short form every rule on them reads; anything else is
// given as it is.
func plainKey(data []byte) []byte {
	k, ok := readExtendedKey(data)
	if !ok || k.mods != 0 {
		return data
	}
	switch k.code {
	case keyEnter, keyKeypadEnter:
		return []byte{'\r'}
	case keyEscape:
		return []byte{0x1b}
	}
	return data
}
