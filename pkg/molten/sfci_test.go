// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

package molten

import (
	"os"
	"path/filepath"
	"reflect"
	"testing"
)

func writeSfCiManifest(t *testing.T, manifest string) string {
	t.Helper()
	dir := t.TempDir()
	if manifest != "" {
		if err := os.WriteFile(filepath.Join(dir, ProjectSaaSFoundryFile), []byte(manifest), 0644); err != nil {
			t.Fatal(err)
		}
	}
	return dir
}

// #2980: MoltenTerm reads ci.overflow as SaaSFoundryAI does (#1456): github and loaded only, anything else is no overflow.
func TestCiOverflowIsReadAsSaaSFoundryReadsIt(t *testing.T) {
	cases := []struct {
		manifest string
		want     bool
	}{
		{`{"ci":{"overflow":{"to":"github","when":"loaded"}}}`, true},
		{``, false},
		{`{"workflow":{}}`, false},
		{`{"ci":{}}`, false},
		{`{"ci":"github"}`, false},
		{`{"ci":{"overflow":{"to":"GitHub","when":"loaded"}}}`, false},
		{`{"ci":{"overflow":{"to":"vps-1","when":"loaded"}}}`, false},
		{`{"ci":{"overflow":{"to":"github","when":"always"}}}`, false},
		{`{"ci":{"overflow":{"to":"github"}}}`, false},
		{`{"ci":{"overflow":"github"}}`, false},
		{`not json`, false},
	}
	for _, c := range cases {
		overflow, ok := SaaSFoundryCiOverflow(writeSfCiManifest(t, c.manifest))
		if ok != c.want || (ok && overflow != (SfCiOverflow{To: SfCiOverflowGithub, When: SfCiOverflowLoaded})) {
			t.Errorf("%s: got %+v %v, want %v", c.manifest, overflow, ok, c.want)
		}
	}
}

func TestLocalCiStatusesAreTheManifestsRequiredOnes(t *testing.T) {
	statuses, ok := SaaSFoundryLocalCiStatuses(writeSfCiManifest(t, `{"workflow":{"localCi":{"requiredStatuses":["local-unit"," local-lint ",""]}}}`))
	if !ok || !reflect.DeepEqual(statuses, []string{"local-unit", "local-lint"}) {
		t.Fatalf("declared: %v %v", statuses, ok)
	}
	if statuses, ok := SaaSFoundryLocalCiStatuses(writeSfCiManifest(t, `{"workflow":{"localCi":{"requiredStatuses":[]}}}`)); !ok || len(statuses) != 0 {
		t.Fatalf("an empty list is declared, and requires nothing: %v %v", statuses, ok)
	}
	if _, ok := SaaSFoundryLocalCiStatuses(writeSfCiManifest(t, `{"workflow":{}}`)); ok {
		t.Fatal("no list declared")
	}
}
