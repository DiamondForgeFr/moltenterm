# Privacy

MoltenTerm sends no usage data and has no account. It connects to the network only for what you ask: links you open,
words you search for, GitHub for a project you link to Mission Control, the release feed, and, only if you turn them on,
Anthropic's usage endpoint and Kimi's (see "Optional: Claude Code plan usage" and "Optional: Kimi Code plan usage"
below). It also asks the coding agent you chose for a few short texts, some of them without a click: see "Texts your
coding agent writes for MoltenTerm".

MoltenTerm is a fork of Wave Terminal and contacts none of Wave's servers: its telemetry upload, its ping and its AI
service have no address in the code, so no request can be made to them, and no screen of the app links to Wave's website
or documentation. The About screens credit Wave Terminal with a link to its GitHub repository, which opens only when you
click it.

MoltenTerm ships no AI and does not read your agents' credentials, apart from two optional readings: the Claude Code
token and the Kimi Code token, each behind its own switch. The coding agents you run in it (Claude Code, Codex, Gemini
CLI or any other) connect to their own services under their own terms, exactly as in any other terminal.

## Texts your coding agent writes for MoltenTerm

MoltenTerm asks the coding agent you already use for a few short texts. The request goes through that agent's own
program and sign-in, to its own service, and counts in your use of it. MoltenTerm sends it to nobody else.

- **The explanation of a pull request** (on unless you turn it off). As soon as a pull request is ready to merge, or
  when its Validate window opens, your project's coding agent writes its explanation in the interface language, with no
  tool. It receives the title, description, branch names and commit messages of the pull request, the names of its
  changed files, the number, title, labels and first lines of its tickets, the titles of the other parts of those
  tickets, and the changed lines, cut to a fixed size. What looks like a secret is left out, and so are the files that
  usually hold secrets, their names too. It never receives your other files. At most 10 times an hour and 40 times a
  day; a pull request from a fork is explained only when its window opens. To turn it off: Settings › Agents, "Explain
  pull requests automatically". The Explain button then still writes one explanation when you press it.
- **Brokk's greetings** (on unless you turn them off). Brokk's agent may word a hello, a break or an evening hand-over,
  at most 5 times a day. It receives the kind of moment, the language, the time, how long you worked and how many agents
  are at work: nothing of your projects. To turn it off, set Brokk's "Proximity" to Discreet.
- **One sentence per ticket of the active milestone** (off by default). When you turn on "Explain each ticket in one
  sentence", your project's coding agent receives each ticket's number, title and first lines, never your files. At
  most 24 times a day.

## Messages you have not sent yet

A message you write to an agent, in the conversation's field or in the agent's own prompt once the conversation has shown
it, is kept until you send it, so that no restart loses it. Each terminal has one small file, readable by your user account
only, in MoltenTerm's own data folder (`molten/drafts`). It holds the text and the names of its images, and nothing else.
The file goes away when you send the message or empty the field, and when you close the terminal; one that a stop of the app
left behind goes at the next start. Nothing of it is sent to anyone or written in a log: only the agent you send the message
to receives it.

## Optional: Claude Code plan usage

This is off by default. When you turn on "Claude Code limits (experimental)" (the plan usage section of the companion
asks you to confirm, and says where the token is read from; the same switch is in Settings › Advanced), MoltenTerm
reads the sign-in token that Claude Code already keeps on this computer, in the system keychain or in the
`.credentials.json` file of Claude Code's configuration folder. It uses it for one thing: asking Anthropic's usage
endpoint (`https://api.anthropic.com/api/oauth/usage`) for the limits of your subscription, so the companion can show
them.

- The token goes to that address only, over HTTPS, in the request itself. MoltenTerm sends nothing else about you.
- It keeps the token in memory for the length of one request. It never writes, refreshes or copies it, and never logs,
  displays or sends it anywhere else.
- It reads the token again for each request: at most every 5 minutes, or once a minute when you press Refresh.
- Turning the switch off stops the readings at once.
- The endpoint is not documented by Anthropic, so it may change or stop working.

The other plan usage readings use no credential of yours: Claude Code's status line data, handed over by Claude Code
itself, and Codex's own session files and `codex` program, which uses its own sign-in.

## Optional: Kimi Code plan usage

This is off by default, and it needs two things: Kimi Code in the list of agents whose plan usage the companion shows
(Settings › Agents › Plan usage), and the switch "Kimi Code managed limits (experimental)". The plan usage section of
the companion asks you to confirm the switch, and says where the token is read from; the same switch is in
Settings › Advanced.

When both are on, MoltenTerm first reads Kimi Code's `config.toml`, in `~/.kimi-code` (or in the folder that
`KIMI_CODE_HOME` names), to check that you use Kimi Code's own managed sign-in, kept in a file, on its official .com or
.ai region. From that file it keeps only the default model and its provider, the provider's addresses and the reference
to the sign-in, never an API key. If the setup matches, it reads the sign-in token from the credential file that
reference names, in the `credentials` folder of that same folder: only `access_token` and `expires_at`. It uses the
token for one thing: asking Kimi's usage endpoint for the limits of your subscription, so the companion can show them.
The endpoint is `https://api.kimi.com/coding/v1/usages`, or `https://api.kimi.ai/coding/v1/usages` for the .ai region.

- The token goes to that address only, over HTTPS, in the request itself, and no redirect is followed. MoltenTerm sends
  nothing else about you.
- It keeps the token in memory for the length of one request. It never writes, refreshes or copies it, and never logs,
  displays or sends it anywhere else. A token that has expired is not sent: the companion keeps showing the last reading,
  marked as earlier, and checks every 30 seconds whether Kimi Code has written a new credential file (by its size and
  date, never its content).
- It reads the token again for each request: at most every 5 minutes, or once a minute when you press Refresh, and only
  while a MoltenTerm window shows the companion.
- What the endpoint answers stays on this computer, in MoltenTerm's own data folder, never in Kimi Code's: the last
  reading (the limit windows, the booster balance and the monthly spending), so the companion can show it again while
  the token has expired, and the readings of the limit windows, added to a usage history.
- Turning the switch off, or taking Kimi Code out of the plan usage list, stops the readings at once and deletes both.
- The endpoint is not documented by Kimi, so it may change or stop working. Only Kimi Code's official file-backed
  sign-in is read: its keyring storage, custom providers or addresses, and API keys are not.

## Web search

Words you type in a browser panel's address bar, in the sidebar's top field, in the chooser of a new view or panel or in
the command palette, and that are not an address, are searched with the default engine, Brave Search
(`https://search.brave.com/search?q={query}`). The words go to that engine as the address of the results page you open,
exactly as in any browser, and to nothing else: MoltenTerm asks no engine for suggestions while you type. The first time
a search opens with the default engine, the browser panel says so in a note, with a Change link.

To use another engine, choose it in Settings › Browser › Search engine (Brave Search, DuckDuckGo, Startpage, Qwant,
Ecosia, Google or Bing), or write your own address in "Search address" with `{query}` where the words go. The setting is
`web:defaultsearch` in `settings.json`. A change applies to the next search.

## Editor

The code editor makes no network request of its own. It does not fetch JSON or YAML schemas: a `$schema` address in a
file you open is not followed. Its language support and the schemas of MoltenTerm's own configuration files are
bundled with the app, so completion and checks on those files work offline.

## Markdown and answers

A Markdown file you preview, and the answers the app shows (the companion's and Brokk's), load no image and no other
resource from the web on their own: a remote image (an address that starts with `http://` or `https://`) is not
requested, and shows as a link with its description and its site, or as its description alone. A link opens in the
browser panel only when you click it. The application page's security policy also refuses every web image, audio,
video, script, style, font, frame and connection, so an `<img>` or an `<iframe>` written by hand in a file gets no
further.

## Browser panel

The browser panel is Chromium. It loads the pages you or your agents open, and those sites see what they would see in
any browser. It does not block ads or trackers yet: that is planned
([#426](https://github.com/DiamondForgeFr/moltenterm/issues/426)).

## Warning before a lookalike domain

When a tab of the browser panel is about to open a domain that imitates one you know (`paypa1.com` for `paypal.com`),
MoltenTerm warns you first. The check is local: no request is made to decide it, no list is downloaded and nothing is
sent to anyone. It compares the domain with your bookmarks and pinned sites, the domains you open often and a short list
of well-known sites that ships with the app.

To know the domains you open often, and the ones you chose to continue to, MoltenTerm keeps two small files in its own
data folder (`lookalike-visits.json` and `lookalike-allowed.json`). They hold domains only, with for each a count of
visits and the time of the last one (`example.com`, 3): never an address, a page or a title. A page an agent opens never
adds to them. Delete the files, or the data folder, to forget them.
