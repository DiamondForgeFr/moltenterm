// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

package prexplain

import (
	"context"
	"fmt"
	"strings"
	"testing"
	"unicode/utf8"
)

func TestFilesAreSortedByWhatTheyAre(t *testing.T) {
	t.Parallel()
	for name, c := range map[string]struct {
		kind int
		left string
	}{
		"src/cart/total.ts":                    {kindSource, ""},
		"pkg/cart/total.go":                    {kindSource, ""},
		"src/cart/total.test.ts":               {kindTest, ""},
		"pkg/cart/total_test.go":               {kindTest, ""},
		"tests/cart/total.py":                  {kindTest, ""},
		"docs/cart.md":                         {kindDoc, ""},
		"README.md":                            {kindDoc, ""},
		"config/shop.yaml":                     {kindConfig, ""},
		".github/workflows/ci.yml":             {kindConfig, ""},
		"Makefile":                             {kindOther, ""},
		"package-lock.json":                    {kindConfig, leftLock},
		"web/yarn.lock":                        {kindConfig, leftLock},
		"go.sum":                               {kindConfig, leftLock},
		"frontend/types/gotypes.d.ts":          {kindOther, leftGenerated},
		"api/shop.pb.go":                       {kindOther, leftGenerated},
		"dist/app.js":                          {kindOther, leftGenerated},
		"web/vendor/lib/index.js":              {kindOther, leftGenerated},
		"src/__snapshots__/total.test.ts.snap": {kindOther, leftGenerated},
		"assets/logo.png":                      {kindOther, leftBinary},
		"assets/font.woff2":                    {kindOther, leftBinary},
		".env":                                 {kindOther, leftSecret},
		".env.production":                      {kindOther, leftSecret},
		"deploy/prod.env":                      {kindOther, leftSecret},
		"keys/server.pem":                      {kindOther, leftSecret},
		"keys/id_rsa":                          {kindOther, leftSecret},
		"keys/id_ed25519.pub":                  {kindOther, leftSecret},
		"home/.ssh/config":                     {kindOther, leftSecret},
		"infra/terraform.tfstate":              {kindOther, leftSecret},
		"infra/prod.tfvars":                    {kindOther, leftSecret},
		".npmrc":                               {kindOther, leftSecret},
		"config/secrets.yaml":                  {kindOther, leftSecret},
		"config/credentials.json":              {kindOther, leftSecret},
		"config/service-account.json":          {kindOther, leftSecret},
		"config/api_key.txt":                   {kindOther, leftSecret},
		// A source file about secrets is still code.
		"src/secrets/vault.ts": {kindSource, ""},
		"pkg/credentials.go":   {kindSource, ""},
		"src/password.test.ts": {kindTest, ""},
	} {
		kind, left := classifyPath(name)
		if kind != c.kind || left != c.left {
			t.Errorf("%s: kind %d, left %q; want kind %d, left %q", name, kind, left, c.kind, c.left)
		}
	}
}

// What looks like a secret never reaches the agent, whatever the line around it.
func TestALineThatLooksLikeASecretIsLeftOut(t *testing.T) {
	t.Parallel()
	for name, line := range map[string]string{
		"a github token":       "+const token = '" + ghToken() + "';",
		"an aws key":           "+aws_access = " + fakeAwsKey,
		"a slack token":        "+SLACK = '" + fakeSlack + "'",
		"a stripe key":         "+key: " + fakeStripe,
		"a jwt":                "+auth: " + fakeJwtHead + ".eyJzdWIiOiIxMjM0NTY3ODkwIn0.c2lnbmF0dXJl",
		"a private key":        "+" + fakePemHead,
		"a bearer header":      "+Authorization: Bearer abcdefghijklmnop1234567890",
		"credentials in a url": "+dsn = postgres://shop:hunter2hunter2@db.internal:5432/shop",
		"a password":           `+  password: "correct-horse-battery"`,
		"an api key":           `+API_KEY=abcd1234efgh5678ijkl`,
		"an opaque string":     "+salt = " + fakeOpaque,
		"a removed secret":     "-secret_token = 'abcdefghijklmnopqrstuvwxyz'",
		"a kept secret":        " client_secret: abcdefghijklmnop1234",
	} {
		if !secretLine(line) {
			t.Errorf("%s: not seen as a secret: %s", name, line)
		}
		cleaned, _ := cleanPatch(patchOf(line), 4000)
		mark := secretLineMark
		if name == "a private key" {
			mark = keyMark
		}
		if !strings.Contains(cleaned, mark) {
			t.Errorf("%s: the line is not replaced: %q", name, cleaned)
		}
		for _, piece := range []string{"hunter2", "correct-horse", "abcdefghijklmnop", "AKIA", "xoxb", "sk_live", "PRIVATE KEY", "ghp_", fakeOpaque, "eyJ"} {
			if strings.Contains(cleaned, piece) {
				t.Errorf("%s: %q is left in %q", name, piece, cleaned)
			}
		}
		// The patch's own marker stays, so the agent still sees a line was added, removed or kept.
		if !strings.Contains(cleaned, line[:1]+mark) {
			t.Errorf("%s: the marker of the line is lost: %q", name, cleaned)
		}
	}
}

// And what only looks like a long word is code, not a secret: the guard is for secrets, not for the whole diff.
func TestOrdinaryCodeIsNotTakenForASecret(t *testing.T) {
	t.Parallel()
	for _, line := range []string{
		"+    return sum(cart.items);",
		"+import { total } from \"@/cart/total-of-the-items-in-the-cart/helpers\";",
		"+const passwordMinLength = 12;",
		"+// The token is read from the keychain, never kept.",
		"+func TestTheTokenIsNotKept(t *testing.T) {",
		"+    <Button label=\"Show the total\" />",
		"+" + strings.Repeat("a", 60),
		"+the_quick_brown_fox_jumps_over_the_lazy_dog_again",
		" export const Total = 12;",
	} {
		if secretLine(line) {
			t.Errorf("code taken for a secret: %s", line)
		}
	}
}

func TestAPatchLosesWhatIsPersonalAndKeepsItsMarkers(t *testing.T) {
	t.Parallel()
	patch := patchOf(
		"+// Written by "+fakeMailbox+", see "+fakeLinkHttp,
		"-return old()",
		" context line   ",
		"+// thanks "+fakeMentionAt,
	)
	cleaned, cut := cleanPatch(patch, 4000)
	if cut {
		t.Errorf("a short patch is cut")
	}
	for _, piece := range []string{fakeMailbox, "evil.example", "https://", fakeMentionAt} {
		if strings.Contains(cleaned, piece) {
			t.Errorf("%q is left in the patch:\n%s", piece, cleaned)
		}
	}
	for _, want := range []string{"@@ -1,3 +1,4 @@", "-return old()", " context line"} {
		if !strings.Contains(cleaned, want) {
			t.Errorf("%q is lost:\n%s", want, cleaned)
		}
	}
	if strings.Contains(cleaned, "line   ") {
		t.Errorf("trailing spaces are kept")
	}
}

func TestAPatchIsCutAtALine(t *testing.T) {
	t.Parallel()
	var lines []string
	for i := 0; i < 400; i++ {
		lines = append(lines, fmt.Sprintf("+line number %d of the change", i))
	}
	cleaned, cut := cleanPatch(patchOf(lines...), 1000)
	if !cut {
		t.Errorf("a long patch is not marked as cut")
	}
	if n := utf8.RuneCountInString(cleaned); n > 1000 {
		t.Errorf("the patch holds %d runes, over its room", n)
	}
	if !strings.HasSuffix(cleaned, "of the change") {
		t.Errorf("the patch ends inside a line: %q", cleaned[len(cleaned)-30:])
	}
	long, _ := cleanPatch("+"+strings.Repeat("x ", 900), 4000)
	if n := utf8.RuneCountInString(long); n > 402 {
		t.Errorf("a line of %d runes is kept whole", n)
	}
}

func TestAGeneratedHeaderIsRead(t *testing.T) {
	t.Parallel()
	for name, patch := range map[string]string{
		"go":         patchOf("+// Code generated by protoc-gen-go. DO NOT EDIT.", "+package shop"),
		"auto":       patchOf("+# Auto-generated by the build", "+x = 1"),
		"@generated": patchOf("+/* @generated */"),
	} {
		if !headerGenerated(patch) {
			t.Errorf("%s: not seen as generated", name)
		}
	}
	for name, patch := range map[string]string{
		"a comment":          patchOf("+// This generates the total of the cart.", "+func total() {}"),
		"a later line":       patchOf(strings.Repeat("+x := 1\n", 20) + "+// Code generated by hand. DO NOT EDIT."),
		"a removed header":   patchOf("-// Code generated by protoc-gen-go. DO NOT EDIT."),
		"the word as a name": patchOf("+func generatedTotal() {}"),
	} {
		if headerGenerated(patch) {
			t.Errorf("%s: taken for generated", name)
		}
	}
}

func fileOf(name string, additions int, deletions int, patch string) ghFile {
	return ghFile{Filename: name, Status: "modified", Additions: additions, Deletions: deletions, Patch: patch}
}

func TestThePlanLeavesOutWhatIsNotRead(t *testing.T) {
	t.Parallel()
	d := planDiff(defaultFiles(), 6)
	if len(d.shown) != 3 {
		t.Fatalf("shown: %v", d.shown)
	}
	if d.shown[0].path != "src/cart/total.ts" || d.shown[1].path != "src/cart/total.test.ts" || d.shown[2].path != "docs/cart.md" {
		t.Errorf("order of the files: %s, %s, %s", d.shown[0].path, d.shown[1].path, d.shown[2].path)
	}
	if d.left[leftLock] != 1 || d.left[leftBinary] != 1 || d.left[leftSecret] != 1 {
		t.Errorf("what was left out: %v", d.left)
	}
	for _, f := range d.listed {
		if strings.Contains(f.path, ".env") {
			t.Errorf("the name of a secret file is listed: %s", f.path)
		}
	}
	if len(d.listed) != 5 {
		t.Errorf("listed: %d files, want the 5 that are not secret files", len(d.listed))
	}
	if d.cut || d.unread != 0 {
		t.Errorf("a small pull request is cut: %+v", d)
	}
	for _, f := range d.shown {
		if f.left != "" {
			t.Errorf("a file left out is shown: %+v", f)
		}
	}
}

func TestAGeneratedFileIsLeftOutByItsHeader(t *testing.T) {
	t.Parallel()
	d := planDiff([]ghFile{
		fileOf("src/shop.ts", 3, 1, patchOf("+// @generated by the schema tool", "+export const x = 1;")),
		fileOf("src/cart.ts", 3, 1, patchOf("+export const y = 1;")),
		fileOf("src/nopatch.ts", 3000, 1, ""),
	}, 3)
	if len(d.shown) != 1 || d.shown[0].path != "src/cart.ts" {
		t.Errorf("shown: %+v", d.shown)
	}
	if d.left[leftGenerated] != 1 || d.left[leftNoPatch] != 1 {
		t.Errorf("left: %v", d.left)
	}
}

func TestAFileRenamedFromASecretFileIsNotNamed(t *testing.T) {
	t.Parallel()
	d := planDiff([]ghFile{{Filename: "config/shop.yaml", PreviousFilename: "config/credentials.json", Status: "renamed", Patch: patchOf("+a: 1")}}, 1)
	if len(d.listed) != 0 || len(d.shown) != 0 || d.left[leftSecret] != 1 {
		t.Errorf("a rename from a secret file: %+v", d)
	}
}

func TestTheDiffHasAFixedSize(t *testing.T) {
	t.Parallel()
	var files []ghFile
	big := strings.Repeat("+a line of some change in the code\n", 300)
	for i := 0; i < 40; i++ {
		files = append(files, fileOf(fmt.Sprintf("src/module%02d/file.ts", i), 300-i, 0, patchOf(big)))
	}
	d := planDiff(files, 40)
	total := 0
	for _, f := range d.shown {
		n := utf8.RuneCountInString(f.patch)
		if n > maxFilePatchRunes {
			t.Errorf("%s: a patch of %d runes", f.path, n)
		}
		total += n
	}
	if total > maxDiffRunes {
		t.Errorf("the diff holds %d runes, over %d", total, maxDiffRunes)
	}
	if !d.cut || len(d.shown) >= 40 {
		t.Errorf("the diff was not cut: %d files shown, cut %v", len(d.shown), d.cut)
	}
	// The biggest changes are the ones that are shown.
	if d.shown[0].path != "src/module00/file.ts" {
		t.Errorf("the first file shown: %s", d.shown[0].path)
	}
	prompt := buildPrompt(promptInput{lang: "en", nonce: "n0nce", src: &sources{title: "t", changedFiles: 40}, diff: d})
	if !strings.Contains(prompt, "[diff not shown: too large for the room]") || !strings.Contains(prompt, "The list and the diff are not complete.") {
		t.Errorf("the prompt does not say what was not shown")
	}
}

func TestOnlyAFewFilesAreListed(t *testing.T) {
	t.Parallel()
	var files []ghFile
	for i := 0; i < 130; i++ {
		files = append(files, fileOf(fmt.Sprintf("src/f%03d.ts", i), 1, 0, patchOf("+x")))
	}
	d := planDiff(files, 200)
	if len(d.listed) != maxListedFiles || d.more != 130-maxListedFiles || d.unread != 70 {
		t.Errorf("listed %d, more %d, unread %d", len(d.listed), d.more, d.unread)
	}
}

func TestTheFilesAreReadPageByPage(t *testing.T) {
	t.Parallel()
	g := makeGh()
	var files []ghFile
	for i := 0; i < 130; i++ {
		files = append(files, fileOf(fmt.Sprintf("src/f%03d.ts", i), 1, 0, patchOf("+x")))
	}
	g.files[7] = files
	got, err := readFiles(context.Background(), g.run, "", testRepo, 7, 130)
	if err != nil || len(got) != 130 || g.count("api repos") != 3 {
		t.Fatalf("read %d files in %d calls: %v", len(got), g.count("api repos"), err)
	}
	g2 := makeGh()
	g2.files[7] = files[:30]
	got, err = readFiles(context.Background(), g2.run, "", testRepo, 7, 30)
	if err != nil || len(got) != 30 || g2.count("api repos") != 1 {
		t.Fatalf("a short list: %d files in %d calls: %v", len(got), g2.count("api repos"), err)
	}
	// Past three pages nothing more is read, and the plan says how many files that leaves.
	g3 := makeGh()
	var many []ghFile
	for i := 0; i < 400; i++ {
		many = append(many, fileOf(fmt.Sprintf("src/f%03d.ts", i), 1, 0, patchOf("+x")))
	}
	g3.files[7] = many
	got, _ = readFiles(context.Background(), g3.run, "", testRepo, 7, 400)
	if len(got) != filesPerPage*maxFilePages || g3.count("api repos") != maxFilePages {
		t.Errorf("past the pages: %d files in %d calls", len(got), g3.count("api repos"))
	}
	if d := planDiff(got, 400); d.unread != 400-filesPerPage*maxFilePages {
		t.Errorf("unread: %d", d.unread)
	}
	if _, err := readFiles(context.Background(), nil, "", testRepo, 7, 1); err == nil {
		t.Errorf("no gh: no error")
	}
}

// The names of the secret files never reach the prompt, and the prompt says that some were left out.
func TestTheSecretFilesAreNotNamedInThePrompt(t *testing.T) {
	t.Parallel()
	files := append(defaultFiles(),
		ghFile{Filename: "deploy/server.pem", Status: "added", Additions: 20, Patch: patchOf("+" + fakePemHead)},
		ghFile{Filename: "src/config.ts", Status: "modified", Additions: 2, Deletions: 1, Patch: patchOf("-const key = 'x';", "+const key = '"+ghToken()+"';")},
	)
	d := planDiff(files, len(files))
	prompt := buildPrompt(promptInput{lang: "en", nonce: "n0nce", src: &sources{title: "t", changedFiles: len(files)}, diff: d})
	for _, piece := range []string{".env", "server.pem", "PRIVATE KEY", ghToken(), "API_KEY"} {
		if strings.Contains(prompt, piece) {
			t.Errorf("%q reaches the prompt", piece)
		}
	}
	if !strings.Contains(prompt, "2 files left out, names included, because such files usually hold secrets.") {
		t.Errorf("the prompt does not say that secret files were left out")
	}
	if !strings.Contains(prompt, "+"+secretLineMark) {
		t.Errorf("the secret line is not marked")
	}
}
