// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

package prexplain

import (
	"strings"
	"testing"
)

// Every value of these tests is made up and made of pieces, so no scanner reads a secret in this file.

// A name that says it is a secret, given a literal of six characters or more, leaves the line out: quoted or not, short or
// long, in a file of settings, in code, in a sentence.
func TestAShortOrUnquotedSecretIsLeftOut(t *testing.T) {
	t.Parallel()
	key := "0f3a9c1d" + "7b2e4a6f" + "8c0d1e2f" + "3a4b5c6d"
	for _, line := range []string{
		"+      POSTGRES_PASSWORD: example" + "123",
		"+password: hunter" + "2!",
		"+DB_PASS=s3cr3t" + "-Pa55",
		"+  \"password\": \"hunter" + "2\",",
		"+SECRET_KEY_BASE=f00ba4" + "b4z",
		"+password = Tr0ub4dor" + "&3xx",
		"+    password: str = \"hunter" + "2\"",
		"+    'client_secret' => 'abc" + "123',",
		"+    api_key := \"abc" + "123\"",
		"+export API_TOKEN=abc" + "123def",
		"-  token: 'abc" + "123'",
		" password: correct horse battery" + " staple",
		"+passphrase: correct horse battery" + " staple",
		"The staging password is hunter" + "2 for now.",
		"the admin password was Pa55" + "w0rd, change it",
		"Use the key " + key + " for the staging server.",
		"The api key: " + key,
		"+// the password is hunter" + "2",
		"+    DB_PASSWORD=\"abc" + "123\" npm start",
		"+    admin_password: Tr0ub4dor" + "&3xx # staging",
	} {
		if !secretLine(line) {
			t.Errorf("a secret reaches the agent: %q", line)
		}
		if got := safeText(line); strings.Contains(got, "hunter") || strings.Contains(got, "123") || strings.Contains(got, "f00ba4") || strings.Contains(got, key) {
			t.Errorf("a secret is in the text: %q -> %q", line, got)
		}
	}
	patch := patchOf(
		"+    image: postgres:16",
		"+    environment:",
		"+      POSTGRES_USER: shop",
		"+      POSTGRES_PASSWORD: example"+"123",
		"+      POSTGRES_DB: shop",
	)
	cleaned, _ := cleanPatch(patch, 8000)
	if strings.Contains(cleaned, "example123") {
		t.Errorf("a secret of a settings file is in the diff:\n%s", cleaned)
	}
	for _, kept := range []string{"image: postgres:16", "POSTGRES_USER: shop", "POSTGRES_DB: shop"} {
		if !strings.Contains(cleaned, kept) {
			t.Errorf("%q is lost with the line of the secret:\n%s", kept, cleaned)
		}
	}
}

// What is plainly no secret stays: a type, a reference, a call or an identifier of code, a limit, a path, a name that says
// what the value is. The guard is for secrets, not for every line that has the word in it.
func TestWhatIsPlainlyNoSecretStays(t *testing.T) {
	t.Parallel()
	for _, line := range []string{
		"+    password: string",
		"+    password: string | null,",
		"+    password?: string;",
		"+    password: passwordInput,",
		"+    const password = getPassword();",
		"+    password = prompt_for_password()",
		"+    password: req.body.password,",
		"+    password: process.env.DB_PASSWORD,",
		"+    secret: os.Getenv(\"APP_SECRET\"),",
		"+    password: z.string().min(8),",
		"+    token: ${TOKEN}",
		"+    DB_PASSWORD: ${DB_PASSWORD}",
		"+    password: $DB_PASSWORD",
		"+    password: \"${DB_PASSWORD}\"",
		"+    password: {{ .Values.db.password }}",
		"+    password: <your password here>",
		"+    password: null",
		"+    password: true",
		"+    max_tokens: 1000000,",
		"+    token_type: \"Bearer\",",
		"+    password_min_length: 12,",
		"+    passwordFile: \"/run/secrets/db_password\",",
		"+    secret_name: \"shop-database-credentials\",",
		"+    compass = \"north-west\"",
		"+    bypass: false",
		"+    passenger: \"Ada Lovelace\"",
		"+    token: abc12",
		"+    cancel: (token: string) => Promise<void>;",
		"+async function slowStep(token: string): Promise<boolean> {",
		"+    const cancel = vi.fn(async (token: string) => {",
		"+    remote := Data{Src: src, Move: data.Move, Token: data.Token}",
		"+    return cancel(Data{Token: token}, &Opts{Timeout: 10})",
		"+    passwd_path = ~/.config/shop/passwd",
		"+    if password == \"secret\" {",
		"+    // the token is read from the keychain",
		"+    // the password is incorrect when the lengths differ",
		"+    // the token is generated when the window opens",
		"The password field is required.",
		"Reset the password in the settings.",
		"A token is never shown twice.",
		"Fixed by: the new loop that counts the items once",
		"Caused by: the old sum that was added twice",
		"Tested by adding a case for two items.",
		"Written by the cart team in the last release.",
		"+    const key = items.map((item) => item.id);",
		"+    const ids = [\"task-a1b2c3d4e5f6g7h8i9j0\", \"disk_live_a1b2c3d4e5f6\"];",
		"+    // use basic authentication when the proxy asks for it",
		"+    const basic = \"abc" + "1234567890\"",
	} {
		if secretLine(line) || trailerLine(line) {
			t.Errorf("taken for a secret: %q", line)
		}
	}
}

// What the name said about the value is judged where the word stands: a bearer or basic credential is a secret, the word
// "basic" alone is not, and a trailer is a known one.
func TestACredentialIsOneAndTheWordsAroundItAreNot(t *testing.T) {
	t.Parallel()
	for _, line := range []string{
		"+Authorization: Basic dXNlcjpw" + "YXNzd29yZA==",
		"+  headers: { Authorization: \"Basic dXNlcjpw" + "YXNzd29yZA==\" }",
		"+  Authorization: Bearer abcdefgh" + "ijklmnop12345678",
		"+const key = 'sk-" + "a1B2c3D4e5F6g7H8i9J0k1L2';",
		"+  - \"sk_" + "live_9Xk2Qm7Zp4Vb\"",
	} {
		if !secretLine(line) {
			t.Errorf("a credential reaches the agent: %q", line)
		}
	}
	for _, line := range []string{
		"+    basic: true,",
		"+    // basic and advanced modes",
		"+const task = \"task-a1B2c3D4e5F6g7H8i9J0k1L2\";",
		"+const disk = \"disk_live_9Xk2Qm7Zp4Vb\";",
		"Fixed by: the new loop",
		"Caused by: the old sum",
		"Followed by: the second step",
		"Tested by adding a case",
	} {
		if secretLine(line) || trailerLine(line) {
			t.Errorf("taken for a credential or a trailer: %q", line)
		}
	}
	for _, line := range []string{
		"Signed-off-by: Jane Quillfeather", "Co-authored-by: Bob Marlowe", "Reviewed-by: Sam Fenwick", "Acked-by: Dana Whitlock",
		"Tested-by: a bot", "Reported-by: Pat Ellery", "Suggested-by: Lou Marsh", "Helped-by: Kim Ashdown",
	} {
		if !trailerLine(line) {
			t.Errorf("a trailer that names a person stays: %q", line)
		}
	}
}

// A file of database settings holds a login for the database: the file is left out, name included. A compose file stays,
// its lines judged one by one.
func TestAFileOfDatabaseSettingsIsASecretFile(t *testing.T) {
	t.Parallel()
	for _, name := range []string{"config/database.yml", "app/config/database.yaml", "Config/Database.yml"} {
		if _, left := classifyPath(name); left != leftSecret {
			t.Errorf("%s is read", name)
		}
	}
	for _, name := range []string{"docker-compose.yml", "docker-compose.override.yml", "config/routes.yml", "src/config/database.ts", "docs/database.yml"} {
		if _, left := classifyPath(name); left == leftSecret {
			t.Errorf("%s is taken for a file of secrets", name)
		}
	}
	d := planDiff([]ghFile{
		{Filename: "config/database.yml", Status: "modified", Additions: 2, Patch: patchOf("+  password: s3cr3t" + "-Pa55")},
		{Filename: "src/total.ts", Status: "modified", Additions: 1, Patch: patchOf("+const total = 1;")},
	}, 2)
	prompt := buildPrompt(promptInput{lang: "en", nonce: "n0nce", src: &sources{title: "t", changedFiles: 2}, diff: d})
	if strings.Contains(prompt, "database.yml") || strings.Contains(prompt, "Pa55") || !strings.Contains(prompt, "const total = 1;") {
		t.Errorf("a file of database settings:\n%s", prompt)
	}
}
