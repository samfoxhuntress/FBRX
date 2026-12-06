---
title: Keep your file shares going when a server stops
summary: With two FBRX Servers as a pair, the shares are copied as each file is saved, and people open them at one address whichever server serves.
product: FBRX Server
for: administrators
edition: blackhole
---

# Keep your file shares going when a server stops

When two FBRX Servers are a high-availability pair, the standby keeps a copy of the file shares: each file is copied
about a second after it is saved, with the share accounts and their passwords. Give the pair an address of its own and
people open the shares there: it is always on the server that serves, so when the standby takes over, nothing changes
for them.

## Before you start

* Pair the two servers (**Availability → High availability** in the console's menu: **Make a pairing code** on the
  standby, **Pair with a standby** on the other).
* Give both servers the files role (**Roles**), and set up the shares and accounts on the active one (**File server**).
* Give the standby at least as much room for the shares as the active one has.

## Check that the shares are copied

1. On the active server, open **Availability → High availability**.
2. Under **What** the standby **has**, **File shares** shows **Up to date** once the standby has every file. While files
   are on their way it says how many, and for how long.

![File shares up to date on the standby](img/ha-shares-copied.png)

## Give the pair an address of its own

1. Choose an address nobody else uses, in the network both servers are on (for example `192.168.1.20/24`, with its
   size).
2. On either server, open **Availability → High availability** and type it in **The pair's address**. Click **Save**:
   both servers take it.
3. The card says it is on the server that serves, and the port it is on.

![The pair's address, on the server that serves](img/ha-pair-address.png)

On the standby, the same card says the address is on the other server now, and where it comes on a takeover.

![The pair's address, seen from the standby](img/ha-pair-address-standby.png)

## Tell people where the shares are

The **File server** page now shows each share at the pair's address. Copy it from **Open it as** and give it to people:
`\\192.168.1.20\office` on Windows, `smb://192.168.1.20/office` on a Mac (Finder: **Go → Connect to Server**).

![The shares, at the pair's address](img/ha-shares-open-as.png)

> **Good to know:** on a takeover the standby offers the shares a few seconds later. A file someone was saving at that
> moment is as it was last saved, never half written. Ending the pair takes the pair's address off both servers.
