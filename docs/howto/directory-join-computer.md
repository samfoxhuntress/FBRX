---
title: Join this computer to your organization's directory
summary: Get your organization's accounts on this computer, from your FBRX Server's directory, with a join code.
product: FBRX Endpoint
for: administrators
edition: essentials
---

# Join this computer to your organization's directory

When your organization keeps everyone's accounts in the FBRX directory on an FBRX Server, each computer joins it once.
From then on the computer has the right people's accounts, the right administrators and the password rules, and keeps
them up to date. You need a **join code** from whoever runs the server (Directory, **New join code**) and administrator
rights on this computer.

## Join

1. In FBRX, open **Settings → Directory**.
2. Type the server's address (its name or IP address, as you open its console) and click **Look it up**.
3. The first time, compare the certificate it shows with the one in the server's console, and click to trust it.
4. Type the **join code** and click **Join**.

![Joining the directory in Settings](img/endpoint-directory-join.png)

## Apply the changes

The directory's accounts wait on this computer until someone with administrator rights applies them.

1. In **Settings → Directory**, **Changes for this computer** lists what will happen: accounts made, administrators set,
   accounts turned off.
2. Click **Apply changes**. The system asks for an administrator's password (its own prompt, not FBRX's).

FBRX looks for new changes every 15 minutes (or click **Look for changes**). Accounts are never deleted here: someone
who leaves is turned off, and their files are kept.

## Each person's first sign-in

People sign in to this computer with their account name and the password their IT team gave them. The computer then
asks them to choose their own password, which from then on is this computer's.

## Leave the directory

**Settings → Directory → Leave** stops this computer following the directory. The accounts stay as they are; to join
again, you need a new join code.
