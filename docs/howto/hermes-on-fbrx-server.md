---
title: Let Hermes Agent answer your FBRX Server's chats
summary: Install Hermes Agent for your FBRX Server's AI and choose whose chats it answers, in the console, on phones and from computers.
product: FBRX Server
for: administrators
edition: blackhole
---

# Let Hermes Agent answer your FBRX Server's chats

If you use Hermes Agent, it can answer the chats on your FBRX Server: Fabrix's chat looks and works the same, and Hermes
does the work behind it. You choose whose chats it answers; everyone else keeps Fabrix's own agent.

## Before you start

* The server has the **ai** role, and you are one of its administrators.
* Hermes's model and keys: Hermes uses its own, not FBRX's.

## Install it for the server's AI

The server's AI runs as its own account, `fbrx-core`, so Hermes goes there, not in your own account.

1. In the console, open **Mesh & AI → Hermes Agent**. It says **not installed for the AI role**.
2. Open **Terminal** (or connect over SSH) and start a shell as the AI's account: `sudo -u fbrx-core -H bash`.
3. Install Hermes Agent there with its own installer, then set it up (its model and keys) until `hermes` works in that
   shell.
4. Back on **Hermes Agent**, choose **Look again**. It shows the version it found, or why Hermes does not start.

![Hermes Agent not installed yet, with the steps](img/hermes-on-server-install.png)

## Turn it on

1. In **Behind this server's chats**, choose **Hermes first, then Fabrix's own agent**. Fabrix's own agent answers
   whenever Hermes cannot.
2. Optional: a **Hermes profile** and a **Hermes model**. Empty uses Hermes's own defaults.
3. Under **Whose chats it answers**, choose **Administrators**, **People and groups you choose** (then tick them) or
   **Everyone who may chat here**.
4. Choose where: **Chats in this console**, **Chats on phones and tablets** and **Chats on their computers**. On their
   computers, it answers the people you chose when they are signed in on a computer in this server's directory that
   runs its chats on this server (Settings → Agent → Where your chats run on that computer).

![Hermes Agent on, for chosen people and groups](img/hermes-on-server.png)

## Good to know

* **Your chats** says whether Hermes answers yours. Offline chats always stay with Fabrix's own agent.
* Hermes runs as the server's AI account: it can look around the server but not change it as root, and anything it does
  through FBRX that needs a yes still waits for an administrator.
* In a high-availability pair, these settings go to the other server too. Install Hermes there as well: the pair's
  page says when the standby does not have it.
