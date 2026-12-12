# FBRX Server and FBRX Virtual

**FBRX Server** is FBRX OS for servers: Debian 13 set up the FBRX way, running **FBRX Virtual**, the FBRX hypervisor.
FBRX Virtual runs virtual machines on KVM (through libvirt) and is managed from a web console on port **9443**:
virtual machines and their screens, storage and ISOs, networks, a live **hardware map** of the server, and the server
itself (health, power and **BIOS settings**) through its management controller.

With the **ai** role (on by default) the server also runs the **FBRX core**: an AI agent on **FBRX Mesh** that works
with your other FBRX computers through **Mesh Assist**, lending its AI when theirs runs out of steps or credits,
borrowing theirs, and, as a **controller**, handing out work to them. It is managed from the same console
(*AI* and *Mesh*, below).

With the **gate** role the server routes and protects your network (**FBRX Gate**: firewall, VLANs, DHCP and DNS, VPN,
traffic priority and Prefer Mesh, [GATE.md](GATE.md)); with **minidome** it also watches it for threats (**FBRX
MiniDome**, [MINIDOME.md](MINIDOME.md)). Same console, *Gate* pages.

With the **time** role the server makes image backups (**FBRX Time**, [TIME.md](TIME.md)): its virtual machines on a
schedule while they run, and the computers that send it their whole-computer images. It checks every image the way a
restore would: it opens it as a throwaway virtual machine on a private test network that reaches nothing else,
confirms it starts and comes online, then shuts it down and deletes it; with the ai role, the server's AI explains a
check that fails. Same console, *FBRX Time* page.

With the **files** role the server is a **file server**: shared folders for your network, served by the server itself
or by one of its virtual machines (a NAS system, Windows Server). Their traffic can go first, and their files are
backed up to a NAS or another server on a schedule. Same console, *File server* page.

With the **directory** role the server keeps the **same accounts on every computer** that joins it: who has an
account, which groups they are in, who is an administrator, and the password rules. FBRX OS on each computer applies
the changes. Same console, *Directory* page.

With the **command** role the server runs your organization's **FBRX Command**: the computers that join it, their
settings and policy, licenses, updates, backups and help desk, with its own console on port **8787**. It runs day and
night, so computers stay in touch with it, and it updates with the server. A server with the ai role also joins an
FBRX Command (its own or another) and takes its settings and policy from there (*FBRX Command* page, below).

Roles can be added and turned off later, from the console's *Roles* page or `fbrx-server roles` (below).

> FBRX Server 1.0. It runs real virtual machines and backs them up, and both are tested against a real hypervisor.
> FBRX Command runs on the server, and servers join it; clusters come later (see [LINEUP.md](LINEUP.md)).

## Install

### A. From the FBRX Server ISO (wipes the server)

1. Get the newest ISO: from the newest FBRX release (`fbrx-server-<version>-amd64.iso`, with its `.sha256`: check it
   with `sha256sum -c fbrx-server-<version>-amd64.iso.sha256`), or on an FBRX Server you already have, **ISOs → Quick
   downloads → FBRX Server (newest)**, to install it in a virtual machine there. It also comes with **FBRX Endpoint**
   (*Lab → FBRX Server*). An older ISO installs an older FBRX Server: always start from the newest.
2. Boot the server from it: write it to a USB stick (`dd`, or any image writer; if the writer offers a choice, pick
   the raw/DD image mode), or attach it as virtual media through the server's management controller (its remote
   console), then boot once from it (the one-time boot menu, often F11 or F12). In Hyper-V, use a generation 2
   machine.
3. Pick **Install FBRX Server**. The installer asks only:
   * which disk to install on, and to confirm erasing it (it asks every time it is about to write),
   * the time zone,
   * the administrator account's name (suggested: **`fbrx`**) and its password. There is no root password; the
     administrator uses `sudo`.
   Everything else is answered: US English, DHCP, host name `fbrx-server`, LVM over the whole disk, SSH server.
4. It copies FBRX Server onto the new system and restarts. At this **first start FBRX Server finishes its setup** (the
   hypervisor, FBRX Virtual, the AI role): a few minutes, with its progress on the screen, before the login prompt.
   The screen then shows where to open the console, the first-time setup code, and which account to sign in with.

The ISO is Debian's own network installer with FBRX Server added, so the server needs internet access while installing
and at its first start. If the first start could not finish (no internet, say), the login screen says so: sign in,
fix the network, and run `sudo bash /opt/fbrx-installer/firstboot.sh` (it also tries again at every start until it
finishes). Everything it did is in `/var/log/fbrx-server-install.log`.

### B. On a Debian 13 server you already have

```bash
tar -xzf fbrx-server-1.5.1.tar.gz          # the newest, from the FBRX release, or FBRX Endpoint (Lab → FBRX Server)
sudo bash fbrx-server-1.5.1/install.sh
```

`install.sh` installs QEMU/KVM, libvirt, UEFI firmware (OVMF) and the software TPM (swtpm), Node.js 22 (kept in
`/opt/fbrx-server/node`, not system-wide), FBRX Virtual and (ai role) the FBRX core, turns on the IOMMU in the kernel
options (for device passthrough, after one reboot) and starts the `fbrx-virtual` and `fbrx-core` services.

| Option | |
| --- | --- |
| `--roles virtual,ai` | What the server does (below). `--roles virtual` installs the hypervisor alone; `--roles virtual,ai,time` adds image backups; `--roles gate,minidome,ai` makes a gate without virtual machines. Change them later with `fbrx-server roles` or the console's *Roles* page. |
| `--gate-wan eno1 --gate-lan eno2` | The gate's internet port and the port to your network (gate role; see [GATE.md](GATE.md#install)). Your network avoids the addresses the internet side uses; `--gate-lan-address`, `--gate-wan-address` and `--gate-wan-gateway` choose them yourself. `--gate-manage <cidr\|none>` keeps the console and SSH reachable from a private network on the internet side. |
| `--reboot` | Restart at the end when a change waits for it (the gate taking its ports, the bridge). |
| `--command-address command.example.lan` | The address computers use to reach FBRX Command (command role): a name in your DNS, or an address. By default the one it has, else this server's address (the gate's address in your network, on a gate). |
| `--bridge eno1` | Makes bridge `br0` on that port so virtual machines sit straight on your network (applies after a reboot). Only for a port set up with DHCP; the console's *Networks → Bridge a port* also takes a fixed address or a spare card. |
| `--port 9443` | The console's port. |
| `--uninstall [--purge]` | Takes FBRX Server off again. Virtual machines and their disks, and the ai role's mesh pairings and keys, stay unless `--purge`. |

### Server roles

An FBRX Server announces its roles to the other computers on FBRX Mesh (Mesh Assist shows them when it picks a
helper, so work can go to the right server).

| Role | What it runs | |
| --- | --- | --- |
| `virtual` | FBRX Virtual: the hypervisor (virtual machines) | Default |
| `ai` | The FBRX core: the agent, FBRX Mesh and Mesh Assist (`fbrx-core` service) | Default |
| `gate` | FBRX Gate: routing, firewall, VLANs, DHCP and DNS, VPN, traffic priority ([GATE.md](GATE.md)) | First stage |
| `minidome` | FBRX MiniDome: threat detection through the gate ([MINIDOME.md](MINIDOME.md)); needs `gate` | First stage |
| `time` | FBRX Time: image backups of virtual machines and computers, each checked by starting it ([TIME.md](TIME.md)); needs `virtual` | New in 1.0 |
| `command` | FBRX Command: your organization's computers, their settings and policy, licenses and updates, with its own console on port 8787 ([below](#fbrx-command-on-the-server-the-command-role)) | New |
| `files` | A file server: shared folders (SMB) from the server or one of its virtual machines, priority for their traffic, backups to a NAS ([below](#file-server-the-files-role)) | New |
| `dns` | Name service for the network | Planned |

The web console comes with every role (it is FBRX Virtual's service, with or without virtual machines). The installer
refuses a planned role for now and says so.

### Changing roles

In the console, **Roles** lists every role with what it does: switch the ones you want on or off and choose *Change
the roles* (administrators). Adding FBRX Gate asks for its two ports first; turning it off warns that the network loses
its router. From the server's command line:

```
fbrx-server roles                         this server's roles, and how the last change went
sudo fbrx-server roles add time           add a role
sudo fbrx-server roles remove ai          turn one off (its data stays)
sudo fbrx-server roles set virtual,ai,time   exactly these roles
```

Both run the copy of the installer the server keeps (`/opt/fbrx-server/bundle`, kept by every install and update
from 1.0) with the new roles: it installs what an added role needs and stops what a removed one ran, keeping the port,
the settings and the gate's ports. The console restarts at the end (sign in again if it asks); the run is logged in
`/var/log/fbrx-server-roles.log` and its last lines show on the *Roles* page. A server on 0.1.x keeps no copy yet:
update it once (below), or run `install.sh --roles …` from a bundle.

## Before you install: the server's own settings

Any 64-bit (x86-64) PC or server works. Before (or after) installing:

1. **Firmware (BIOS/UEFI).** Turn on hardware virtualization (VT-x or AMD-V; fast virtual machines) and the IOMMU
   (VT-d or AMD-Vi; giving PCI devices to virtual machines). Boot in **UEFI** mode. If there is a power or system
   profile, pick **performance** (processors stay at full speed). On servers with network cards that split into
   virtual ones, turn on **SR-IOV**.
2. **Management controller** (most rack servers have one, a small computer that runs even when the server is off):
   give it an address on your network, change its default password, and make a separate administrator account for
   FBRX Virtual. FBRX Virtual's *Server & BIOS* page then shows its health and changes the firmware settings above
   for you (any Redfish controller; its *BIOS settings* list marks them **Recommended for FBRX Virtual**).
3. **Disks.** A RAID controller can offer the disks as one volume (pick that volume in the installer) or pass them
   through as they are (HBA or non-RAID mode, for software RAID or ZFS later).

## First sign-in

Open `https://<server address>:9443` from another computer, or in FBRX Endpoint add it under **Lab → FBRX Server →
Your servers** and open it there (a browser built into FBRX, with its own sign-ins; see below). FBRX Virtual makes its
own certificate, so the browser warns the first time: check that the fingerprint matches what the server shows
(`fbrx-server fingerprint`), then continue.
Enter the **setup code** (on the server's screen, or `sudo fbrx-server setup-code`) and make your account: an account
name (small letters, numbers, `-` or `_`, up to 20), your name and a password. It is the first person in the server's
[directory](#directory), where everyone has one account, and the console's first administrator.

What each person may do in the console (set in **Directory**): **administrators** do everything (people, networks,
deleting machines, device passthrough, interrupt placement, the BIOS); **operators** run virtual machines (create,
start, screens, snapshots, ISOs) and say who may use Fabrix; **viewers** look; someone with no access to the console
still has their account for everything else. Every change and sign-in is in the audit log.

## Using FBRX Virtual

* **Virtual machines.** *New virtual machine* picks sensible devices for the operating system: Windows gets SATA disks
  and an Intel network card (installs with no extra drivers), Secure Boot and a TPM for Windows 11; Linux gets the fast
  virtio devices. Disks are qcow2 files in `/var/lib/fbrx-virtual/images`. **Disk provisioning** picks how a disk takes
  its space: **thin provisioned** (dynamically expanding, the default) uses space only as the machine writes data, up to
  the disk's size, and gives back what the machine frees; **thick provisioned** (fixed size) allocates the whole size
  when the machine is made, so the space is guaranteed (it has to fit in what the storage has free).
* **Screen.** Each running machine's screen opens in the browser (VNC relayed by FBRX Virtual; the VNC ports themselves
  only listen on the server). Ctrl+Alt+Del and full screen are in the toolbar, and **Paste** sends text from your
  computer: it shows your clipboard (or a box to paste into), then types it into the machine as on a US keyboard, so it
  works anywhere, even on a login prompt or a BIOS screen. Click where the text should go first. It types at a steady
  pace, pausing every few dozen keys and after each line so the machine keeps up (a long text takes a little while;
  **Stop** ends it).
* **Snapshots.** Machines with BIOS firmware are snapshotted live, memory included. UEFI machines keep their firmware
  settings outside the disk, which QEMU cannot put in a snapshot, so they are snapshotted (and restored) while off.
* **Changes.** Processors and memory change at the machine's next start (the page says so); the CD drive, the disk size
  and processor placement change right away.
* **ISOs.** Upload installers, or have the server download them from a web address (faster). **Quick downloads** fetch
  them in one click: **FBRX Server (newest)**, for a virtual machine that runs FBRX Server (a file server, a gate, or
  the other server of a pair), and Ubuntu 26.04 LTS Desktop and Server, for the server's kind of processor. The server
  takes the newest release (FBRX Server's from FBRX's release list, as `fbrx-server update check` does) and keeps the
  image only when it matches the checksum published with it.
* **Networks.** Each network is a card showing the way out: machines → the network or switch → where it leads, and
  which machines are plugged in. `default` is a private network with internet through the server: machines reach the
  internet, nothing on your network reaches them. To put machines **on your network** (next to your other devices,
  reachable from them, one more device for your router or gate):
  * **with FBRX Gate on this server**, turn on *Virtual machines can join this network* for a gate network (your LAN,
    a VLAN) and commit: it becomes a switch machines plug into ([GATE.md](GATE.md#virtual-machines-on-your-networks));
  * **otherwise**, a bridge on the port cabled to your network: *Networks → Bridge a port…* (administrators) lists the
    server's network cards with their addresses; pick one and it is saved as bridge `br0` (the port's address, DHCP or
    fixed, moves to the bridge; a spare card gives a bridge for machines only), then *Restart now* finishes it. The
    old settings stay in `/etc/network/interfaces.fbrx-backup`. The installer's `--bridge eno1` does the same for a
    DHCP port.
  * **When FBRX Server is itself a virtual machine** (VMware, Hyper-V, VirtualBox), its host must let its network
    card carry the machines' addresses, or they get none: in vSphere, allow *Promiscuous mode*, *MAC address changes*
    and *Forged transmits* on the port group (or MAC learning on a distributed switch); in Hyper-V, turn on *MAC
    address spoofing* for the adapter. The dialog says so when it sees one.
  Any number of machines share a switch or bridge with the server itself. Giving a network card to one machine
  (*Hardware map*, passthrough) is different: that machine alone uses the card, at full speed.
  Pick the network when creating a machine, or move one under *its Settings → Network* (running machines move at
  once; the MAC address stays). For a server with a static address, add a bridge in `/etc/network/interfaces` yourself:

  ```
  auto eno1
  iface eno1 inet manual

  auto br0
  iface br0 inet static
      address 192.168.1.10/24
      gateway 192.168.1.1
      bridge_ports eno1
      bridge_stp off
      bridge_fd 0
  ```

## AI and Mesh (the ai role)

The FBRX core runs as its own unprivileged account (`fbrx-core`, no login, no sudo) with only `/var/lib/fbrx-core`
writable, so its agent can look around the server but not change it as root; its tools follow FBRX policy and ask
before anything risky, like on any FBRX computer. It listens for FBRX Mesh on port **47800** and for its console on
`127.0.0.1:47821` only.

*Mesh* in the console:

* **Mesh Assist:** when this server brings other computers' AI in (out of steps, AI provider out of credits or
  unreachable, the agent consulting another), whether it lends its own (never, ask an operator here first, or
  automatically), what its agent may do while helping, how much help at once and at what priority. **This server is a
  controller** makes its requests run without asking on computers that gave it the Controller permission (urgent ones
  may stop lower-priority help there). **This server's own requests go first** (on by default): its console's chats,
  MiniDome's and What If's explanations, its automations start on its AI before help for the mesh, and the work queue
  shows who the AI is answering and who waits. *Who can help?* lists the paired computers with their AI, load and roles;
  *Hand out work* sends a task to the best helper, every computer, or one; requests waiting for a yes, and all help
  asked and given (with the answers and follow-up questions), are on the same tab. See [MESH.md](MESH.md).
* **Work queue:** the requests of every computer that asks this server's AI, as they run and wait their turn, with the
  person and the computer that asked. Operators run one next, change its priority or cancel it; administrators pause
  the queue.
* **Log** (administrators): every request for 180 days, by person and by computer, with how it ended and who cancelled
  it; filter it and export it as CSV.
* **Computers on the mesh:** turn FBRX Mesh on or off, show a pairing code for another computer (on that computer:
  *Mesh & phone → Add a device → Enter a code*), join another computer's code, and set what each paired computer may do here,
  including **Help with AI** and **Controller**.

*AI* in the console:

* **Models on this server:** run the AI right here, with FBRX's built-in runtime (llama.cpp), so the server is the
  big agent the other computers lean on (see below). Paired computers may also think with the model itself while their
  own agent keeps working on them (*AI models → Your other computers' AI* there; see
  [MESH.md](MESH.md#think-with-your-fbrx-servers-ai)): the same lending setting and Help with AI permission decide.
* **Computers' chats on this server:** a computer allowed to **Ask this computer's agent** can run its chats here
  (*AI models → Where your chats run* on that computer): this server's agent does the work, under this server's
  policy, and the computer shows it as it happens. With **Approve or deny waiting actions**, its person answers the
  agent's questions there; without it, they wait here for an operator. Each chat is that computer's own: the console
  neither lists nor opens it, and the audit log records each one started. See
  [MESH.md](MESH.md#chat-on-your-fbrx-server).
* **AI providers:** what this server's agent runs on: a cloud provider with an API key (kept encrypted in the core's
  vault, never shown again), or a model on your network (Ollama or any OpenAI-compatible server, by address); and
  **Hermes Agent**, beside them (see [Hermes Agent on the server](#hermes-agent-on-the-server)).

### The AI sets itself up

On the first start of the ai role, the server gets its own AI ready without anyone choosing: it installs the runtime,
picks the best model the hardware runs well, downloads it and makes it the server's AI. With graphics cards, the
biggest model they hold (several cards add up); on processors alone, a model that answers quickly there (gpt-oss 120B
with 96 GB of memory or more, Qwen3 30B-A3B Instruct 2507 with 32 GB or more), otherwise the biggest everyday model
that fits; always leaving 20 GB of the disk free. *Fabrix* in the
console shows the progress (and *Try again* to administrators when a download fails). It happens once, and only when
nobody chose an AI for the server yet: a provider or model set by an administrator is never overruled, and after that
the choice is theirs (below).

### A bigger AI on the server

Endpoints run small models (or a cloud provider). A server with plenty of memory, or a graphics card, can run a much
larger one and lend it over FBRX Mesh: a computer whose own AI is too small for a job, runs out of steps or stops
answering asks Mesh Assist, which hands the work to the server (*Mesh Assist* tab: who may ask, how many at once, at
what priority).

1. *AI → Models on this server* shows the server's memory, threads and graphics cards, and for every model
   whether it fits the graphics cards (llama.cpp spreads a model over all of them), fits in memory (processors only:
   slower, fine for background work), only just fits, or is too big. Leave room for the virtual machines.
   `sudo fbrx-server ai recommend` names the best one for this server.
2. **Install the runtime** (a small download from the llama.cpp project's own releases; the graphics-card build when
   the server has a card it can use).
3. **Download** a model. Besides the desktop ones there are models *for servers*:
   * **Qwen3 30B-A3B Instruct 2507** (~19 GB): only 3B of its 30B parameters work at a time, so it answers quickly
     without a graphics card, and it reads long material (a 128K-token context here). The one to start with on a
     server with 32 GB or more. (The earlier **Qwen3 30B-A3B**, which thinks before it answers, is there too.)
   * **Qwen3 32B** (~20 GB): stronger and careful, at home on a 24 GB graphics card; slow on processors alone.
   * **Llama 3.3 70B Instruct** (~43 GB): for 64 GB+ of memory or 48 GB of graphics memory.
   * **gpt-oss 120B** (~63 GB): the most capable model that still answers quickly on processors (5B of its 117B
     parameters at a time), with a 128K-token context. For 96 GB+ of memory or 80 GB of graphics memory.
   * **Qwen3 235B-A22B Instruct 2507** (~143 GB): the largest, close to the best open models. For 192 GB+ of memory;
     22B parameters at a time make it slow on processors alone, quick with graphics cards to help.

   A download checks first that the disk has room for it and 20 GB to spare, resumes where it stopped when interrupted,
   and is checked before use. The biggest models come in several files: they download as one.
4. **Use it**: the model becomes this server's AI (the built-in runtime turns on and becomes the default provider).
   The runtime starts at the first question and stops after a while unused. `sudo fbrx-server ai download <id> --use`
   does both in one go.

**Any GGUF model on Hugging Face.** *A model of your own → From Hugging Face* (or `sudo fbrx-server ai add`) takes the
model's repository, `owner/name` or its address, with its quantization after a colon when it is not Q4_K_M
(`bartowski/Qwen_Qwen3-14B-GGUF:Q6_K`). FBRX finds its files (every part of a model in several), adds it to the list
and downloads it like the others, checking every file against the checksum Hugging Face publishes. Public models only:
FBRX does not sign in to Hugging Face. Its tools work when the model's chat template supports tool calls. *Take off
the list* (or `fbrx-server ai delete`) removes it again.

A GGUF file of your own works too: copy it to the server (not into a home folder: the core cannot see those), then
`sudo fbrx-server ai import /srv/model.gguf "Its name"`.

**The context window** is how much the model keeps in mind at once: the conversation, a long log, several documents.
On **Auto** (the default) the server gives it as much as it has room for, up to 128K tokens and never more than the
model was made for: in memory, after the model and a quarter left for the system and the virtual machines; on the
graphics cards, what they have left after the model, so the model stays on them. Kept in 8 bits with flash attention,
it takes about half the memory it otherwise would. *AI → Models on this server* shows it and lets
administrators fix it (16K to 256K tokens; `sudo fbrx-server ai context 64k`, or `auto`); the runtime restarts with it
at the next question. A long context window only helps models made for it: the 2507 Qwen3 models, gpt-oss and Llama 3.3
read 128K tokens, the earlier Qwen3 models 32K.

From the command line (as root):

| | |
| --- | --- |
| `fbrx-server ai` | the runtime, the model in use, its context window, memory, graphics and disk |
| `fbrx-server ai models` | every model, what fits this server, its context, which are downloaded |
| `fbrx-server ai recommend` | the best model for this server, and the command that installs it |
| `fbrx-server ai install-runtime` | install or update the runtime |
| `fbrx-server ai download <id> [--use]` | download a model with its progress, speed and time left (Ctrl+C stops watching; the download goes on); `--use` then makes it this server's AI |
| `fbrx-server ai download <owner/name[:QUANT]> [--use]` | the same for a GGUF model on Hugging Face |
| `fbrx-server ai add <owner/name[:QUANT]> [name]` | put a Hugging Face model on the list |
| `fbrx-server ai use <id>` | make it this server's AI |
| `fbrx-server ai delete <id>` | delete a model (one added from Hugging Face also leaves the list) |
| `fbrx-server ai context [auto\|64k\|128k\|<tokens>]` | the context window |
| `fbrx-server ai import <file> [name]` | a GGUF file copied to the server |
| `fbrx-server ai start`, `stop`, `logs` | the runtime itself |

**Graphics cards.** The installer gives the core's account the `render` and `video` groups and, when it finds an
AMD, Intel or NVIDIA card, installs the Vulkan libraries. AMD and Intel cards work with Debian's own drivers; an
NVIDIA card also needs NVIDIA's driver (Debian's `nvidia-driver`, from the non-free section). Without a usable card the
runtime uses the processors.

Viewers see the models; operators start and stop the runtime; administrators install the runtime, download, delete
and choose models (they fill the disk and decide what the server's AI is).

**Who may do what.** Viewers see it all. Operators answer Mesh Assist's requests for help and hand out work.
Administrators change the settings, pair computers, set permissions, choose the provider, save keys and answer any
approval. Every change is in FBRX Virtual's audit log and, with the console user's name, in the core's own.

**How the console reaches the core.** At every start the core writes a new random **console token** to
`/var/lib/fbrx-core/console.token` (readable by root only); FBRX Virtual, which runs as root, reads it and calls the
core's Local API on `127.0.0.1` with it, as the person signed in to the console. FBRX Virtual passes on only the
calls the page makes, with the role each needs, and only the settings above (never the core's policy, Local API or
system prompt). The console token can never read a secret back or the Local API's automation tokens.

## Fabrix in the console

*Fabrix* (in the console's Server section, with the ai role) is a chat with the server's own agent: ask how the
server is doing, which virtual machines use what, what filled the disk, or hand it a job. Its answer shows as it is
written, with each step it takes; Stop ends a run. It works under the server's FBRX policy like on any FBRX computer:
it looks things up freely, and what needs a yes waits for an administrator (in the chat, or under *Waiting for a yes*
on the AI and Mesh pages). A new chat stays offline unless *May use the internet* is on.

**Attach** (or drop, or paste) files and pictures for it to read, up to ten a message and 25 MB each: they go to the
server, where its agent reads them. What it makes (documents, drawings) shows under the step that made it, pictures as
a thumbnail, and **Download** brings a file to the computer you are on; an attached file downloads the same way. It
gives out only what it made or was given, nothing else on the server. Drawings come as SVG (the server has no window
to turn them into PNG); pictures from a description need a picture maker, which the server does not run yet.

**Ask the AI**, all over the console, opens a new chat about what you are looking at, with its details already in the
box: a virtual machine, a warning on the overview, a device in the hardware map, a storage pool, the hardware event
log, a change of roles that did not finish, the gate and its firewall, and what is on the terminal's screen. Add your
own question or send it as it is; nothing is sent until you do.

Operators and administrators chat; administrators also delete chats. FBRX Virtual's audit log records who asked and
how long the question was, never what it said, and of an attached file only its name, type and size. Chats from
*Fabrix on your network* are their owners' own and do not show here.

If a page of the console ever fails to draw, it says what went wrong, with **Try again** and **Reload**; the rest of
the console keeps working.

## Hermes Agent on the server

If you use Hermes Agent, it can answer this server's chats, in the same chat: Fabrix's chat looks and works the same,
and Hermes does the work behind it. It is off until an administrator turns it on, under **AI → AI providers →
Hermes Agent**.

**Install it for its account.** Hermes runs in an account of its own, `fbrx-hermes`, not yours and not the AI role's
(`fbrx-core`, which holds everyone's chats). In **Terminal** (or over SSH), open a shell as that account with
`sudo -u fbrx-hermes -H bash`, install Hermes Agent there with its own installer, and set it up (its model and keys)
until `hermes` works in that shell. Then choose **Look again**: the page shows the version it found, or why it does
not start. FBRX downloads nothing and installs nothing for it.

*Installed in 2.7.0?* Then it is in the AI role's account, where it no longer runs: the page says so. Install it again
as above, then remove the old one (as `fbrx-core`: Hermes's own uninstaller, or its folders in `/var/lib/fbrx-core`).

**Turn it on.** In **Behind this server's chats**, choose **Hermes first, then Fabrix's own agent** (Fabrix's own agent
answers whenever Hermes cannot) or **Fabrix's own agent first, then Hermes**. Optional: a **Hermes profile** and a
**Hermes model**; empty uses Hermes's own.

**Whose chats it answers.** Hermes answers only the chats of people you allow; everyone else's, and every offline
chat, get Fabrix's own agent:

* **Administrators** (the start), **People and groups you choose** (the administrators, and the people and directory
  groups you tick), or **Everyone who may chat here**.
* **Chats in this console** and **Chats on phones and tablets** (*Fabrix on your network*): where it answers them.
  People with answers-only access on the Fabrix page always get Fabrix's own agent.
* **Chats on their computers**: FBRX Endpoint chats that run on this server's agent. On a computer in this server's
  directory, the person signed in counts: Hermes answers them when they are among the people above and have an
  account on that computer. With **Everyone who may chat here**, it answers every computer that may chat here. Each
  computer says which it is on FBRX Mesh as it syncs with the directory (FBRX OS 2.7.0, FBRX Mesh on), and the tab
  says how many have. The computer's AI models page shows whether Hermes answers there.

**What it may do.** Hermes runs in its own account, started for each question by a small service (`fbrx-hermes.socket`)
that only the AI role may reach. It can look around the server, but not change it as root, and cannot read the AI
role's folder: everyone's chats, its keys and the console's token stay out of its reach (2.7.1; in 2.7.0 it ran as the
AI role's account). What it may do without asking is up to Hermes's own settings. Only administrators change these
settings; FBRX Virtual's audit log records who changed them.

## Fabrix on your network (phones and tablets)

Fabrix has a page of its own on the server, made for a phone or a tablet: everyone in **Directory** who may use Fabrix
opens it in their browser, signs in with their one account and chats. Nothing to install; on a phone, *Add to Home
Screen* gives it an icon of its own.

**Turn it on.** On the **Fabrix** page, **On your phone**: switch it on. It answers on port 443, the web's own, so a
phone opens it with no port in the address (pick another port there if something else on the server has 443; the
console keeps its own). The panel shows where to open it, with a **QR code** for a phone's camera.

**On a gate.** The gate lets nothing in that it has no rule for. **Let them reach it** adds a firewall rule for each of
the gate's networks and the name **fabrix** (`fabrix.lan`, in your own domain), to the gate's changes: review them with
What If and commit, and phones on every network open `https://fabrix.lan`. Nothing comes in from the internet. On a
server that is not a gate, open it at one of the server's addresses, and your own network's firewall decides who
reaches it.

**The first time**, a phone warns about the certificate: it is the server's own. Tap through once (on an iPhone: *Show
Details*, then *visit this website*), or give the server a certificate your devices already trust (`FBRX_V_TLS_CERT`
and `FBRX_V_TLS_KEY`, under *Settings*).

**Who may use it.** Everyone in Directory with *Fabrix* on, which administrators and operators turn on and off per
person. Turning it off, turning the account off, removing the person or giving them a new password signs them out on
every phone at once; administrators also see which devices are signed in, and sign one out, in the same panel.

**What Fabrix does for each person** follows what they may do in the console:

* **Administrators and operators** get Fabrix as the console gives it: it looks things up freely and asks before it
  changes anything. Administrators answer on the phone, with what exactly it would do (the command it would run)
  before **Yes, go ahead**; for operators the question waits for an administrator.
* **Everyone else** gets answers only: help with questions, writing and everyday problems. It uses no tools, changes
  nothing, never reads what the server's AI remembers, learns nothing from their chats and asks no other computer.

**Each person's chats are their own**: nobody else sees them, on the page or in the console. Attach a picture (the
phone's camera works) or a file, up to 12 MB, for it to read. When someone leaves the directory, their chats are
deleted. The audit log records sign-ins, who asked and how long the question was, never what it said.

In a high-availability pair the page is on (or off) on both servers, so it answers after a takeover; the chats stay on
the server that had them (the server's AI joins the pair in a later release).

## FBRX Command on the server (the command role)

The **FBRX Command** page (Server section) shows where FBRX Command is, the fingerprint of its certificate and, until
someone sets it up, its **setup token** (administrators only; `sudo fbrx-server command` shows the same).

1. **Set it up.** Open its address (`https://<server address>:8787`; *Open FBRX Command* on the page). FBRX Command
   makes its own certificate, so the browser warns the first time: compare the fingerprint with the page's. Enter
   the setup token, your organization (Work, School or Home) and the first administrator. The rest is FBRX Command
   as in [ADMIN_CONSOLE.md](ADMIN_CONSOLE.md).
2. **Computers join it** from *Deploy & enroll* in FBRX Command, as on any FBRX Command: an enrollment token, a
   provisioning file, a device-manager script. They pin its certificate's fingerprint when they join.
3. **Keep its address.** Computers keep the address they joined with: give the server a fixed address in your router,
   or a name in your DNS (`install.sh --command-address <name>` sets it; computers that joined before keep the old one).

On a gate, a new gate lets your network reach FBRX Command from the start (a firewall rule, *FBRX Command for your
network*). On a gate set up before the command role, the page says when the rule is missing: add it under *Gate →
Firewall* (from your network to the gate, TCP 8787, accept).

**This server in FBRX Command.** With the ai role, the page's second card joins this server to an FBRX Command: paste an
enrollment token from FBRX Command (*Deploy & enroll*). On a server with the command role it joins its own FBRX Command,
trusting its certificate by itself; otherwise enter the other FBRX Command's address and fingerprint too. The server's
FBRX core then shows in FBRX Command as one of the organization's computers and takes its settings and policy from
there. *Leave FBRX Command* undoes it.

**Updates and data.** FBRX Command updates with the server (`sudo fbrx-server update`; its *Releases* page says so
instead of offering *Update now*), and an update's rollback brings its database and settings back too. Its data
(database, keys, certificate, uploads) is in `/var/lib/fbrx-command`; turning the role off keeps it, `--uninstall
--purge` deletes it. Its settings are in `/etc/fbrx-command/fbrx-command.env` (the address, port and certificate; see
DEPLOYMENT.md → Configuration) and its secrets in `/etc/fbrx-command/secrets.env`, which only root reads (the setup
token; an e-mail server's address with its password goes here too). `sudo systemctl restart fbrx-command` after a
change.

## File server (the files role)

The **File server** page (Server section) shares folders with your network. First choose where it serves from:

* **This server.** FBRX Server shares folders itself (Samba, the way Windows shares folders: Windows, macOS and Linux
  all open them). Each share is a folder in `/srv/fbrx-files`.
* **A virtual machine.** One of the server's virtual machines is the file server: a NAS system, Windows Server, any
  machine that shares folders. It keeps its own shares and accounts; FBRX Server gives its traffic priority, can start
  it with the server, and backs it up. FBRX uses the address the machine reports; type one in when it has a fixed
  address on your network.
* **Off.** Nothing is shared. Shares and their files stay, for when you turn it back on.

### Shares and accounts (this server)

1. **Add accounts.** People sign in to the shares with these, one each or one shared by a small office. They cannot
   sign in to the server itself. Passwords are kept by Samba only: nobody can read them back, so give each person
   theirs (*New password* sets another).
2. **Make shares.** A name (`office`, `photos`, `scans`), a description, read only or not, and who can open it: the
   accounts you tick, or every account when you tick none. People open it as `\<server>\<share>`; the page shows the
   path with a *Copy* button. A Mac opens `smb://<server>/<share>` (Finder: Go → Connect to Server).
3. **On a gate**, your networks need a firewall rule to reach the shares on the gate (TCP 445). The page says so and
   *Add the firewall rule* adds one for each network to what you are editing; review it with What If on *Changes*, then
   commit.

Stopping a share leaves its files in its folder. A share a backup copies cannot be stopped until that backup is
changed or removed.

With two FBRX Servers as a [pair](#high-availability), the shares and their accounts are copied to the standby as each
file is saved, and the standby offers them when it takes over.

### Priority for its traffic

*Let its traffic go first* marks the file server's traffic (SMB and NFS) with a priority class, so switches that honor
priority and FBRX Gate's traffic shaping let it go first. For this server it marks what the shares send; for a virtual
machine, its traffic as it passes through the server, whether it is on a NAT network, a gate network or bridged to
your network. **AF31** (recommended) puts file copies ahead of everyday traffic and behind calls and video meetings;
the page says whether the marking is in place. The marking is put back after every restart.

### Backups to a NAS

Each backup copies a folder to another device on a schedule (every day, every week, or only when you start it):

* **From** a share on this server, or a folder on another device: the file server machine (`\<its address>\data`) or
  anything else that shares folders.
* **To** a shared folder (`\nasackups`, with an account and password) or an NFS export (`nas:/volume1/backups`).

The backup gets a folder of its own there, named after it: `current` holds a full copy, and each copy after the first
sends only what changed. Files that changed or were deleted move to `kept/<date>` and stay for as many days as you
choose, so a mistake (or ransomware) can be undone: copy them back from there. 0 days keeps only the latest copy.

*Back up now* starts one at once; one backup copies at a time and the others wait their turn. The *Last copy* column
says how each went; open it for the details. With the ai role, the server's AI looks at a backup that fails and says
what most likely went wrong and what to try. Operators can start and stop backups; administrators set them up.

The account a backup signs in with needs to write to the folder on the NAS. Its password is encrypted with the
server's key and never shown again: leave it empty when you change the backup to keep it.

## Directory

**Directory** (Server section) is everyone's **one account**, on from the first sign-in. Each person signs in to the
server with it, with what you let them do: the console (administrator, operator, viewer or nothing), and Fabrix on
your network. The same people get accounts on the computers that join, with their groups, who is an administrator
there and the password rules: **FBRX OS** on each computer applies them as that computer's own local accounts, through
the computer's own administrator prompt. Signing in to computers against the server itself (a domain, with one
password everywhere) comes in a later release: for now each computer keeps its own password for each person.

**From an earlier version.** The update makes each console account a person in the directory, with its password and
what it could do in the console; administrators go in *Administrators*. None of them gets an account on a computer
until you give them one. A name that did not fit (capitals, dots, or `admin`, which belongs to the system on
computers) changed, and the old one still signs in; Directory says once who moved and what each is called now.

### People and groups

1. **Groups.** *Administrators* is built in: its members are administrators of the computers they have an account on.
   Add your own (`accounting`, `lab`): each is made on the computers with its members in it, for folders and apps that
   go by group. Names that already mean something on a computer (`sudo`, `wheel`, `docker`, `admin` and the like) are
   refused, so administrator rights only ever come from *Administrators*.
2. **Add a person.** An account name (what they type to sign in: small letters, numbers, `-` or `_`, up to 20), a full
   name, what they may do in this console, whether they may use Fabrix on your network, their groups, and the
   computers they get an account on: every computer in the directory (and those that join later), the ones you pick,
   or none. Administrators and operators switch *Fabrix* on or off for anyone, right in the list.
3. **A password.** They sign in to the server with it. Each computer they get an account on sets it once as their
   first password there and asks them to choose their own at their first sign-in; from then on the password is that
   computer's own. It is kept on the server, encrypted with the server's key, for computers that join later, and never
   shown in the console again (the server itself keeps only a hash to check it). *New password* (change the person)
   is their new sign-in here and goes to every computer again: use it when someone forgets theirs. Nobody turns
   themselves off, removes themselves or changes their own console access; there is always an administrator.

Taking a person off a computer, turning them off or removing them from the directory **disables** the account on the
computers (nobody can sign in to it) and keeps it, with its files: the directory never deletes an account.

### Computers and join codes

*New join code* makes a code that joins one computer, or as many as you say, for a week. It is shown once, with the
server's certificate fingerprint for the computer to compare. On the computer, in FBRX OS: **Settings → Directory**,
type the server's address (or pick it when it is saved already), compare the fingerprint, then type the code.

The *Computers* list shows each computer, when it was last seen and whether its accounts are *Up to date*, have
*Changes waiting* or something did not apply (point at it for the reasons). Removing a computer stops its key from
working; the accounts on it stay as they are.

### Password rules

The fewest characters, capitals, small letters and numbers, how often passwords must change (0: never; forced changes
tend to make people pick weaker passwords, so most advice is to change one only after a leak), and how many wrong
passwords in a row lock an account, and for how long. Each computer applies them as its own rules:

* **Windows**: its local security policy. Windows sets at most 14 as the fewest characters this way; a computer that is
  also in a Windows domain follows the domain's rules.
* **macOS**: its account policies. On a Mac with FileVault, turn FileVault on for a new account in System Settings so it
  can unlock the disk too.
* **Linux**: the password-quality and lockout settings that its sign-in uses (`pwquality` and `faillock`, where the
  distribution uses them), and how long each directory account's password lasts.

### On each computer (FBRX OS)

**Settings → Directory** shows the directory, when FBRX last looked (every 15 minutes, or *Look for changes*) and the
changes waiting for this computer, each in words. FBRX says so when new changes arrive. **Apply changes** asks for an
administrator's password on this computer (the system's own prompt) and makes them; what did not work is listed, and
the server sees it too.

What FBRX OS keeps to, whatever the server says:

* It only changes accounts and groups the directory made or took over. An account already on the computer with the
  same name is taken over (its password stays as it is); the list says so before you apply.
* It never deletes an account. One that leaves the directory is disabled, with its files kept.
* It never disables, or takes administrator rights from, the account applying the changes.
* Names no system should get, and anything else it cannot use, are left out and listed.
* First passwords never go in a program's command line on Windows or Linux, and what runs as administrator is checked
  to be exactly what FBRX wrote before it runs.

*Leave* takes the computer out of the directory; its accounts stay as they are.

## Alerts

**Alerts** (in the console's menu) lists what is going wrong on the server now and what was, and sends it to your
e-mail, a webhook and a syslog server. A problem is said once, however long it lasts, and when it is over the places
that heard about it get its **all-clear**, with when it started and ended.

| What | When |
| --- | --- |
| The server's drives | The drive of the data or images folder has under 10% free (a warning), under 3% (critical); over at 12% |
| FBRX Gate | Whatever the gate reports as wrong: the internet port without an address (critical: *The gate has lost the internet*), DHCP and DNS stopped, the firewall table not loaded, traffic shaping not in place |
| FBRX Time | A backup, boot check, restore or copy that fails, until the same one next works |
| MiniDome | Each new finding (a threat seen from a device, a device that joined), as something that happened once |

Under **Where alerts go** (administrators), each channel has its own **Send** setting: everything, warnings and
critical, or critical only.

* **E-mail**, through your mail server (SMTP). The password is kept sealed on the server.
* **Webhook**: each alert as FBRX Alert v1 JSON, signed with a secret you set (*Make one* makes a strong one; copy it
  before you save, as it is not shown again). Your system checks the `FBRX-Signature` header, `t=<unix
  time>,v1=<hex>`, where the hex is the HMAC-SHA256 of `<t>.<body>` with that secret, and refuses one more than five
  minutes old. The same format as FBRX OS's *FBRX Alert (signed)* webhook ([COMMAND_CENTER.md](COMMAND_CENTER.md#alerts)).
* **Syslog**: RFC 5424 over UDP, TCP or TLS, with the state (OPEN, RESOLVED, EVENT) as the message ID and `key=…` in
  the text, so a SIEM can match a problem with its all-clear.

**To your organization's FBRX Command**: in FBRX Command, **Alerts → From FBRX Servers → Make a secret**, then paste
the address and the secret into the **Webhook** card here. The server's alerts then join the organization's, and FBRX
Command's rules decide who hears them, with escalation and acknowledging ([ADMIN_CONSOLE.md](ADMIN_CONSOLE.md#alerts)).

**Send a test** tries a channel at once. Changes to where alerts go are in the audit log (never a password or secret).

## High availability

Two FBRX Servers (virtual machines or hosts) can work as one **pair**: the **active** one serves, and the **standby**
keeps a copy and takes over when the active one stops answering, in about a second. Open **High availability** in the
console's menu.

**Pairing.** On the server that will be the standby, **Make a pairing code** (it lasts 30 minutes). On the other one
(the primary), **Pair with a standby**: give the standby's address, check that the certificate shown is the one the
standby shows next to its code, and type the code. Both must run the same FBRX Server version. From then on the two
talk only over HTTPS that both check. What the standby kept before is replaced by the primary's copy, and the standby
takes the primary's key, so passwords sealed on one open on the other.

**Who serves.** The two hear each other several times a second, on the network and on a **cable** straight between the
two when there is one (below). When the standby hears nothing for the **takeover time** it
takes over by itself. It is a second unless you change it (**Settings → Take over after**, from 0.6 seconds to 60
minutes): a second suits a pair of gates; a few minutes rides out a restart of the active server without moving its
virtual machines, while the page on the standby counts down. Meanwhile nothing runs what was on the silent server, so
with the gate role a long takeover time is a long network outage, and the page says so. Takeovers, a partner gone
quiet, and a standby falling behind are [alerts](#alerts), each with what happened step by step, so they reach FBRX
Command's incident report.

**The third vote.** If the network between the two breaks while both still run, each could think the other is gone.
A **third vote** prevents that: FBRX Command, or a third FBRX Server (**High availability → Be a third vote → Make a
third-vote key**, then add it on the pair's active server under **Third vote**). The active server holds the pair
from the third vote and renews it several times a second; the standby takes over only once the third vote gives it
the pair, and an active server that can reach neither its partner nor the third vote stops serving first. So the two
never serve at once. Without a third vote the page says what that risks. For a pair of gates, put the third vote on
your own network (not on the internet beyond the gate), so the standby can still reach it when the gate is down. And
not FBRX Command on the pair itself: it would stop with the active server. In FBRX Command, **Alerts → High
availability: third vote** makes the key ([ADMIN_CONSOLE.md](ADMIN_CONSOLE.md#alerts)).

**A cable between the two.** Plug a network cable into a free port of each server (one with nothing set up on it) and
the two find it by themselves within seconds, with no addresses to type: they agree over the network which ports it
joins, and give each end an address of the pair's own (in 169.254.0.0/16, used by nothing else). **Settings → Cable
between the two** then shows its ports and speed. The heartbeat goes over it too, so one broken path is not a takeover,
and the copies go over it instead of the network: the virtual machines' disks, the files in the shares and the rest.
**Copy over** chooses: **the cable, else the network** (the default: while the cable is down the copies take the
network), **the cable only** (while it is down copying waits, and the page and the alerts say the standby is behind),
or **the network**. Pulled out or moved to other ports, the cable is looked for again. Turn **Find a cable straight
between the two by itself** off to keep FBRX from bringing up and using free ports. For a link the two cannot find
(through a switch of its own, say), **Set a link's addresses by hand** takes each server's address on it, as before.

**What is copied.** Each change is copied to the standby as it is made, role by role, and the page shows how far behind
each is: everyone's accounts (the directory) and where alerts go, FBRX Gate (its configuration and every commit),
MiniDome's findings, FBRX Time's catalog (the backups stay where they are kept), the file server's settings, and the
files in its shares with their accounts (below). FBRX Command, when both have the command role, and the virtual
machines, a few seconds behind (below). What belongs to one server stays with it: its management controller, its own
alerts and audit log. Changes are made on the active server; the standby's console says so, with a link to the active
one.

**FBRX Gate in a pair.** Each network's gateway address moves to the active server, with the same MAC address, so
devices never notice; the internet port moves too, so the provider sees the same machine (on DHCP, both ask by that
MAC address, so the provider gives the same lease). The open connections, DHCP's leases and the configuration are kept
in step, so a download in progress carries on. Give **each** server an address of its own in each of the gate's
networks (**FBRX Gate in the pair** on the page, on each server): until both have, a takeover applies the gate's whole
configuration (several seconds) and the standby leaves the gate alone.

**FBRX Command in a pair.** With the command role on both servers, FBRX Command runs on the active one only: its
database is copied to the standby as it changes, with its keys, its certificate and its settings, so on a takeover it
starts there as the same Command, with the same certificate the computers trust, in a few seconds. Computers must
reach it at an address that moves with the pair, given to the installer's `--command-address`: the pair's address
(above), or on a gate pair the gate's address in a network; otherwise a name in your DNS that you point at the server
that serves. The page says when its
address stays on one server. Both servers need the command role; one that does not have it is left out of the copy,
and the page says so.

**The file server in a pair.** With the files role on both servers, each file in the shares is copied as it is saved,
about a second behind, with its folder, its permissions and its owner, and the share accounts with their passwords (as
Samba keeps them: still nobody can read them back). A file is put in place on the standby only once it has arrived
whole, so after a takeover each file is as it was last saved, never half written. Deleting or moving a file or a folder
is copied the same way. Only the active server offers the shares; on a takeover the standby offers them a few seconds
later. People open them at **the pair's address** (below), so for them nothing changes. When the standby was away, the
two compare every file once it is back and the standby gets what changed; what only the standby has is removed. Give
the standby as much room for the shares as the active one has. A standby without the files role is left out of the
copy, and the page says so. A file server in a virtual machine is copied with the machine (below).

**Virtual machines in a pair.** With the `virtual` role on both servers, each virtual machine's disks are copied to the
standby with its settings. A running machine is copied every few seconds, and only what changed since the copy before
goes. The standby takes each copy whole, so its copy of a machine is always the machine as it was at one moment (as
after a power cut), never half of one, even if the active server stops in the middle. A stopped machine is copied once
as it was left, and again only when its disks change. The first copy compares the whole disk and sends only what
differs, and so does the copy after you go back to a snapshot. Deleting a machine deletes its copy. While a machine
runs, only its qcow2 disks can be copied (the kind FBRX makes); the page says when one cannot. The standby keeps each
copy in its own images folder under the same name: give it as much room there as the active server has. A snapshot
stays on the server that took it: the standby has each machine as it is now. While FBRX takes or goes back to a
snapshot, or FBRX Time backs a machine up, that machine's copy waits a moment. A machine's UEFI settings and its TPM
(where BitLocker keeps its keys) go with it. A standby without the `virtual` role is left out of the copy, and the page
says so.

**Copying on a schedule.** Continuously is the default. **Settings → Copy the virtual machines** can instead copy the
running machines **every so many minutes** or **at set times** on the days you pick (the server's own clock), for
example at 02:00 on weekdays, to keep the copying off the network during the day. Each round still sends only what
changed since the one before. Under **What the standby has**, the virtual machines' row says the schedule and when the
next round is; a round that is late is shown and raises the alert as before. On a schedule, a **takeover** starts each
machine from its last copy, so what changed since is not on the other server. A **switchover** (and **hand back**, and
updating the pair) still sends every machine first: it can take longer, and if it is not done in a few seconds the
switchover asks you to try again once it has caught up. A machine that is off goes once as it was left, whatever the
schedule. The file shares and everything else are always copied as they change.

**When the standby takes over,** it starts the machines that were running on the other server, from their copies: each
as it was a few seconds before (like after a power cut, so a machine checks its disks as it would then). Machines that
were off stay off. They start in their **Order on a takeover** (on each machine's **Settings**, once the server is in a
pair): 1 first, then 2, and so on, then the others by name, each after the wait you give it (time for a directory or a
database to be ready before the machines that need it). A machine whose first copy was not complete yet is not started,
and the takeover's steps say so. **Switch over** and **hand back** shut each machine down, send the other server each
as it was left, and start it there: nothing is lost, and each is back within about a minute.

**The AI in a pair.** With the `ai` role on both servers, the standby downloads the model the active server uses and
keeps it loaded, so after a takeover Fabrix answers at once rather than after a long download. Under **What** the
standby **has**, **AI** shows how far the download is; it does not hold up a switchover. A model added by hand (not from
the list of models) has to be added on the standby too, and the page says so. The agents behind the chats go to the
standby too (Hermes Agent, and whether it answers computers), and who may have Hermes answer goes with the server's
settings; Hermes itself has to be installed on each server, and the page says when the standby does not have it. Each
server's other AI settings stay its own.

**Starting with the server, in a pair.** Machines that **start with the server** are started by the server that serves,
not by each server as it boots: otherwise a server coming back after a takeover would start the same machines a second
time. The switch on each machine works as before; when the pair ends, the server that was serving starts them with
itself again. The standby runs no virtual machines: one left running there (its console restarted while the other
server took over) is shut down.

**The pair's address.** Give the pair an address of its own, with its size (**The pair's address** on the page, on
either server: both take it), in a network both servers are on and that nobody else uses. It is always on the server
that serves: like the gate's gateway addresses, it sits on a small link of its own with the same MAC address on either
server, and announces itself when it moves, so devices and switches follow at once. The file server page then shows
each share at it, and FBRX Command can be reached there too. The card says which port it is on, or why it cannot come
on this server (no port in its network, an address already in use). Ending the pair takes it off both servers.

**Switch over and hand back.** **Switch over** hands the work to the standby on purpose (a drill, or before an
update); it waits until the standby has every change. **Hand back** returns it to the primary, or turn on *Hand the
work back to the primary by itself*. **End the pair** (on either server) leaves both on their own: the active one
keeps serving; the standby keeps its copy but serves nothing new until it restarts, so if both have the gate role,
change the standby's gate addresses first.

## Availability

The **Availability** page (Server section) reports a month at a time: each role's uptime, its outages, every incident,
and every takeover and switchover. Pick the month at the top; the current one runs up to now. Each server keeps its
record for a year.

* **A role is down** while its server is not running (a restart, a power cut), while a critical alert about it is open,
  and in the gap a takeover leaves (from the moment the active server fell silent until the standby serves). Time on
  standby, and time before the role was on the server, count neither way.
* **In a pair** the report puts both servers' records together, so a role counts as up while either server serves it:
  a takeover costs only its gap. When the other server does not answer, the page says so and shows this server's half.
* **The bars** show each role's month: green up, red down (always wide enough to see; point at one for when, how long
  and why), gray not recorded or on standby. Below them: each outage with why, the incidents (warnings and critical
  alerts, with how long each lasted), and the takeovers and switchovers (click one for what happened, step by step).
* **In FBRX Command** too, when the server's alerts go there ([Alerts](#alerts)): the server that serves sends the
  month's report every hour, and Command's **Availability** page shows it with the organization's other servers.

## The hardware map

*Hardware map* draws the server as it is wired: the processor sockets (NUMA nodes) with their cores on top, and the
devices on each socket's PCIe lanes below (network ports, disk controllers, USB, display), with their link width and
speed. Lines show the data moving right now, in (received, read) and out (sent, written), thicker and faster as more
moves. Cores glow by how many device interrupts they handle.

**Changing where data goes:**

* **A device's interrupts.** Drag a device onto a socket or a single core (or use the buttons under it) to choose which
  processors handle its interrupts, which is where its data is first handled. Keep a fast network card's interrupts on
  the socket it is plugged into, and away from cores busy virtual machines run on. FBRX Virtual remembers the
  placement and puts it back after every restart. `irqbalance` moves interrupts on its own; turn it off from the page
  when you place them by hand.
* **A virtual machine's processors.** Drag a pinned machine onto a socket or core, or set its processors on its
  *Hardware & placement* tab: it then runs only there (moved right away, kept for later starts).
* **Device passthrough.** Give a PCI device (a network card, a disk controller, a graphics card) to one virtual machine,
  which then uses it directly at full speed. Needs VT-d and the IOMMU (the installer turns it on; reboot once). Never
  give away the network port you reach the console through.

On a computer without a Linux hardware view (development, the simulated mode) the page shows a sample server.

## Server & BIOS (Redfish management controllers)

*Server & BIOS → Connect*: enter the controller's address, check the certificate it presents (compare its fingerprint
with the one on the controller's own web page, usually under its network or SSL settings), trust it and sign in. From then on FBRX Virtual
talks only to that exact controller, and keeps the password encrypted.

* **Health & power:** model, service tag, BIOS and controller firmware, temperatures, fans, power use; turn the server
  on, shut it down, restart or force it (the page reminds you every virtual machine stops with it).
* **BIOS settings:** every setting by group, with the maker's names, choices and help. Changes are **staged** and applied
  by the server at its next restart (some controllers do this through a configuration job, which the page lists).
  *Apply at next restart* or *Apply and restart now*; *Throw them away* cancels staged changes. *Next start: BIOS setup*
  boots into the setup screen once (see it through the controller's remote console).
* **Event log:** the hardware event log (memory, power supply, fan and temperature events).

## Terminal

*Server → Terminal* (administrators only) is the server's own shell in the browser: bash as root on its Debian, the
same as sitting at the server's keyboard or signing in over SSH. It opens in your home folder (`/root`), sees the whole
system, and runs every command line tool on the server, `fbrx-server` and `fbrx-gate` included.

* **Ctrl+C** stops the running command. With text selected, Ctrl+C copies it instead (Ctrl+Shift+C always copies).
* **Paste** types the text on your clipboard into the shell; **Ctrl+Shift+V** (Cmd+V on a Mac) does the same from the
  keyboard. Over plain HTTP some browsers keep the clipboard to themselves: then the keyboard shortcut is the way.
* The terminal follows the size of the window; **Full screen** gives it the whole screen.
* **End session** closes the shell, and so does `exit`. Closing the tab or signing out ends it too: nothing keeps running
  after you leave (start long jobs with `systemd-run` or in `tmux` if you need them to carry on).
* Up to four terminals can be open on a server at once.

Every session is in *Audit & apps* (who opened it, when, and for how long), and what was on the screen is recorded on
the server in `/var/lib/fbrx-virtual/terminal`, readable by root only and kept 30 days. What you type without it being
shown, such as a password, is not in the recording.

The terminal is on with FBRX Server. To turn it off, add `FBRX_V_TERMINAL=off` to the settings below and restart the
service; FBRX Virtual installed some other way has it off unless you set `FBRX_V_TERMINAL=on`.

## Everyday commands

```
fbrx-server status                 where the console is, service and hypervisor state, certificate fingerprint
fbrx-server doctor [--fix]         every service this server's roles need, on and running; --fix switches on what is off
fbrx-server roles [add|remove|set] this server's roles, and changing them (above)
fbrx-server update [check|commit|rollback]   updating FBRX Server (below)
fbrx-server setup-code             the first-time setup code
fbrx-server logs [-f]              FBRX Virtual's log
fbrx-server logs ai [-f]           the FBRX core's log (agent, FBRX Mesh, Mesh Assist)
fbrx-server restart                restart FBRX Virtual (virtual machines keep running)
fbrx-server restart ai             restart the FBRX core
fbrx-server command                FBRX Command (command role): address, certificate, setup token until set up
fbrx-server logs command [-f]      FBRX Command's log
fbrx-server restart command        restart FBRX Command (computers reconnect by themselves)
fbrx-server users                  who may use the console
fbrx-server reset-password <user>  a new password for someone locked out (their sign-in here)
fbrx-server create-admin [name]    another administrator (itadmin unless you name one)
fbrx-gate help                     FBRX Gate's own commands (gate role, see GATE.md)
```

## Updating FBRX Server

```bash
sudo fbrx-server update check     # is there a newer FBRX Server? If so: downloaded, checked, unpacked, ready
sudo fbrx-server update           # what runs, what is ready to install, what came before
sudo fbrx-server update commit    # install it
sudo fbrx-server update rollback  # back to the version before the last update
```

* **check** reads the release list (`release.json` in the FBRX repository, its `server` entry) and, when it names a
  newer version, downloads the bundle from the GitHub release, compares it with its published SHA-256 (refusing it if
  they differ, or if there is none) and unpacks it into `/var/lib/fbrx-server-update/staged`. Nothing that runs
  changes. `--file <fbrx-server-x.y.z.tar.gz>` uses a bundle you brought along instead (a USB stick, or the copy inside
  FBRX Endpoint's installer); `--force` gets a version ready that is not newer (to repair, or to go back on purpose).
  `FBRX_SERVER_UPDATE_URL` in `/etc/fbrx-virtual/fbrx-virtual.env` points it at another release list.
* **commit** keeps the running version aside (its programs, settings, service files and databases; virtual disks,
  ISOs and AI models are never touched by an update), then runs the new version's own installer with this server's
  roles, port and settings. Virtual machines keep running and the gate keeps routing; the console and the AI role
  restart. If the installer fails, or the console does not answer within a minute and a half, the server goes back to
  the version it had by itself, and the new one stays ready to try again. The whole run is logged in
  `/var/log/fbrx-server-update.log`.
* **rollback** puts the kept version back, its databases included (changes made in the console since the update go
  back with them).

**A pair updates with no downtime.** On the server that serves, open **Availability → High availability** and click
**Look for an update and install it on both** (under **Update both servers**): both servers get the newest version
ready, the standby is updated first and comes back as the standby, the work is switched over to it, then the other
server is updated in turn (with **hand back by itself** on, it gets the work back a little later). The card shows each
step; if one fails, the update stops and the server that serves goes on serving. `update commit` on its own refuses to
update the server that serves a pair (the other server would take over while it restarts): use the card, or switch over
first.

`fbrx-server status` says when an update is ready. A server installed before `update` existed (FBRX Server 0.1.0,
where `fbrx-server` has no `update`) updates by hand once, with the newest bundle, then with these commands from then
on. A new server with nothing on it yet is quicker to install again from the newest ISO.

```bash
curl -fsSLO https://github.com/samfoxhuntress/FBRX/releases/download/v2.6.1/fbrx-server-1.5.1.tar.gz
curl -fsSLO https://github.com/samfoxhuntress/FBRX/releases/download/v2.6.1/fbrx-server-1.5.1.tar.gz.sha256
sha256sum -c fbrx-server-1.5.1.tar.gz.sha256  # says OK, or stop here
tar -xzf fbrx-server-1.5.1.tar.gz
sudo bash fbrx-server-1.5.1/install.sh        # keeps the roles, port and settings this server has
sudo fbrx-server doctor
```

(The newest version and its address are in the `server` entry of FBRX's `release.json`.)

A server on 0.1.1 or later needs none of this: `sudo fbrx-server update check`, then `sudo fbrx-server update commit`.

No new ISO is needed for this, or for any update: the ISO is only for a server's first install.

## Settings

`/etc/fbrx-virtual/fbrx-virtual.env` (restart the service after a change):

| Variable | Default | |
| --- | --- | --- |
| `FBRX_V_PORT` | `9443` | Console port. |
| `FBRX_V_DATA_DIR` | `/var/lib/fbrx-virtual` | Database, certificate, keys. |
| `FBRX_V_IMAGES_DIR` / `FBRX_V_ISOS_DIR` | `…/images`, `…/isos` | Virtual disks and the ISO library (libvirt pools `fbrx-images`, `fbrx-isos`). |
| `FBRX_V_TLS` | `self-signed` | `off` serves plain HTTP (only behind a reverse proxy). `FBRX_V_TLS_CERT` + `FBRX_V_TLS_KEY` use your own certificate. |
| `FBRX_V_TLS_NAMES` | | Extra names for the self-signed certificate. |
| `FBRX_V_SESSION_HOURS` | `12` | How long a sign-in lasts. |
| `FBRX_V_MAX_UPLOAD_GB` | `32` | Largest ISO. |
| `FBRX_V_DRIVER` | `libvirt` | `simulated` pretends (no virtual machines really run). |
| `FBRX_V_LIBVIRT_URI` | `qemu:///system` | |
| `FBRX_V_DOMAIN_TYPE` | | `qemu` forces software emulation (nested setups). |
| `FBRX_V_CORE_URL` | `http://127.0.0.1:47821` | The FBRX core's Local API (ai role). |
| `FBRX_V_CORE_TOKEN_FILE` | `/var/lib/fbrx-core/console.token` | Where the core writes the console token. |
| `FBRX_V_ROLES` | `virtual` | The server's roles, comma separated (the installer writes it); the console shows what is there. |
| `FBRX_V_GATE_WAN` / `FBRX_V_GATE_LAN` | `eth0` / `eth1` | The gate's ports, for its starter configuration. |
| `FBRX_V_GATE` | `linux` | `simulated` pretends (nothing on the computer changes). |
| `FBRX_V_GATE_FIRST` | | `commit`: put the starter configuration in place at the first start (the installer sets it). |
| `FBRX_V_GATE_MANAGE_WAN` | | A private network on the internet side allowed to reach the console and SSH. |
| `FBRX_V_GATE_LAN_ADDRESS` | | Your network's addresses in the starter configuration (default: 192.168.1.1/24, or the next free choice clear of the internet side's). |
| `FBRX_V_GATE_WAN_ADDRESS` / `FBRX_V_GATE_WAN_GATEWAY` | | A fixed internet address in the starter configuration (both, or DHCP). |
| `FBRX_V_FILES` | `linux` with FBRX Server | `simulated` pretends: shares and backups are folders in the data folder. |
| `FBRX_V_FILES_DIR` | `/srv/fbrx-files` | The file server's share folders. |
| `FBRX_V_COMMAND_URL` | `http://127.0.0.1:8788` | FBRX Command's local-only address (command role), where the console checks on it. |
| `FBRX_V_TERMINAL` | `on` with FBRX Server | `off` removes the Terminal; `on` turns it on elsewhere (Linux only). |
| `FBRX_V_TERMINAL_RECORD` | | `off`: do not record terminal sessions. |
| `FBRX_V_TERMINAL_KEEP_DAYS` | `30` | How long terminal recordings are kept. |

`/etc/fbrx-core/fbrx-core.env` (ai role; `sudo systemctl restart fbrx-core` after a change): `FBRX_SERVER_ROLES`, the
roles this server announces (the installer writes it). Everything else about the core is set from *AI* and *Mesh*.

## Security

* HTTPS with a certificate checked by fingerprint; sessions are random tokens stored hashed; passwords are scrypt
  hashes; sign-in is rate limited; the browser screen and the terminal use one-time tickets (30 seconds, one use).
* The terminal is for administrators only, audited and recorded. On FBRX Server each terminal runs as a systemd service
  of its own (outside the console's sandbox, so it sees the whole system) and is stopped when its browser tab goes.
* The service runs as root because it drives the system hypervisor, moves interrupts and hands devices to machines;
  systemd keeps home folders and kernel modules out of its reach.
* virsh is called with argument lists (never a shell), and names, addresses and processor lists are checked before
  they reach it.
* The management controller's password is encrypted with a key kept in the data folder (`keys/master.key`, mode 600),
  and so are the passwords backups use for other devices. File server accounts have no login on the server, and their
  passwords are kept by Samba only.
* The FBRX core (ai role) runs unprivileged and sandboxed by systemd (read-only system, only its data folder
  writable); see [AI and Mesh](#ai-and-mesh-the-ai-role) for how the console reaches it.
* FBRX Command (command role) runs unprivileged and sandboxed the same way, as its own `fbrx-command` account; its
  secrets file is readable by root only, and the console reads its status on a port only this computer reaches.
* Fabrix on your network signs people in with a cookie only its own page reads (a phone's browser keeps it, scripts
  cannot), separate from the console's sessions; it refuses requests another website makes a browser send, and checks
  on every request that the person still may use Fabrix.

## API

All under `/v1`, with `Authorization: Bearer <token>` from `POST /v1/auth/login`.

| | |
| --- | --- |
| `GET /setup`, `POST /setup`, `POST /auth/login`, `POST /auth/logout`, `GET /auth/me`, `POST /auth/password` | Setup and sign-in |
| `GET/POST /users`, `PATCH/DELETE /users/:id`, `GET /audit` | Users and the audit log (administrators) |
| `GET /host` | The server, the hypervisor and warnings |
| `GET/POST /vms`, `GET/PATCH/DELETE /vms/:id`, `POST /vms/:id/power` | Virtual machines |
| `GET/POST /vms/:id/snapshots`, `POST …/:name/revert`, `DELETE …/:name` | Snapshots |
| `POST /vms/:id/console` → ticket, WebSocket `/vms/:id/console/ws?ticket=` | The screen (VNC) |
| `GET/POST /auth/app-tokens`, `DELETE /auth/app-tokens/:id` | Apps with read-only access (administrators; an app may give its own up) |
| `GET /troubleshoot` | The network as the server sees it, for troubleshooting: the server's warnings, FBRX Gate and FBRX MiniDome (viewers) |
| `GET /host/terminal`, `POST /host/terminal` → ticket, WebSocket `/host/terminal/ws?ticket=&cols=&rows=` | The server's shell (administrators): binary frames are the screen both ways, a text frame `{"type":"resize","cols":…,"rows":…}` sets the size |
| `POST /vms/:id/hostdevs`, `DELETE /vms/:id/hostdevs/:address` | Device passthrough |
| `GET /storage/pools`, `GET/DELETE /storage/pools/:pool/volumes[/:name]` | Storage |
| `GET /isos`, `PUT /isos/:name` (upload), `POST /isos/download`, `DELETE /isos/:name` | ISO library |
| `GET/POST /networks`, `DELETE /networks/:name` | Networks |
| `GET /hardware/topology`, `GET /hardware/flows`, `PUT /hardware/devices/:address/irqs`, `PUT /hardware/irqs/:irq`, `PUT /hardware/irqbalance` | Hardware map |
| `GET/PUT/DELETE /bmc`, `POST /bmc/probe`, `GET /bmc/system`, `/sensors`, `/logs`, `POST /bmc/power`, `POST /bmc/boot-to-setup`, `GET/PATCH /bmc/bios`, `DELETE /bmc/bios/pending` | Server management |
| `GET /files`, `PUT /files/mode`, `PUT /files/vm/autostart`, `POST /files/shares`, `PUT/DELETE /files/shares/:name`, `POST /files/accounts`, `PUT /files/accounts/:name/password`, `DELETE /files/accounts/:name`, `PUT /files/priority`, `POST /files/gate`, `POST /files/backups`, `PUT/DELETE /files/backups/:id`, `POST /files/backups/:id/run`, `POST /files/backups/:id/stop` | The file server (files role): administrators set it up, operators start and stop backups, viewers look |
| `/gate/…` | FBRX Gate (gate role): see [GATE.md](GATE.md#api) |
| `/dome/…` | FBRX MiniDome (minidome role): see [MINIDOME.md](MINIDOME.md#api) |
| `GET /core`, `POST /core/call` `{ method, params }` | The FBRX core (ai role): `system.status`, `settings.get`, `ai.providers`, `mesh.status`, `mesh.assist.helpers`, `mesh.assist.sessions`, `approvals.list` (viewers); `mesh.assist.send`, `mesh.assist.followUp`, `mesh.assist.cancel`, `approvals.resolve` for Mesh Assist (operators); `settings.update` (Mesh Assist and AI provider settings), `vault.set` (provider keys), `vault.list`, `ai.models`, `mesh.setEnabled`, `mesh.rename`, `mesh.startPairing`, `mesh.cancelPairing`, `mesh.pair`, `mesh.removeDevice`, `mesh.setPermissions` (administrators) |

## Your servers in FBRX Endpoint

*Lab → FBRX Server → Your servers* keeps the servers you manage: FBRX Server's console (port 9443) or any other web
page a server or device has (a NAS, another hypervisor, a management controller). FBRX Servers paired on FBRX Mesh
are offered there. *Open* shows the console inside FBRX, in a browser of its own:

* its sign-ins, cookies and storage are kept apart from everything else in FBRX, and the page cannot reach FBRX
  itself (no FBRX bridge, no Node.js, only clipboard writes and full screen allowed);
* a certificate a public authority vouches for opens straight away. FBRX Server's own certificate is shown the first
  time with its fingerprint to compare with the server's (`fbrx-server fingerprint`); once trusted, FBRX accepts
  exactly that certificate at exactly that address and port, and stops with a warning if the server ever presents
  another one;
* links to the same server open in place (back, forward and reload in the bar); anything else opens in your own
  browser, as does the button at the end of the bar.

**Remote desktop.** An FBRX Server (a saved server on port 9443) opens as a remote desktop: its console, with the
dashboard, the roles and every virtual machine's screen, and **Terminal**, a command line on the server over SSH under
the console (the host key is confirmed the first time, and a password can be kept encrypted in the vault). **Full
screen** fills the screen with it, and **In a window of its own** gives the server a window beside FBRX. Away from home,
connect [FBRX VPN](VPN.md) first: the bar shows *FBRX VPN* when the server is reached through your gate, and a server
that does not answer offers to connect it. When the server is the gate itself, its console, SSH and FBRX Mesh answer VPN
devices while the gate's VPN has full access (the default). The server has no graphical desktop of its own yet; the
console is its screen.

**Let Fabrix look.** On an FBRX Server in *Your servers*, **Let Fabrix look** lets Fabrix check the network through it
when you ask it to troubleshoot: FBRX Gate (its internet side: link, address and router; your networks, DHCP and DNS;
a change waiting to be confirmed; problems it found) and FBRX MiniDome (whether its sensors work, and the worst open
findings). An administrator of the server signs in once. The server then gives this computer read-only access: it can
look at everything above but never change anything, and it never sees keys or passwords. The password you typed is
not kept; the access is, in your vault (unlock it if FBRX asks). **Stop** gives the access back. On the server,
*Audit & apps → Apps with access* lists every computer that may look, when each last did, and **Revoke**s any of them.

## FBRX Server inside FBRX Endpoint (for now)

Until FBRX Server has its own download page, the FBRX Endpoint installers carry it: the installer ISO, the bundle and
the guides, under *Lab → FBRX Server* in the app (copy them to Downloads, check them against the fingerprints taken
when the installer was made, read the guides). A copy you build with **Install FBRX OS** carries the bundle and guides,
and the ISO too when the `fbrx-server-iso` download (the zip, or the .iso) is in your Downloads folder; `--no-server`
leaves them all out.
