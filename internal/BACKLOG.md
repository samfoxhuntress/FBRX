# Backlog: reported, not yet looked into

Problems and asks Sam reports when there is no time to work on them yet. Each is picked up later, then moved into the
roadmap doc (see `ROADMAP.md`) or fixed and removed from here.

## Reported 2026-11-20 (FBRX OS 2.5.0, FBRX Digger 1.3.0)

1. **Sign in with an AI account people already pay for, no API key.** Researched (2026-11-24): see `AI_ACCOUNTS.md`.
   Only OpenAI has a program (Sign in with ChatGPT, a trial for commercial apps); Claude and Gemini forbid it, Grok is
   a partnership. Codex CLI now connects (step 2); Nous Portal works today as an OpenAI-compatible model (step 4).
   Sam is sending the Sign in with ChatGPT application (step 1, answers drafted); Codex second opinions (step 3) wait.

## Fixed, waiting for a release

* **Windows taskbar: FBRX Digger and FBRX View grouped under FBRX Endpoint's button** (Sam, 2026-11-30). Every app set
  Endpoint's Windows app identity (com.fbrx.os); each now sets its installer's own (com.fbrx.digger, com.fbrx.view), so
  each has its own taskbar button and pinned shortcut. Goes out with the next FBRX OS, FBRX Digger and FBRX View.
* **Digger said it needs Ultra on a Black Hole Edition computer** (Sam, 2026-11-30): Sam's Digger was older than 1.4.0,
  which reads the edition FBRX Endpoint 2.5.0 and later share with the family's apps. To check once Digger is updated.

## Released

* FBRX OS Beta 2.6.1 and FBRX Server 1.5.1 (2026-11-29, v2.6.1, from 2353add): FBRX Endpoint's chat on an FBRX Server
  (the server's whole agent, its questions answered here with Approve); Hermes Agent as the primary, secondary or
  tertiary agent behind Fabrix's chat; FBRX how-tos in the Library (by edition) and on the website; FBRX Server's one
  account per person in the directory and Fabrix on your network (the phone page, answers only for people who do not run
  the server, fabrix.lan on a gate); the calendar test's Windows fix. FBRX Digger 1.4.0 and FBRX View 1.0.0 unchanged.
  Went out with Sam's go on the release; Sam's look at the accounts, the phone page, the how-tos, Hermes and the chat
  on a server was asked for before it.

* FBRX OS Beta 2.6.0, FBRX Server 1.5.0, FBRX Digger 1.4.0 and FBRX View 1.0.0 (2026-11-29, v2.6.0, digger-v1.4.0 and
  view-v1.0.0, from cf25656): FBRX View (RDP and VNC drawn inside, SSH and Telnet tabs, .rdp and Remote Desktop Manager
  imports, quick commands, FBRX Server inside View with Black Hole Edition) and Open in FBRX View from Endpoint and
  Digger; FBRX Alerts in FBRX Command (who gets what, quiet hours, escalation, acknowledging in the console and in FBRX
  OS, the incident report); FBRX Server high availability part 1 (the pair, the third vote with FBRX Command, the copy,
  the gate taking over in about a second, Command in a pair). Went out with Sam's go on the release; Sam's look at the
  incident report, the High availability page and Command's third-vote card was asked for before it.

* FBRX OS Beta 2.5.1, FBRX Digger 1.3.1 and FBRX Server 1.4.6 (2026-11-26, v2.5.1 and digger-v1.3.1): model fallbacks
  and backup practice, closing the local model (the Closing window), the Linux keyring and Local API fixes from the
  Hermes setup on Ubuntu, AI apps' cancels, Hermes Agent's setup brought over, Codex CLI, FBRX Alert v1 (all-clears,
  signed webhooks, syslog), device console copy and paste, Digger in support mode; FBRX Server's Alerts page and a
  Terminal tab that fits. Sam's looks: the fallbacks card, backup practice, the Closing window and the server's
  Alerts page went out with Sam's go on the release.
* FBRX Server 1.4.5 (2026-11-25, server-v1.4.5, on its own between FBRX OS releases): Bridge a port, FBRX Time copies
  off the server, Ubuntu quick downloads and thin or thick disks, paced pastes. Sam to try the bridge (the ESXi port
  group must allow Promiscuous mode, MAC address changes and Forged transmits) and a long paste on a real VM.
