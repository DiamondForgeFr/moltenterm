# Materials: what you produce for the developer, kept per project

MoltenTerm keeps, on this computer and per project, the documents an agent produces for the developer outside the
repository and shows them: a published page, a report, a capture, a recording, a link. The developer finds them months
later in the library's Materials section, after the temporary folder they lived in was emptied. Nothing is sent
anywhere and nothing is written in the repository.

## Declare what you produce

When you make something for the developer outside the repository, declare it:

```sh
molten material add /tmp/audit/report.html --title "UI audit"
molten material add https://claude.ai/artifact/AbCd123 --title "Theme proposal"
```

- A file is copied when you declare it (a page with the files it references: images, styles, fonts), up to 25 MB.
- An address is kept as a link; its sensitive parameters (token, signature, key) are dropped.
- Declare the finished document, not every draft: what you name is what the developer will find.
- Never declared or copied: code and files tracked by git, `.env*`, json, yaml, toml, archives, keys and credentials
  (`~/.ssh`, `~/.aws`, `*.pem`, `*.key`...), the agents' own configuration. A text that holds a secret is not copied.

Some agents are read without declaring: MoltenTerm sees Claude Code's publications, and the addresses and file paths
Claude Code and Codex name in their answers. Declaring is always safe: a material declared twice is kept once.

## Say what it is about, so it can be found again

The developer searches their materials by title, and also by what you say of a material and by the text MoltenTerm
reads out of its copy. Both are optional; a line and a few words help:

```sh
molten material add /tmp/audit/report.html --title "UI audit" --about "Contrast and spacing issues of the sign-in page" --tag audit --tag sign-in
```

- `--about` is one line (240 characters at most); a later `--about` replaces it.
- `--tag` is a keyword, one word (lower case, no spaces: `sign-in`); repeat it for each one, at most 20 per material.
  A declaration only adds keywords.
- A Markdown file can say the same in its front matter, which is not part of its text:

  ```md
  ---
  about: Contrast and spacing issues of the sign-in page
  tags: [audit, sign-in]
  ---
  ```

  The front matter's `about` fills an empty line only: a `--about` you gave on purpose is kept.
- **The developer's keywords win.** They add and remove keywords in the library. A keyword they removed is never
  brought back by a later declaration of the same file, and one they added is kept.
- Without any of this, the material is still found by its title, its ticket's title, and the text read out of it: the
  text of a `.md` file, the title and headings of an HTML page, the text of a PDF. Other kinds have no text. The search
  reads the first 300 distinct words of that text, so what matters goes first: a title, then a line that says what the
  file is; the viewer shows all of it.
- Everything is read and stored on this computer, never sent anywhere; a file held back for a possible secret is never
  read for the index and has no about line or keywords.

## Keep your work in the work folder

Declare what you made, but write it where it survives: the project's work folder, `.molten/work/`, whose path
`molten work path [<ticket>]` prints (`.molten/work/<N>-<short-title>/`, or `.molten/work/misc/<date>/` without a
ticket). It is inside the project and ignored by git, so nothing in it is committed. Every file in it is a material of
the project, grouped by ticket, with no declaration: a new one raises a quiet entry in MoltenTerm's notification center.
A page you open with `molten open` or `molten browser open`, or a file you name in an answer, is copied there once
when it sits in a temporary folder or an agent's worktree, where files get lost; a file anywhere else is the
developer's own and stays where it is, as a reference. `molten material add` copies whatever you give it, on purpose. A
file already in the folder is never copied again. Json, yaml and toml files stay in the folder and are listed as "Not
copied: type". The rule an agent follows is in `work-folder.md` of the folder `molten docs` prints, and in the
mt-pipeline guide.

## List them

```sh
molten material list          # one per line: id, title, kind, form, size, origin, date, ticket
molten material list --json   # the same, as JSON
```

The list is the materials of the project of the terminal you run in (a worktree belongs to its main repository).
Renaming, pinning and deleting are the developer's, in the library.
