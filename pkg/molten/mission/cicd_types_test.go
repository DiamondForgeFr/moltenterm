// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

package mission

import (
	"reflect"
	"regexp"
	"strings"
	"testing"
)

var cicdJsonName = regexp.MustCompile(`^[a-z]+$`)

func checkJsonNames(t *testing.T, typ reflect.Type, path string, seen map[reflect.Type]bool) {
	t.Helper()
	switch typ.Kind() {
	case reflect.Pointer, reflect.Slice, reflect.Array:
		checkJsonNames(t, typ.Elem(), path, seen)
	case reflect.Map:
		checkJsonNames(t, typ.Elem(), path, seen)
	case reflect.Struct:
		if seen[typ] {
			return
		}
		seen[typ] = true
		for i := 0; i < typ.NumField(); i++ {
			field := typ.Field(i)
			if !field.IsExported() {
				continue
			}
			name, _, _ := strings.Cut(field.Tag.Get("json"), ",")
			if name == "-" {
				continue
			}
			if !cicdJsonName.MatchString(name) {
				t.Errorf("%s.%s: json name %q is not lowercase letters only (.kilocode/rules/rules.md, JSON Field Naming)", path, field.Name, name)
			}
			checkJsonNames(t, field.Type, path+"."+field.Name, seen)
		}
	}
}

// The panels read the answer's fields by their JSON names: all lowercase, no underscore, as the rest of wavesrv's API.
func TestCicdTypesNameTheirFieldsInLowercase(t *testing.T) {
	t.Parallel()
	seen := map[reflect.Type]bool{}
	for _, value := range []any{CicdLive{}, CicdPlan{}, CicdLiveRequest{}, CicdDismissRequest{}, CicdPlanRequest{}} {
		typ := reflect.TypeOf(value)
		checkJsonNames(t, typ, typ.Name(), seen)
	}
	if len(seen) < 15 {
		t.Fatalf("the walk found only %d types: it is broken", len(seen))
	}
}
