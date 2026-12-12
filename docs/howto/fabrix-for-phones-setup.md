---
title: Turn on Fabrix for your organization's phones
summary: Give everyone in your directory Fabrix on their phones and tablets, from your FBRX Server.
product: FBRX Server
for: administrators
edition: blackhole
---

# Turn on Fabrix for your organization's phones

FBRX Server can serve Fabrix on a page of its own, made for phones and tablets. Everyone in your FBRX directory who may
use Fabrix signs in there with their one account. This takes a few minutes, on a server with the ai role.

## Turn it on

1. In your FBRX Server's console, open **Fabrix** (Server section), then **On your phone**.
2. Switch it on. It answers on port 443, the web's own, so phones need no port in the address.
3. The panel shows where to open it, with a QR code for a phone's camera.

![On your phone, in the server's console](img/fabrix-phone-console.png)

## Let your networks reach it (on a gate)

If the server is your FBRX Gate, the gate lets nothing in that it has no rule for.

1. In the same panel, click **Let them reach it**. It adds a firewall rule for each of the gate's networks, and the
   name `fabrix` (`fabrix.lan`), to the gate's changes.
2. Click **Review and commit**, check What If, and commit.
3. Phones on every network now open `https://fabrix.lan`. Nothing comes in from the internet.

On a server that is not a gate, phones open it at one of the server's addresses, and your own network's firewall decides
who reaches it.

## Choose who may use it

1. Open **Directory** (Server section).
2. In **People**, the **Fabrix** switch says who may sign in. Administrators and operators of the console set it.
3. Someone who is turned off, removed, or given a new password is signed out on every phone at once.

![People, with Fabrix for each](img/directory-people.png)

## What Fabrix does for each person

* People without access to the server's console get **answers only**: no tools, nothing changed, nothing from what the
  server's AI remembers.
* Operators and administrators get Fabrix as in the console. What needs a yes waits for an administrator, who can answer
  on the phone.

> **Phones warn once** about the server's own certificate. Tell people to tap through it, or give the server a
> certificate your devices already trust.

## Sign a phone out

In **On your phone**, the list at the bottom shows who is signed in on which device. **Sign out** ends that one.
