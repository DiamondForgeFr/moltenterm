# Privileged desktop IPC

FR-BRW-015 (#806) extends the application identity boundary in FR-BRW-014 (#805).
The main-process registration helpers in `emain/moltenterm-privileged-ipc.ts` fail closed until the single
application identity predicate is configured. They do not infer trust from an IPC channel, URL, partition
or `webContents` ID. The #805 registry checks the registered object, its private session, live current main
frame and exact application document URL. Existing object ownership and capability checks still apply
after that caller check.

`onAppIpc` answers denied synchronous calls with `null` and ignores their action. `handleAppIpc` rejects
denied invocations with a fixed generic error. Neither logs arguments, credentials, environment values or
caller URLs. Registration returns a disposer where a temporary event listener needs cleanup.

`onGuestIpc` is reserved for the explicitly inventoried native guest input signals. It accepts only a live
webview's main frame with a live registered application host. Each handler retains its narrower guest
ownership and payload checks; this path never grants a guest general application privileges.

## Renderer environment contract

`get-env` permits only these non-secret values, checked before reading the environment:

| Name | UI purpose |
| --- | --- |
| `WAVE_SERVER_WEB_ENDPOINT` | Local backend HTTP location |
| `WAVE_SERVER_WS_ENDPOINT` | Local backend WebSocket location |
| `WAVETERM_DEV` | Development UI mode |
| `WAVETERM_DEV_VITE` | Development renderer mode |
| `MOLTENTERM_CHANNEL` | Release channel presentation |
| `MOLTENTERM_SAFE_MODE` | Safe-mode startup |

All other names and invalid name types return `null`, including HOME, PATH, auth keys and provider
credentials. Home, configuration and data paths use their dedicated guarded application APIs.

## Handler inventory

All channels below require the registered application main frame through `onAppIpc` or `handleAppIpc`.
The checks inside each handler remain in force; authenticating an application does not replace target
ownership, confirmation, capability expiry or browser-agent consent.

| Module | Application channels |
| --- | --- |
| `authkey.ts` | `get-auth-key` |
| `moltenterm-accessibility.ts` | `moltenterm:get-accessibility-support` |
| `moltenterm-window-buttons.ts` | `moltenterm-window-buttons` |
| `moltenterm-window-look.ts` | `moltenterm-window-look`, `moltenterm-window-look-support` |
| `moltenterm-hang-watch.ts` | `moltenterm-hang-pong`, `moltenterm-slow-sync-ipc`, `moltenterm-hang-diagnostics`, `moltenterm-hang-copy` |
| `moltenterm-renderer-gone.ts` | `moltenterm-show-log` |
| `moltenterm-logs.ts` | `moltenterm-logs-info`, `moltenterm-logs-clear`, `moltenterm-logs-listen` (the log files, FR-PERF-016: the window sends no argument and no path; main answers sizes, counts and codes. `clear` removes only the files named `waveapp.N.log` of the application's own `logs` data folder and empties `waveapp.log` in place; `listen` registers the calling window to be told, on `moltenterm-logs-high`, when the logs cross a fixed high mark) |
| `emain-platform.ts` | `get-is-dev`, `get-platform`, `get-user-name`, `get-host-name`, `get-webview-preload`, `get-data-dir`, `get-config-dir`, `get-home-dir` |
| `emain-ipc.ts` | `open-external`, `download`, `get-cursor-point`, `capture-screenshot`, `get-env`, `get-about-modal-details`, `get-zoom-factor`, `webview-focus`, `register-global-webview-keys`, `set-keyboard-chord-mode`, `set-is-active`, `update-window-controls-overlay`, `quicklook`, `clear-webview-storage`, `set-window-init-status`, `fe-log`, `increment-term-commands`, `native-paste`, `open-builder`, `set-builder-window-appid`, `open-new-window`, `close-builder-window`, `do-refresh`, `save-text-file` |
| `moltenterm-native-path.ts` | `open-native-path`, `reveal-native-path`, `moltenterm-open-third-party-notices` (opens the one `THIRD-PARTY-NOTICES.txt` of the application's resources folder with the system's viewer; the renderer sends no path) |
| `moltenterm-contexts-ipc.ts` | `moltenterm-open-workspace-window` ("Open a context in a new window…", FR-SHELL-158: main accepts only a string that is the id of an existing workspace, opens a window on it or, when a window already shows it, brings that window forward, and answers only a code; the renderer decides which workspace. No RPC, `wsh` or `molten` command reaches it) |
| `moltenterm-file-clipboard.ts` | `moltenterm-copy-file` (the file panel's Copy file, FR-FILE-005: main accepts only a string that is an absolute path of an existing regular file, never reads the file, writes one clipboard entry holding its file URL, and answers only a code; macOS and Linux, `unsupported` elsewhere. No RPC, `wsh` or `molten` command reaches it); `moltenterm-copy-files` (the file panel's Copy of several files and folders, FR-FILE-006: main accepts only an array of 1 to 5000 strings that are each an absolute path of this computer (a leading `~/` is the home folder) naming an existing file, folder or link, looked at without following a link, writes one clipboard item holding their file URLs and nothing of their content, and answers a code and a marker; all or nothing: one path that is not accepted writes nothing); `moltenterm-read-clipboard-files` (reads what the file panel pastes: the file list the clipboard carries, as absolute paths of this computer, and a marker that changes with the clipboard; it takes no argument, reads no file and writes nothing). Only the application window reaches them; no RPC, `wsh` or `molten` command does |
| `moltenterm-file-trash.ts` | `moltenterm-trash-item` (the file panel's Move to trash, FR-FILE-006: main accepts only a string that is an absolute path of this computer, without a `..` segment, never a root, the home folder or a folder that holds it, looks at the entry without following a link, hands that same path to the system trash (a link goes as a link) and answers only a code. It never deletes: when the trash refuses an entry, the entry stays where it is. Only the application window reaches it; a page of the browser panel, a webview, a subframe and every agent are refused, and no RPC, `wsh` or `molten` command reaches it) |
| `emain-window.ts` | `set-active-tab`, `create-tab`, `set-waveai-open`, `close-tab`, `switch-workspace`, `create-workspace`, `delete-workspace`, `reset-workspace`, `undo-workspace` |
| `emain-menu.ts` | `contextmenu-show`, `workspace-appmenu-show`, `builder-appmenu-show` |
| `updater.ts` | `install-app-update`, `get-app-update-status`, `get-updater-channel` |
| `moltenterm-update.ts` | `moltenterm-update-check`, `moltenterm-update-apply`, `moltenterm-update-last` |
| `moltenterm-release-feed.ts` | `moltenterm-release-check` |
| `moltenterm-release-install.ts` | `moltenterm-release-install-state`, `moltenterm-release-install-start` (main accepts only the release its own last check offers, builds the file addresses from the release tag and the file name, and installs nothing before the signed checksums, the file's SHA-256 and the platform's signature check pass), `moltenterm-release-install-apply`, `moltenterm-release-install-reveal`, `moltenterm-release-install-last`, `moltenterm-release-install-cancel` (stops only a download in flight, #2163) |
| `moltenterm-dialogs.ts` | `moltenterm-choose-path` |
| `moltenterm-i18n.ts` | `moltenterm-system-languages`, `moltenterm-set-language-packs`, `moltenterm-set-locale` |
| `moltenterm-system-notify.ts` | `moltenterm-system-notify`, `moltenterm-system-notify-close`, `moltenterm-system-notify-hold` (the brainstorm mode holds the system notifications, FR-BOSS-010 AC3: main takes only `true` as a hold, anything else releases it) |
| `moltenterm-carpet-thumbs.ts` | `moltenterm-carpet-thumb-put`, `moltenterm-carpet-thumb-read`, `moltenterm-carpet-thumb-remove` (the 360 carpet's thumbnails: the key is checked, a JPEG of at most 1 MB is written only into the application's own `carpet-thumbs` data folder) |
| `moltenterm-favicons.ts` | `moltenterm-favicon-read`, `moltenterm-favicon-measured`, `moltenterm-favicon-capture` (the sites' icons: an origin is checked as a web origin; main reads a page's own declared icon only through that page's session, keeps an image format of at most 64 KB in the application's own `favicons` data folder, and `capture` accepts only a web page guest of the calling window) |
| `moltenterm-downloads.ts` | `moltenterm-downloads-list`, `moltenterm-downloads-act`, `moltenterm-downloads-clear`, `moltenterm-downloads-check` (the downloads of the web pages: a request names a download by the id main gave it and one action of a fixed list; main re-checks the file before opening or revealing it, refuses a program unless the request says the user confirmed, and answers only with codes, never a path the window did not already hold; the history is a record in the application's own `downloads` data folder and clearing it touches no file) |
| `moltenterm-tab-activity.ts` | `moltenterm-window-activity-get` |
| `moltenterm-screen.ts` | `moltenterm-screen-get` |
| `moltenterm-system-idle.ts` | `moltenterm-system-idle-get` (a number of seconds, this computer's idle time; no argument) |
| `moltenterm-colleague.ts` | `moltenterm-brokk-start`, `moltenterm-brokk-stop`, `moltenterm-brokk-facts`, `moltenterm-brokk-input`, `moltenterm-brokk-shown`, `moltenterm-brokk-seen` (Brokk's kind colleague runs once in main for every tab and window: a page tells it what the developer does and the few facts only a page knows, as data read into fixed shapes (a count of agents, one of the known proximity levels, a language code) and a moment's id, a short text; main answers with the moments it raised, which hold nothing from a notification, a file, a pull request or a person, and pushes them on `moltenterm-brokk-moments` to the pages that started) |
| `moltenterm-tabview-host.ts` | `moltenterm-view-pending-action` |
| `moltenterm-switch-picture-live.ts` | `moltenterm-switch-intent` (a workspace's dot was hovered, focused or pressed: the request names a workspace or a view by id, and main only decodes that target's last picture in the calling window's view on screen; nothing is returned and nothing is captured, written or logged. With `layout: true`, sent just before a sidebar switch (#2407), it only marks that the window's next switch to that workspace shows its remembered layout instead of a picture, for 2 s at most) |
| `moltenterm-busy-close.ts` | `moltenterm-busy-reply` |
| `moltenterm-site-permissions.ts` | `moltenterm-site-permission-answer` |
| `moltenterm-client-certificates.ts` | `moltenterm-client-certificate-answer` (only the window that holds the asking tab answers; main accepts a certificate only if it was in the list offered for that request, and no other answer than use, none or dismiss) |
| `moltenterm-http-auth.ts` | `moltenterm-http-auth-answer` (a page behind HTTP authentication, #2726: only the window that holds the asking tab answers; main accepts only `signin` with a user name and a password that are strings of at most 4096 characters, or `dismiss`, anything else is a dismiss; the password goes from the dialog's own state into Electron's `login` callback, and is never logged, stored, sent over the RPC or given to an agent) |
| `moltenterm-private-sessions.ts` | `moltenterm-private-session` (a private page's session, #2727: the window names its panel's block and the mode it asks for, and main answers with the name of an in-memory partition it made (`moltenterm-private-<uuid>`, never `persist:`), the mode of that session and whether it is new; a block gets only its own session or the one of the panel it opens from, and the attach hook of `authkey.ts` refuses any private name main did not make; nothing in the answer or the log is an address, a cookie or a page's data) |
| `moltenterm-private-sessions.ts` | `moltenterm-private-convert` (a page turns private, discreet or normal, #2727: the window names its panel's block, the mode it goes to and, for the discreet mode, the webview of the page; main reads the address from that webview, which must be a guest of the calling window on a normal session, copies only the cookies of the page's registrable domain and its subdomains into the new in-memory session, and writes nothing to the source session; any failure leaves the panel where it was, and the answer holds a partition name or a code, never a cookie or an address) |
| `moltenterm-private-erase.ts` | `moltenterm-private-erase` (a page that turned private asks to be erased of its traces, #2727: main drops the 360 previews of the panel, the cached icons of the origins named, at most 32, and the page address of the panel's download records; it answers with counts and logs nothing) |
| `moltenterm-connection.ts` | `moltenterm-connection-get` (FR-BRW-023: the window asks how a page is served; main answers only for a webview guest the calling window holds, with the committed address, whether Chromium reported insecure content and the certificate summary of the host; the certificate observer only records and always answers with Chromium's verdict) |
| `moltenterm-lookalike.ts` | `moltenterm-lookalike-known` (FR-BRW-024: the window sends the addresses of its bookmarks and pinned sites; main reduces them to a bounded list of registrable domains and keeps them in memory), `moltenterm-lookalike-held` (the navigation held for a webview guest the calling window holds, or null), `moltenterm-lookalike-continue` (the developer continues to the held domain: main records its registrable domain in `lookalike-allowed.json` of the application's data folder, for a guest the calling window holds and only if a navigation is held for it; no RPC, `wsh` or `molten` command and no agent reaches it) |
| `moltenterm-webview-lifecycle.ts` | `moltenterm-webview-shown` |
| `moltenterm-browseragent.ts` | `moltenterm-webview-registered` |
| `moltenterm-browser-inspector.ts` | `moltenterm-inspector-open`, `moltenterm-inspector-place`, `moltenterm-inspector-close`, `moltenterm-inspector-window`, `moltenterm-browser-clear-data` (a web page panel's developer tools and site data, FR-BRW-022: the page named by its id must be a webview guest of the calling window; the docked tools are a view main creates in that window's tab view, placed from a rectangle main bounds and scales; clearing takes one of two kinds, `site` only for the http or https origin the page still shows and that the request names, `cache` for the page's session, and never another origin's data) |
| `moltenterm-contextmenu.ts` | `moltenterm-contextmenu-revoke`, `moltenterm-contextmenu-guest`, `moltenterm-contextmenu-capture`, `moltenterm-contextmenu-role`, `moltenterm-contextmenu-save-image` |
| `emain-web.ts` | Dynamic `getWebContentsByBlockId-<uuid>` replies: additionally bound to the original contents object and frame; only that host's live webview may be returned. Foreign replies do not consume the listener. Completion, navigation, destruction, send failure and timeout remove listener/timer resources. |

Only these three channels use `onGuestIpc`, additionally requiring the live guest's main frame and a
registered application host:

| Channel | Limited effect and retained checks |
| --- | --- |
| `webview-mouse-navigate` | Back or forward in the sending guest's own navigation history. Other directions do nothing. |
| `moltenterm-webview-input` | Notify browser-agent takeover for that registered owned guest; existing agent token/control and input matching remain unchanged. No arbitrary command or clipboard action. The guest preload asks it synchronously only while an agent controls its page or until it has been told whether one does. Its two asynchronous messages carry no page data: the hello `{ "type": "gate" }`, sent once per document (and again when the browser restores one from its cache), which main answers to that guest alone with whether an agent controls the page (`moltenterm-webview-gate`, below), and the acknowledgement `{ "type": "armed", "seq": <n> }` the preload sends when it learns that an agent controls the page, where `n` is the number main put in its message: main counts it only for a message of the current take of control, from the page it was sent to, and the agent's first input waits for it (at most one second per take). |
| `moltenterm-contextmenu-guest-request` | Ask the owning active app to present the guest menu. Existing active-host/guest, focus, coordinate and image rules remain. Clipboard/image actions require a separate application request with its captured capability. |

Main-to-renderer messages and `ipcRenderer.sendToHost` are not application privilege entry points. The one that
reaches a guest's preload, `moltenterm-webview-gate` (a boolean, whether an agent controls the page, and the number of
the message, sent by main to the guest's main frame), only changes whether that preload asks main before letting an input through; anything that is
not a boolean makes the preload ask again, and main holds back the user's input of a controlled page by its native
observers whatever the preload believes. Native
browser permission and navigation callbacks retain their own policies and are outside this IPC inventory.
An inventory test rejects direct `ipcMain` registration outside the helper and requires documented channels.

## Integration status

`emain/authkey.ts` configures the helpers once, at module load, with the #805 registry predicate
`isTrustedAppSender` (#877). Every application window and builder window registers through
`registerTrustedAppContents`, so their main frames pass; guests, popups, child frames, unregistered or
destroyed contents and registered contents navigated away from the application document are denied.
`emain/moltenterm-app-auth-integration.test.ts` exercises that hookup through the real helper.

Channels added later must register through `onAppIpc`, `handleAppIpc` or (for an inventoried guest signal)
`onGuestIpc` and appear in the table above; the inventory test fails otherwise. The #808 accessibility
getter and the #849 hang watch channels follow this rule. The application-level tests use
fixture values and harmless metadata; packaged human verification remains part of the PR review gate.
