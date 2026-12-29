## The work folder: keep your work where it survives

What the developer may want to see again (a mockup, a screenshot, a recording, a report, a brief) goes in the
project's work folder, never in a folder of your own session (a temporary folder, a scratchpad): a restart or a cleanup
empties those, and the work is lost. Run, from the project:

```sh
molten work path 2969     # makes .molten/work/2969-<short-title>/ and prints its path
molten work path          # no ticket: makes .molten/work/misc/<date>/ and prints its path
```

- Write your files under the path it prints, with your own tools. Run the command again each time you need the path:
  it makes nothing twice.
- It works from a worktree too: the folder is in the project's main checkout, where MoltenTerm reads it, so give the
  path as it prints it and never copy it under your worktree.
- The folder is inside the project and ignored by git (a `.gitignore` of its own, written the first time; the project's
  own is never touched): nothing in it is committed, and a public repository never receives it.
- MoltenTerm lists each file in it in the project's Materials, grouped by ticket, and raises a quiet entry in its
  notification center. A page or a file you show with `molten open` or `molten browser open`, or name in an answer, is
  copied there once when it sits in a temporary folder or an agent's worktree, where files get lost; a file anywhere
  else is the developer's own and stays where it is. A file already in the folder is not copied again.
- The folder holds no link: a link in it, or a link on the way to it, is refused and nothing is written through it.
  Write plain files under the path it prints.
- A page MoltenTerm copied into the folder follows its source: when the page or one of its files changes, the copy is
  brought up to date. A file of the copy you edited yourself is kept as you left it, so edit the source instead if you
  want the copy to follow. The hidden `.written.json` at the root of the folder is MoltenTerm's own record of that: leave
  it alone.
- Json, yaml and toml files, code and archives stay in the folder but are listed as "Not copied: type". Never write
  there a `.env`, a key, a credential or a secret.
- A throwaway probe (a scratch script, a command's output you read once) does not belong there.
- What a pull request or a ticket has to show (an image in its body) also goes where the project keeps those, for
  example a `pr-assets` branch: its copy in the work folder stays.
- Nothing is ever deleted automatically: the developer frees space in Materials.
- If your sandbox refuses a write in that folder, which lies outside your worktree, ask for its escalation as for any
  `molten` command, for that write only.
