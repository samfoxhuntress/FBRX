# Mesh and FBRX Mobile

The mesh links one person's devices: this computer, their other FBRX OS computers and their phone. It is off until
you turn it on in **Mesh & phone**; then FBRX listens on port 47800 (configurable) on the local network.

## What paired devices can do

Each device gets its own permissions on *this* computer, changeable at any time and effective immediately:

| Permission | Phones (default) | Computers (default) |
| --- | :-: | :-: |
| See how it is doing (health, performance, services) | ✔ | ✔ |
| Messages (to this computer alone or to everyone) and notifications | ✔ | ✔ |
| Ask this computer's agent | ✔ | |
| Approve or deny waiting actions | ✔ | |
| Tasks and notes | ✔ | |
| Receive alerts | ✔ | |
| Lock and sleep | | |
| Borrow its AI (Mesh Assist, below) | — | ✔ |
| Controller (Mesh Assist, below) | — | |
| Remote screen, and without asking ([below](#remote-screen-seeing-and-using-your-other-computers)) | — | |
| Network protection (a gate's FBRX MiniDome, below) | | |
| Sync (FBRX Sync, below) | — | |

Each device card offers one choice, **What it may do here**: *The usual* (the defaults above), *Full trust* (everything
but the special permissions), *Messages only* or *Paused* (stays paired, can do nothing). **Choose one by one**
opens every permission, each with an (i) that explains it; **Network protection**, **Controller** and **Remote screen**
(with or without asking) are special and never part of a preset, and neither is **Sync**, which a computer's card also
offers as *Turn on Sync*. *Message*
(opens the conversation with it in **Messages**, see [MESSAGES.md](MESSAGES.md)),
*Ask its agent* and *How is it doing?* are on the card; *Send a ping*, *Find my
phone*, *Lock it*, *Put it to sleep* and *Remove* are under **More**.

Requests from another *computer* follow **When another computer asks this computer's agent**: ask me first (an
approval appears here), allow, or never; a device can never approve its own request. Phones you pair are yours, so
their requests skip that first question (turn off *Ask the agent* for a phone to stop them). Either way the agent runs
under this computer's policy: each risky tool call still waits for an approval.

**FBRX Mobile** is a small web app the computer serves to paired phones at `http://<computer>:47800/m/`. Add it to
the home screen. It shows status, alerts, tasks, messages and waiting approvals, lets you ask the agent, and can
make the phone ring (*Find my phone*). It refreshes while open; phones are not woken in the background.

When the computer runs **Endpoint Essentials**, FBRX Mobile is as simple as the computer: **Home** is the split-flap
board (a greeting, the date, whether the AI is ready) and a few notes from FBRX: tips and tricks (each can be
dismissed), **AI models** (the models on the computer, and *Use* to switch to one, for a phone that may ask the AI)
and what Pro and Ultra add. Its tabs are Home, Ask, AI (and Approve when something waits). The notes are the
same ones as on the computer's Home (`packages/shared/src/essentials-home.ts`).

## Remote screen: seeing and using your other computers

**Screen** on a paired computer (Mesh) shows its screen here, and with **Use it** this computer's mouse and keyboard
work over there; **Only see it** shows the screen alone. It works from Pro, between computers, and only once the
computer being seen allows it, in its own Mesh permissions for this one:

* **Remote screen**: this computer may ask. The person over there gets a question each time (*Allow control*, *View
  only* or *No*; no answer within a minute is a no), so control can be narrowed to view only.
* **Remote screen without asking** (with Remote screen): for your own computers and servers when nobody is at them.
  It starts at once.

Either way, a red bar stays at the top of the screen being seen, with **Stop**, for as long as it lasts, and that
computer's audit log keeps every session: who, how long, and whether the mouse and keyboard were used. Leaving the
Screen page ends it, and so does a viewer that stops asking for pictures. The AI never starts or uses a remote screen.

Pictures go only when the viewer asks for one (a few a second, smaller ones on a slow link; *Faster* asks for smaller
ones); they travel over Mesh like everything else, sealed so only the two computers can read them. With two or more
screens over there, pick one. Click the picture to type there; paste sends the text on this computer's clipboard.

What each system needs for this:

* **Windows**: nothing. Windows does not let any app use the sign-in screen or a window running as administrator
  (UAC) from outside, so those stay view only.
* **macOS**: Screen Recording for FBRX (to be seen) and Accessibility (to be used), in System Settings → Privacy &
  Security.
* **Linux**: an Xorg session; using it needs `xdotool` (`sudo apt install xdotool`). Wayland lets no app see or use the
  screen without asking each time, so a Wayland session cannot be seen yet.

### Remote desktop on Linux computers and servers

Remote screen shows the desktop of the person at a computer. A Linux server usually has nobody at it, and often no
desktop at all; for those, **Settings → Remote desktop** (Linux, Pro and up) sets up the system's own remote desktop
(xrdp), so any remote desktop (RDP) app on another computer can sign in with an account on this one, FBRX directory
accounts included. **Set up remote desktop** installs xrdp with the system's package manager (apt, dnf or zypper), and
a light desktop (Xfce) where the computer has none, then starts it. Where a firewall is on (ufw or firewalld) it lets
in only the local networks the computer is on. The system asks for an administrator's password; it can take a few
minutes. The page then shows the address to connect to (port 3389), and **Turn off** stops it and takes the firewall
rules away again (xrdp stays installed). Signing in as the person already signed in at the computer can show a black
screen on some desktops: sign out there first, or use another account. Each set-up and turning off is in the audit
log.

On a server where FBRX runs as root, an FBRX Command administrator can set it up from the computer's page, and gets a
connection file for their remote desktop app ([ADMIN_CONSOLE.md](ADMIN_CONSOLE.md#remote-desktop-on-linux-servers)).
Windows has its own Remote Desktop, and a Mac its Screen Sharing.

## FBRX Sync: the same projects, tasks, notes and calendar on your computers

FBRX Sync keeps your **projects, tasks, notes, snippets and FBRX calendar events** the same on two of your computers.
It goes straight from one computer to the other over the mesh, every request and reply sealed for that one computer
(below), so **no FBRX server ever holds or sees any of it**: FBRX only provides the way for your computers to do it.
And it happens only when you ask: nothing syncs in the background.

1. Pair the two computers (*Add a device*, below), on the same network or any network where they can reach each other.
2. On **both** computers, the other one's card: **Turn on Sync** (or *Choose one by one → Sync*). Each computer decides
   for itself; until both have, *Sync now* says which one still has to.
3. **Sync now** on either computer's card. Both end up with everything either had; the card says when they last
   synced and what moved (*3 here, 2 there*), on both computers.

How it decides:

* **Newer wins.** Every item carries the time it last changed, and the newer copy goes to the other computer (so both
  computers' clocks should be right).
* **Deleting** an item deletes it on the other computer at the next sync, unless it was changed there after you
  deleted it: then it comes back. Deleting a project keeps what was in it, in no project, on both.
* **Changed on both** since the two last synced: the newer one wins, and a note or snippet keeps the other version
  beside it as *(copy from …)*, so no writing is lost.
* With three computers, sync each pair you use; deletions and edits pass along through whichever computer has them.

What does not sync (yet): chats, memory and skills, settings, Vault passwords, and calendars from other services
(Outlook / Microsoft 365, calendar links), which every computer reads from the service itself. Sync is for your own
computers: phones see the computer's tasks and notes instead, and a computer your organization introduced syncs only
when the organization allows it.

## Mesh Assist: computers lending each other their AI

When the agent on one computer runs out of room, another computer on the mesh finishes the job, and the two can talk
it through. It also lets one computer (typically a server) hand work out to the others.

**When help is brought in** (each one a setting under **Mesh & phone → Share AI → Fine-tune**; *Sharing* sets asking and lending together):

* **Out of steps.** The agent reached its step limit for a task: the task, a digest of what was done so far and what
  is left go to a helper, whose answer finishes the reply (marked as coming from that computer).
* **The AI provider stopped answering.** Out of credits, over a quota or rate limit, a billing problem, an outage or a
  network failure: the same handover, instead of an error.
* **The agent asks.** Mid-task, the agent can look at who could help (`mesh.helpers`) and consult another computer's
  agent (`mesh.consult`), with follow-up questions in the same conversation on the helper. The question leaves this
  computer, so in an offline chat the agent asks to put the chat online first.
* **A person or a controller sends work** to the best helper, to every computer, or to one, with a priority.

**Who helps.** The asking computer asks each paired computer what it can do right now (its AI and model, whether it
runs locally, how busy it is, its processor load and the roles it announces) and picks the best one: one that helps
right away before one that asks its person, a ready AI, a free slot, a light load.

**The settings, on both sides:**

| Setting | Default | |
| --- | --- | --- |
| Bring another computer's AI in | Ask me first | Off, ask the person here first (an approval), or automatically. |
| When the agent runs out of steps / when the AI provider stops answering / the agent may consult | On | Which of the above may bring help in. |
| Priority of this computer's requests | Normal | Background, normal, high (urgent is for controllers). |
| Lend the agent to other computers | Ask me first | Off, ask the person here first, or automatically. |
| While helping, the agent here may | Look things up | Think and answer only, read-only tools, or anything its policy allows. |
| Help at the same time / steps per request | 1 / 12 | The rest waits in a queue, highest priority first. |
| Urgent work from a controller may stop lower-priority help | On | The stopped help is told why. |
| This computer's own requests go first | On | The AI on this computer answers one request at a time: your own start before help for other computers (Mesh Assist, a lent model). Help that already started finishes first. |

The **Help with AI** permission decides which paired computers may ask at all (on by default between computers, never
for phones).

**Priorities and controllers.** Requests are background, normal, high or urgent; a helper runs the most urgent first.
A **controller** is a computer you trust to hand out work: give it the **Controller** permission on each computer
that should obey it. A controller's requests (when FBRX runs as administrator there, or, on FBRX Server, when its
console's administrators made it a controller) run without the helper's person being asked, may be urgent, and may
stop lower-priority help that is running. Without the Controller permission a computer treats it like any other.

**One server, many people: the work queue.** Point the computers of a school, business or home at one FBRX Server (on
site, or in the cloud) and its agent takes their requests one after another: as many at once as its Mesh Assist
settings allow, the rest waiting their turn, most important first, then first come. Each request carries the computer
it came from (proven by the mesh pairing) and the person who asked, as that computer tells it: the name and email of
the FBRX account signed in there, and the system user. A computer sees its place in line (*3rd in line*) and who
stopped a request.

On the server, *Mesh & AI*:

* **Work queue:** what runs and what waits, with who asked and what. Operators run a request next, change its
  priority, or cancel it (running or waiting, whoever asked); administrators pause the queue, so what runs finishes and
  nothing new starts.
* **Log** (administrators): every request, kept 180 days, with the computer, the person, the priority, how it ended, who
  cancelled it and how long it took, tallied by person and by computer; filter by either, by status or by words, and
  export it as CSV. What was asked is kept; the answer stays in the server's conversation, and the log notes only its
  length. Each computer keeps the same log of what it asked (*Help asked from here*).

The queue, the log and its controls are for the people who run the computer (its console, or someone at it), never for
its agent, plugins or the Local API. A restart cuts off what was waiting or running: the log says so, and the computer
that asked sees it failed.

**What never changes:**

* Help runs under the **helping** computer's policy and Guardian: every risky tool call there still needs its usual
  approval, and the helper works with its own files, not the asker's.
* Help is never passed along twice: a helper cannot bring a third computer in.
* Everything is in both computers' audit logs (`assist.*`, `run.handoff`), and either side can stop a request.
* Requests travel over the same sealed, authenticated mesh connection as everything else.

## Think with your FBRX Server's AI

Mesh Assist hands a task to another computer's agent. A paired computer can also lend just its **AI model**: the agent
here keeps working here (its tools, files, memory, approvals and audit log stay on this computer) and only the thinking
happens there. A laptop that runs a small model, or none, gets the answers of your FBRX Server's big one.

* **On this computer:** *AI models → Your other computers' AI* lists the paired computers that would lend the AI they
  run themselves; **Use for chats** makes one your default (it is an AI provider like any other, so it can also be
  chosen per chat, or set up by hand with type *mesh*). Each answer in a chat shows the model, the computer, and how
  long it took, so you can compare it with the AI on this computer.
* **On the server:** the same setting lends it as Mesh Assist (*Lend the agent to other computers*, or *Mesh & AI* in
  the server console) and the same **Help with AI** permission. With *Ask me first*, its person is asked once per
  computer (until FBRX restarts there); a "no" holds for ten minutes.
* **Only an AI it runs itself.** A computer whose AI is a cloud provider does not lend it, so a conversation never
  leaves your computers this way. The server's own *Thinking* setting decides whether its model thinks first.
* **How it travels:** the conversation goes to the server over the sealed mesh connection (up to 1 MiB a request, so
  about 160,000 characters of conversation; pictures stay here), and the answer streams back as the model writes it.
  Stopping the answer here stops the model there. From away, connect [FBRX VPN](VPN.md) first: the server is reached at
  its address at home.

## Chat on your FBRX Server

Lending a model keeps the agent here. A chat can also run **entirely** on your FBRX Server: the server's agent does the
work, with its AI, its tools and its memory, and FBRX OS shows it in your chat here as it happens. Only an FBRX Server
offers this (with its AI role); other computers lend their model instead.

* **On the server:** give this computer **Ask this computer's agent**, and **Approve or deny waiting actions** if its
  person may answer the agent's questions from here (in the server's console: *Mesh & AI → Computers on the mesh*).
* **On this computer:** *Settings → Agent → Where your chats run* makes the server where new chats start, and each new
  chat can be set under its message box (*On this computer* or *On* the server). See
  [COMMAND_CENTER.md](COMMAND_CENTER.md#chat-on-your-fbrx-server).
* **How it travels:** each message goes to the server over the sealed mesh connection (text only, up to 32,000
  characters: attached files stay here), and what the agent does streams back as it does it. Stopping it here stops it
  there; a server that stops answering for a while ends the answer here with a note.
* **Whose chats:** each chat on the server belongs to the computer that started it. Only that computer carries it on,
  and the server's console neither lists nor opens it. The server's audit log records each chat started, and its
  agent's actions are logged there as any other.

## Prefer Mesh

A fast lane for traffic between FBRX computers, so their AI helping each other does not wait behind a backup or a
download. Turn it on in **Mesh & phone → Network** (on an FBRX Server: *Mesh & AI → Network*).

* **Mesh networks first.** List the networks the computers should reach each other through, in order (a VLAN for AI
  and servers, say). Computers tell each other their addresses when they say hello, and each one picks the other's
  address inside a mesh network; if it does not answer, the usual address is used and the mesh address is tried again
  five minutes later.
* **TCP, kept open.** Mesh calls go over TCP connections that are kept alive and send at once (no delay), so a
  conversation between two computers does not start a new handshake each time.
* **Marked for priority.** Mesh traffic (TCP port 47800) is marked with a DSCP class: AF41 by default (interactive,
  below voice calls; EF and CS5 sit higher, CS0 turns the priority off). Switches that trust DSCP, and FBRX Gate, put it
  in a faster queue. Marking is set up on Linux with an nftables table (`inet fbrx_mesh`, as root) and on Windows with
  a QoS policy (after an administrator prompt); macOS does not mark.
* **Jumbo frames.** If the mesh networks run at MTU 9000, say so: the page checks each computer's mesh interface and
  the test sends a 9000-byte packet that may not be split, to see whether every switch on the way takes it.
* **Test the paths.** *Test* shows, for each paired computer, which address it is reached on, whether that is a mesh
  address, the round trip, and the jumbo-frame result.

FBRX Gate does the network's side: it marks mesh traffic it routes (and everything from a mesh VLAN), shapes the
internet line with a priority lane, and offers jumbo frames on the mesh VLAN. See [GATE.md](GATE.md#traffic-priority-and-prefer-mesh).

## Network protection: FBRX MiniDome and FBRX Shield

A gate's **FBRX MiniDome** ([MINIDOME.md](MINIDOME.md)) watches the network. With **Network protection** allowed for the
gate's server, this computer gets an alert when MiniDome saw something coming from it (a known-bad domain, a DNS
tunnel, …), and MiniDome may see how this computer is protected (its antivirus and threats found). It is off until you
allow it, per paired server.

## Pairing

1. **Mesh & phone → Add a device → Show a code on this computer** shows a QR code and a 20-character one-time code (100 bits), valid for five
   minutes.
2. A phone scans the QR code (it contains the computer's address, the code and the computer's key fingerprint), with
   the camera (FBRX Mobile opens in the browser) or with **Scan the code** in the FBRX app;
   another computer uses **Add a device → Enter a code from another computer** (or **Join** beside it under *FBRX
   computers nearby*) and types the code.
3. The joining device creates its own X25519 key pair and sends its public key with
   `HMAC-SHA512(code, "fbrx-pair-v1" | its key | the computer's key)`. The computer checks it, stores the device and
   answers with its own HMAC over both keys and the new device id, which the joining device checks before trusting
   the computer. Both sides have proved they know the code, so a device in the middle cannot substitute its keys.
4. The code is used once. Five wrong attempts end the pairing session (and notify you); pairing requests are also
   rate-limited per address.

Compare the fingerprints shown on both screens if you want to be certain.

## Every request

Requests between paired devices are JSON sealed with NaCl `box` (X25519 + XSalsa20-Poly1305) using the sender's
secret key and the recipient's public key, so each request is both encrypted and authenticated. Each carries a
random id and a timestamp; the receiver refuses requests older or newer than two minutes and any id it has already
seen. Replies are sealed the same way and tied to the request id. Removing a device deletes its key; its next request
is refused.

The computer's secret key lives in the credential vault (encrypted under the OS keychain). The phone's key lives in
the phone's browser storage for the FBRX Mobile page.

## Limits to know about

* **Local network only.** The mesh is meant for your home or office network. To reach your devices from elsewhere,
  connect with **FBRX VPN** to your FBRX Gate ([VPN.md](VPN.md)) rather than forwarding the port: the mesh then works
  through the tunnel, your FBRX Server's AI included.
* **The phone app arrives over plain HTTP.** Requests are end-to-end encrypted, but the web page itself is served
  unencrypted by your computer, so someone actively attacking your local network at the moment you open FBRX
  Mobile could tamper with the page. Pair and use the phone app on networks you trust. (A future native app removes
  this.)
* **Windows Firewall** asks once whether FBRX OS may accept connections; allow it on *private* networks only.
* Clocks must be within two minutes of each other.

## Organizations

**An organization's computers mesh by themselves.** Every computer enrolled in FBRX Command reports its mesh key,
port, addresses and server roles in its heartbeat. FBRX Command hands each computer a roster of the organization's
other computers, and because it vouches for their keys over the enrolled connection, they trust each other without
pairing codes. FBRX Mesh turns itself on at each computer (unless a profile locks `mesh.enabled` off). The roster
comes again whenever a computer joins, moves or changes roles (FBRX Command nudges every online computer), when a
computer reconnects, and every ten minutes.

What the organization's computers may do on each other is the organization's choice, not each computer's:

| | |
| --- | --- |
| See each other and message | Always (messages only while Messages is on for the organization) |
| Borrow a server's AI (Mesh Assist) | On a server with the **ai** role, for the groups the **hive** allows (every group by default) |
| Network protection | A server with the **minidome** role may warn the others about threats it sees |
| The agent, approvals, tasks, control, controller | Never through the organization; pair by hand for those |

In FBRX Command: *Profiles & groups → FBRX Mesh*: the computers mesh together (on or off), and *Who may use the
servers' AI*: every group, or the groups chosen. Changes reach online computers at once. On each computer the
organization's computers show *from your organization* on the Mesh page; they cannot be removed or given more
rights there, and leaving the organization (or the organization turning its mesh off) forgets them. Computers and
phones paired by hand stay as they are.

The mesh is otherwise per person. Administrators can switch it off for a tenant or group by locking `mesh.enabled` to
`false` in managed settings (and Mesh Assist on its own with the `mesh.assist.*` settings); device pairing, the
organization's introductions, requests and permission changes are written to the audit log (`category: mesh`).
