# Security model

FBRX OS gives an AI agent real abilities on a workstation — files, shell, network, other applications — so the
design assumes the model can be wrong or manipulated and puts every action behind controls the organization owns.

## Trust boundaries

| Boundary | Control |
| --- | --- |
| Model → workstation | Every tool call passes the governance pipeline: license, schema validation, rate limit, policy (hard constraints → rules → risk defaults), guardian, human approval, redaction, audit |
| Untrusted content → model | Tool output (files, web pages, API responses) is scanned for prompt-injection language and handed to the model explicitly marked as untrusted data; any tool call whose input carries such language, or any other guardian warning, requires human approval with the finding shown. Before the model reads any tool output, invisible and direction-changing characters are removed, and text dressed as FBRX's own notice to the AI is marked as the output's |
| Names someone else sets → model | Bluetooth, sound, USB, screen and printer names, devices found on the network, Wi-Fi network names and the names of routers in a trace are printed cleaned (no control characters, line breaks or direction marks), cut to 64 characters and always in quotes with their own quote marks escaped, with a line saying anyone nearby can set them |
| Plugin → workstation | Separate process, Node permission model (files, processes, addons), network and process-control modules removed, all capabilities brokered and permission-checked ([details](PLUGINS.md#sandbox)) |
| Renderer → core | Sandboxed, context-isolated renderer with a strict CSP; only the `window.fbrx` bridge, which routes through the same API and origin checks as everything else |
| Local scripts → core | Local API on 127.0.0.1 only (remote opt-in), bearer tokens (full / agent-scoped), Host-header checks against DNS rebinding |
| Device ↔ control plane | HTTPS/WSS; device bearer token issued at enrollment and stored hashed on the server and in the device vault; idempotent, expiring commands; privileged commands need an admin role |
| Admin → control plane | scrypt passwords, TOTP MFA, short revocable sessions, scoped API keys, RBAC, tenant isolation, rate-limited auth endpoints, full audit |
| Paired devices → workstation | Mesh off by default; one-time pairing codes proven with HMAC over both public keys; every request sealed with NaCl box, timestamped and replay-checked; per-device permissions and instant revocation ([details](MESH.md)) |
| Other AI apps → workstation | MCP bridge over the Local API with the agent-scoped token, so calls get the same policy, guardian, approvals and audit as Fabrix; the token is read from the data folder, never copied into other apps' configuration |
| FBRX → network devices (device consoles) | Opened only by the person at the workstation; SSH host keys pinned on first use and a changed key refused until confirmed; saved passwords kept in the vault as internal secrets (not readable by plugins, the Local API or the agent); the agent can type into a console the person opened only through `device_console.send`, an execute-risk tool that asks for approval by default; connections audited |
| FBRX VPN → system tunnel | Added, connected and removed only by the person at the workstation (never the agent, the Local API or FBRX Command); the gate's settings are read strictly (no `PreUp`/`PostUp`/`PreDown`/`PostDown` or unknown settings) and the tunnel's file is rebuilt from them; keys sealed with the vault key, the file on disk only while the tunnel starts or stops (Windows: while it runs), readable by the user alone ([details](VPN.md)) |
| FBRX → Windows administrator rights | Only for actions the person starts at the workstation (never the Local API, the agent's read tools or mesh peers); scripts go to the elevated PowerShell as an encoded command, not a file, and Windows shows the UAC prompt every time |

## Policy defaults

Out of the box:

* Reads and network requests run; writes, command execution and sensitive actions ask a human.
* **What leaves the computer asks first** (2.7.1): a request that sends data (anything but GET or HEAD) waits for a
  yes, and so does one that carries what the same run read on this computer (a file, a note, the clipboard), wherever
  it is in the request: its address, its body or its headers, plainly or encoded (for a web address, base64 or hex).
  A web page that tells the agent to read a file and send it somewhere is stopped at the second step. The run keeps
  only fingerprints of what it read, not the text, and forgets them with the run.
* Files are reachable only under the user's home folder and the FBRX workspace; SSH/GPG keys, cloud credentials,
  `*.pem`/`*.key` files and the macOS/Windows credential stores are always denied; the FBRX data folder itself is never reachable.
* Other apps' keys, tokens and saved passwords are never reachable either, whatever the policy's own list says:
  `.env` files, `.git-credentials`, `.netrc`, `.npmrc`, `.pypirc`, Docker's and the GitHub CLI's sign-ins, Google
  Cloud's and Azure's folders, Hermes Agent's keys, `pass` and KeePass files, and the browsers' profiles (Chrome,
  Edge, Brave and Firefox: their saved passwords, cookies and sessions).
* Private networks (RFC 1918, link-local, loopback, metadata endpoints) are blocked, including after DNS
  resolution, so the agent cannot be used to probe the LAN or cloud metadata services.
* Destructive shell patterns (`rm -rf /`, `mkfs`, `dd of=/dev/…`, fork bombs, `format C:`, `diskpart`,
  `curl … | sh`) are blocked outright.
* Limits: 30 model steps and 80 tool calls per run, 60 tool calls per minute, approvals time out after 5 minutes.
* New chats start **offline**: the first network tool in a chat asks the person to put that chat online.
* Methods that change the computer (terminal, file writes, ending processes, Defender, firewall, repairs, Hyper-V,
  network adapters, mesh pairing, connecting AI apps) are reserved for the person at the workstation. Automation
  through the Local API can only read files inside the folders the policy allows.
* The link checker follows redirects itself without running page code and refuses to follow a link into a private
  network address, so a malicious link cannot use it to reach your router or other local devices.

Administrators can tighten or relax all of this per tenant, group or device from the console and lock settings
so users cannot change them. `mode: audit` lets you trial a stricter policy and see what it would block first.

## Credentials

* Vault secrets are AES-256-GCM encrypted under a data key that is protected on this computer (Windows DPAPI; the
  Linux secret service; on macOS a key file only the user can read, see below) and optionally by a recovery
  passphrase (scrypt).
* **macOS does not use the Keychain.** Electron's safeStorage keeps its key in the login Keychain, and macOS asks for
  the Mac password whenever an updated, re-signed app opens that item, which for an app that is not notarized is
  every update. Since 1.8.1 FBRX keeps the vault key in `keychain.key` (mode 0600) in the data folder and starts
  Chromium with its mock keychain, so nothing asks for a password. A key that 1.8.0 or earlier left in the Keychain
  is read once, only when the person presses **Bring them over** (`vault.importMoved`, reserved for the person at
  the computer): FBRX asks the `security` tool for the "FBRX OS Safe Storage" item (macOS may ask for the Mac
  password then), decrypts the old wrapping itself (Chromium's OSCrypt format) and re-protects the key with the
  key file. **Start over** (`vault.reset`) deletes every credential and restarts.
* **Linux keeps the key in the desktop's keyring** (GNOME Keyring or KWallet, through the secret service), or in a
  key file (mode 0600) on a computer without one. FBRX notes which keyring it used (`keyring.json`, never copied to
  another computer), so a start outside the desktop session (by another app, a terminal or a remote session, which
  leaves out the desktop's name) still reaches it. When it cannot (no session bus to reach it by), the vault stays
  locked and says why instead of asking for the recovery passphrase: quit FBRX OS and open it from the desktop.
  Unlocking with the recovery passphrase meanwhile leaves the key in the keyring for the next start. A key a start
  without a keyring saved in the key file is opened from it and moved into the keyring.
* **Ask for the password at every start** (`vault.passwordOnStart`): the data key is then kept only under the
  vault passphrase and the computer-bound copy is deleted, so the vault stays locked after every start until the
  passphrase is entered (FBRX asks when it opens). Services that need credentials wait for the unlock instead of
  failing.
* The model never sees secret values. Connectors and plugins reference secrets by name; the redactor removes any
  secret value, and every password in the password keeper, from tool output, logs and the conversation.
* **The password keeper** (Vault → Passwords) seals each sign-in whole (site and username too) with the vault key,
  bound to the sign-in's id. Its methods are for the person at the computer only, never the Local API or a remote
  command. FBRX Browser's sign-in helper runs in each page's main frame in an isolated world the page cannot reach,
  fills in only on the person's pick, only into visible boxes, and only on a page of one of the sign-in's sites (the
  core checks the address; an `https` sign-in is never offered on `http`). See [VAULT.md](VAULT.md).
* Organization credentials are created in the console, encrypted at rest with the control plane's master key,
  delivered over the authenticated device channel and stored as read-only managed secrets.
* Snapshots contain the vault key encrypted under the snapshot passphrase — protect snapshot files and passphrases
  like the credentials they contain.

## Emergency stop and the FBRX/1 console

* The **emergency stop** (`ai.hardStop`) may be pressed from anywhere, including by an AI app over the Local API, so
  that anything can pull the brake. It cancels agent runs, denies pending approvals, stops the local model and is
  recorded in the audit log. While it is on, the agent, `aicoord.consult` and tool calls from any origin other than
  the person at the computer are refused. **Resuming** (`ai.resume`) is reserved for the person at the computer.
* **FBRX/1** (`cli.exec`, `cli.complete`) is reserved for the person at the computer. It calls the same core methods
  as the app (so policy, locks, validation and audit all apply) and validates configuration commits against the
  settings schema and the organization's locked paths before applying them.

## Copy & migrate

* `migrate.plan`, `migrate.start` and `migrate.cancel` are reserved for the person at the computer. Robocopy and rsync
  run from argument lists without a shell; folder paths with quotes or line breaks are refused.
* Guard rails: no mirroring onto a drive root, a system folder or a home folder; no copying a folder into itself; no
  moving a whole drive or a home folder away. Mirror and move ask for confirmation in the app, and Preview runs the
  same command in list-only mode. Every start and finish is in the audit log.

## Code lab, clipboard and side-panel AI

* **Code lab files** live in the `codelab` folder of the data directory; names are limited to simple file names with
  a known code extension (no paths), 512 KB each. Every `codelab.*` method is reserved for the person at the
  computer.
* **JavaScript** runs in a hidden, throwaway browser window on its own in-memory session: every network request is
  cancelled, WebRTC is limited to a proxy that doesn't exist, there is no Node.js, no preload bridge, no permissions,
  no downloads, no navigation and no pop-ups, and the page is `about:blank`. The window is destroyed when the program
  ends or after ten seconds (an endless loop is cut off). Output is capped.
* **PowerShell and batch** files never run on the computer itself: *Run in Sandbox* starts Windows Sandbox with
  networking off, the code folder mapped **read-only**, and the file started inside it. Closing the sandbox discards
  everything. Each run is in the audit log. Other languages are not run by FBRX at all.
* **Clipboard history** is off by default (an organization can lock `clipboard.history`). When on, the desktop app
  checks the clipboard once a second and keeps the last 50 copies of text and pictures (up to 12 pictures) **in
  memory only**: never written to disk,
  never synced or backed up, cleared when FBRX quits or the switch is turned off. Copies marked by password managers
  (`ExcludeClipboardContentFromMonitorProcessing`, `CanIncludeInClipboardHistory`, `org.nspasteboard.ConcealedType`
  and similar) are skipped. The **Ctrl+Alt+Z** window shows the same in-memory list. Picking a copy puts it on the
  clipboard and, with *Paste right away* on, presses Ctrl+V once in the app that had the focus: on Windows through a
  small hidden PowerShell helper (`SendKeys`) started when the history first opens, on Linux through `xdotool` if
  installed; macOS only copies (pressing keys there would need an accessibility permission). Nothing else is typed.
* **Side-panel answers** (`ai.quick`: the code lab, Event Viewer, Task Manager and *What if?*) use the default model
  with **no tools**, so they can explain but never act. Known vault secrets are masked in the code, log lines or
  process details before they are sent, the emergency stop refuses them, and they are reserved for the person at
  the computer.

## Voice and the agent's thinking

* **Speech to text** runs on the computer with Whisper (transformers.js and ONNX Runtime in WebAssembly, in a Web
  Worker of the app window). The worker is set never to fetch models itself (`allowRemoteModels` off, no browser
  cache): it reads them from FBRX's private `fbrx-voice:` scheme, which serves only the ONNX Runtime files bundled
  with the app and the files of an installed speech model, with path traversal refused. Recordings stay in memory and
  are dropped once written down; nothing is saved or sent anywhere.
* **Speech models** are downloaded only when the person at the computer asks (`voice.install`, `voice.remove` and
  `voice.cancel` are reserved for them; `voice.models` is read-only) and only while internet access is allowed by
  policy. They come from the named Whisper repositories on Hugging Face over HTTPS into the `voice` folder of the data
  directory, are written to `.part` files first and marked complete only when every file arrived.
  `FBRX_VOICE_MODEL_BASE` points downloads at an internal mirror instead.
* **The microphone** is the only device permission the app window may get, and only for audio from FBRX's own page
  (camera, screen capture, geolocation, MIDI and the rest are refused for every page). macOS asks once, with the
  reason shown in the system prompt; the signed app carries the `audio-input` entitlement. The content security
  policy allows WebAssembly compilation (`wasm-unsafe-eval`) and the `fbrx-voice:` scheme, and nothing else new.
* **Spoken replies** use the voices installed on the operating system, or the **natural voices**: the Kokoro-82M
  model (Apache-2.0) and its voice files, downloaded on request from `onnx-community/Kokoro-82M-v1.0-ONNX` like the
  speech models and run in a second worker. Text becomes phonemes with a bundled copy of the CMU Pronouncing
  Dictionary and HeadTTS's letter-to-sound rules (MIT); no GPL phonemizer (eSpeak) is included. A system voice the
  list marks *online* belongs to a speech service that receives the text it reads. See
  [THIRD_PARTY.md](THIRD_PARTY.md).
* The speech workers use several processor threads, which needs `SharedArrayBuffer`: the app enables it with
  Chromium's `SharedArrayBuffer` feature switch. Its windows only show FBRX's own pages (the code lab's JavaScript
  runner is a separate, network-blocked window), so the cross-site timing concern behind cross-origin isolation does
  not arise.
* **Thinking** that a model shares (Claude's summarized thinking, `reasoning_content` from llama.cpp or vLLM,
  OpenRouter's `reasoning`, Ollama's `thinking`, or a leading `<think>` block) is stored with the message and shown
  to the person, but never added to the conversation as text. (Claude's own signed thinking blocks go back to Claude
  unchanged, as its API requires; they never go to another model.) Thinking can be hidden in Settings →
  Agent (`ai.showThinking`). The work budget's step limit is part of the policy (`ai.maxStepsPerRun`), so an
  organization can fix it; the answer length and context sizes are ordinary settings an organization can lock.

## The AI's memory and personal details

The agent's memory (Settings → Memory) lives in FBRX's database on the computer and
is never synced or sent anywhere. A backup made for FBRX Command leaves it out (and vacuums the copy so nothing of it
remains in free pages); a backup the person makes, encrypted with their passphrase, keeps it, so moving to a new
computer keeps it too.

* **Never stored**: national ID / Social Security, driver's license, passport and tax ID numbers, bank account,
  routing and IBAN numbers, full payment card numbers (13–19 digits passing the Luhn check) and security codes, and
  passwords, PINs and security answers. They are found by shape and nearby words and
  removed before a fact is saved, whether the person, the agent or the learning step wrote it; the short-term summary
  of recent chats is scrubbed the same way.
* **Private kinds** (addresses, location, email and phone, birthday, cards by last four digits) are stored only when
  the person allows that kind, and are sent only to providers marked local. With a cloud provider the agent gets
  general facts or nothing (the person's choice), never private facts and never the last 24 hours.
* **Online tools**: when a tool goes online (network risk, an AI Toolkit action that reaches the network, a connector, or
  a call with URLs), the guardian blocks any identity or money number in its input as **critical** (refused, never
  sent), and a remembered private value in its input as a **warning** that needs approval.
* Memory is off on student and child computers. Adding, changing and forgetting memories is for the person at the
  computer (not the Local API or FBRX Command).

## Folders the AI may use

`filesystem.allowedRoots` is edited from Governance on the computer (local policy only: a managed policy cannot be
changed there). System folders and FBRX's data folder are refused. The agent's `files.request_access` tool only asks;
the folder is added when the person picks it in the window, and the request lapses after the approval timeout.

## Single sign-on to FBRX Command

* Standard OpenID Connect authorization code flow with **PKCE**, `state` and `nonce`; nothing about the sign-in
  travels in the browser except a one-time code (one use, one minute) that the console trades for its session.
* The ID token's signature is checked against the provider's published keys, along with its issuer, audience
  (the organization's own client ID) and expiry. Google sign-ins must have a verified address from the
  organization's Workspace (`hd`); Microsoft connections are pinned to one Entra directory (never `common`).
* The email domain must be one the connection lists. A connection signs people only into **its own organization**,
  never the platform operator or anyone in another organization, so an organization's identity provider cannot be
  used to reach someone else's.
* Client secrets are encrypted at rest with the master key and never returned by the API. Only owners (and the
  platform operator) can add or change connections, and every change, sign-in and refusal is in the audit log.
* *Require single sign-on* turns off passwords for everyone in the organization except owners, who keep password +
  TOTP as the way back in. Accounts created for single sign-on have no password at all.

## FBRX Command with its own certificate

FBRX Command installed on a home or school computer (`Install FBRX Command`, network mode) has no domain name, so no
public authority can vouch for its HTTPS certificate. It makes its own (ECDSA P-256, kept in `data/tls/`, the same
across updates) and computers **pin** it:

* A computer only joins an `https://` address whose certificate is publicly trusted, or whose SHA-256 fingerprint it
  was given: in a provisioning file, Mac profile or Windows script from FBRX Command, in a license key that joins the
  tenant, or by the person comparing what FBRX shows with **Deploy & enroll**. Without one, joining stops with
  "uses its own certificate"; with a different one, nothing is sent.
* After joining, every request and the live connection to FBRX Command go over a TLS socket that checks the
  fingerprint at `secureConnect`, **before** the device credential is written. A replaced certificate stops the
  connection (the computer reports it rather than trusting the new one).
* Plain `http://` is accepted only for FBRX Command on the same computer (`localhost`). The console on FBRX Command's
  own computer is on `http://127.0.0.1:<port + 1>`, bound to the loopback interface only.
* The Windows script FBRX Command generates pins the same fingerprint when it downloads the installer from FBRX
  Command. When the current release comes from FBRX's downloads instead (nothing as new uploaded to FBRX Command), it
  downloads over ordinary HTTPS from there.

## Network environments (UniFi)

* The UniFi API key is stored in the vault as an internal secret (`fbrx.netenv.<id>`): never listed, never readable by
  the agent, the Local API or remote commands, and redacted from tool output.
* Consoles with a self-signed certificate are trusted by SHA-256 fingerprint after the person compares it. Every later
  connection uses a TLS socket that checks the fingerprint at `secureConnect`, **before** the request (and its key) is
  written; a different certificate stops the connection and marks the environment with an error.
* Only Endpoint Ultra can use environments (checked in the core, not just the UI). Reading is a `read` tool; restarting a
  device is `execute` and making guest codes `write`, so they go through policy and approvals. Saving, removing,
  restarting and making codes from the API are reserved for the person at the computer.

## Antivirus and FBRX Shield

* FBRX reads other antivirus products' state (Windows Security Center, or their files on a Mac or Linux) and only runs
  command-line scanners it knows, with fixed arguments; it never changes another product's settings.
* Quarantine moves a file into FBRX's data folder encrypted with AES-256-CTR under a random key per file (kept in
  FBRX's database), so it cannot run; restoring checks it against its SHA-256 before trusting it.
* FBRX Shield never scans FBRX's own data folder. Choosing the antivirus, starting scans and acting on findings are
  reserved for the person at the computer (not the Local API, remote commands or mesh peers); the agent can read and
  scan (report only), and quarantining is a `write` tool that goes through approvals.
* The threat feed is fetched over HTTPS under the network policy; an abuse.ch key, if needed, is a vault secret.
* FBRX Shield checks downloads and scans on demand; it does not block programs as they start, and it does not replace
  Microsoft Defender on Windows. See [SHIELD.md](SHIELD.md).

## Calendar

* Outlook / Microsoft 365 sign-in is authorization code with PKCE in the person's own browser, back to a one-time
  loopback listener (127.0.0.1 and ::1 only, one request with the expected `state`, closed after use or 10 minutes).
  FBRX never handles the password.
* The refresh token, and a calendar link (which is itself a credential), are internal vault secrets
  (`fbrx.calendar.<id>`); access tokens live only in memory. The agent, plugins, the Local API and remote commands
  cannot read them.
* Reading is a `read` tool; adding an event is `write` and goes through policy and approvals; it never invites
  anyone. Plugins need the `calendar` permission and get no meeting links or organizers. Event titles are marked
  private for presenter-safe mode.
* Adding, removing, signing in, deleting events and reading events through the API are reserved for the person at
  the computer. See [CALENDAR.md](CALENDAR.md).

## Presenter-safe mode

While it is on, the core drops desktop notifications (an `error` one becomes a content-free "needs your attention"),
the renderer suppresses toasts and blurs elements marked private, the clipboard history window masks entries, and the
Bruce the Goose stays hidden. It hides things from an audience; it is not access control.

## Help desk

* Tickets go from a computer to FBRX Command over its device credential and are stored per organization. A computer can
  read its own tickets; only computers an admin marked as **receivers** can read the queue or change status and
  priority (enforced by FBRX Command). Admins need `helpdesk.read` / `helpdesk.manage`.
* The optional computer summary holds the device name, OS, app version, uptime, CPU and memory use, free space, IP,
  gateway and DNS, and failing FBRX services; no files, chats or credentials. People can untick it.
* Creating, replying to and updating tickets are reserved for the person at the computer; the agent's
  `helpdesk.send_ticket` is a `write` tool that waits for approval. A computer can open at most 20 tickets an hour.

## Student computers (FBRX OS Education)

* The audience comes from FBRX Command (token, group or device). A computer may ask to be a student computer when it
  enrolls, never a staff one; student settings (easter eggs, mesh, local API, AI provider and prompt) are locked.
* On student computers the agent gets no tools, and the tool gate refuses every tool call with origin `agent`, so a
  model cannot reach tools by naming one.
* Safety concerns (self-harm, being hurt) are recognized locally. The student gets a caring answer with 911, 988 and the
  Childhelp hotline; FBRX Command gets a `Student safety` device alert with the computer name and the category only.
  The message is not transmitted. Alerts queue while offline and are delivered on reconnect.

## Audit and tamper evidence

Every tool decision, approval, configuration change, vault access, plugin event, backup and remote command is
written to a hash-chained audit log on the device; the chain head travels with each heartbeat, so tampering is
visible centrally. The control plane keeps its own hash-chained log of every admin action. Audit entries can be
streamed to a SIEM via webhook connectors (device) and webhooks (control plane).

## Licensing integrity

Licenses are Ed25519-signed by your control plane's private key; the public key is compiled into your desktop
builds. A customer running their own control plane cannot mint licenses your builds accept.

A license that joins its FBRX Command tenant carries that tenant's address and an enrollment token inside the signed
payload, so treat such keys like enrollment tokens: the token is limited to one use per seat and expires with the
license, and revoking the token in **Deploy & enroll** stops new joins without touching computers already enrolled.
Joining happens only after the key verifies, only once per license, never while the computer already belongs to a
tenant, and a deliberate *Disconnect* is respected.

## Supply chain and updates

* Desktop builds are code-signed (and notarized on macOS) when they are released, on Windows with a trusted signing
  service or a certificate. A **signed** Windows copy installs an update only when Windows reports a valid
  Authenticode signature from the same publisher (subject CN) as itself; an unsigned copy (built from source) relies on
  the SHA-512 in the authenticated feed, as before, and accepts the first signed update.
* Update feeds are served per device by your control plane over authenticated HTTPS; files carry SHA-512 checksums
  verified by electron-updater.
* **Electron's fuses** are switched when the app is packaged:
  `NODE_OPTIONS` and `--inspect`-style arguments are ignored, so nothing can inject code into FBRX or attach a
  debugger by starting it differently; the app's code loads only from `app.asar`, checked at start against the hash
  built into the executable (Windows and macOS); cookies are encrypted with the system keychain. Node mode
  (`ELECTRON_RUN_AS_NODE`) stays available because the plugin worker and the MCP bridge for other AI apps run that way.
* **Dependencies** are checked with `npm audit` before each release; known issues in shipped packages are fixed by
  updating them (2.2.0: the MCP SDK, nodemailer 10, systeminformation, zod, fastify and others). Electron follows its
  newest patch release.
* **FBRX Server updates itself only when asked.** `sudo fbrx-server update check` reads the same `release.json`
  (its `server` entry) and downloads the bundle only from a GitHub release (any host only when the server's
  administrator names another release list), refuses it unless it matches the SHA-256 in the list or the `.sha256`
  published next to it, and unpacks it without changing what runs. `update commit` (root) keeps the running version
  aside, runs the new version's installer, and goes back by itself when the console does not answer afterwards.
* **New versions offered from the repository.** The desktop app reads `release.json` from the public FBRX repository
  (`raw.githubusercontent.com/samfoxhuntress/FBRX/HEAD/release.json`) a minute and a half after it starts and every
  six hours, only while internet access is allowed and **Check for new versions automatically** is on. A newer
  version raises one alert; nothing is installed unless the person chooses **Update now** (`release.install`,
  reserved for them). That downloads the zip named in the manifest (only from github.com or codeload.github.com),
  checks it holds that version, copies it over the folder FBRX was installed from (recorded by the setup wizard in
  `install-source.json`; `.fbrx-keys`, `.fbrx-setup`, `node_modules` and `.git` are never touched) and opens the
  setup wizard there in its own window, which builds, installs and reopens the app as a manual update would.
  `FBRX_RELEASE_MANIFEST` points the check at another manifest (an internal mirror, or tests). With **Install new
  versions by itself** (or an organization's *Install automatically*) the same steps run without asking, once per
  version, only when the computer has been idle for five minutes, nobody is presenting and the agent is idle. FBRX
  Command's **Update now** (`update.install`, a privileged command) does the same from the repository, or installs the
  release Command serves.
* Plugin packages pushed from the console are verified against their SHA-256 before installation.
* The local runtime downloads llama.cpp from the official `ggml-org/llama.cpp` GitHub releases and models with
  SHA-256 verification where the catalog lists a checksum.

## Operational recommendations

1. Enable MFA for every console user; use API keys with the narrowest role for automation.
2. Keep `FBRX_CP_MASTER_KEY`, `FBRX_CP_JWT_SECRET` and `FBRX_LICENSE_PRIVATE_KEY` in a secrets manager and back up
   the control plane data directory.
3. Push `FBRX_BACKUP_PASSPHRASE` as a tenant credential and enable scheduled backups.
4. Set a recovery passphrase on every workstation (or rely on organization snapshots).
5. Start new policies in `audit` mode, review **Alerts & events**, then switch to `enforce`.
6. Restrict cloud AI providers by policy where data residency requires it; the local runtime keeps everything on
   the device.

## Reporting a vulnerability

Send details to your security contact (set this before distributing builds) rather than opening a public issue.
