---
title: Give everyone one account with the FBRX directory
summary: Add people once on your FBRX Server, choose what each may do, and give them accounts on your computers.
product: FBRX Server
for: administrators
edition: blackhole
---

# Give everyone one account with the FBRX directory

The FBRX directory on your FBRX Server holds everyone's **one account**. With it, a person signs in to the server's
console (if you let them), to Fabrix on their phone, and to the computers you choose, as one account everywhere.

## Add a person

1. In your FBRX Server's console, open **Directory** (Server section).
2. Under **People**, click **Add a person**.
3. Fill in:
   * **Account name**: what they type to sign in (small letters, numbers, `-` or `_`).
   * **Full name** and a **Password** (at least 12 characters, with capitals, small letters and numbers).
   * **This console**: what they may do in the server's console: administrator, operator, viewer, or nothing.
   * **May use Fabrix on your network**: Fabrix on their phone and tablet.
   * **Groups**, and the **Computers** they get an account on (every computer, or the ones you pick).
4. Click **Add**.

![Adding a person](img/directory-add-person.png)

Each person shows in **People** with what they may do. The pencil changes it; the bin removes the person (their
accounts on computers are turned off, and their files kept).

![People in the directory](img/directory-people.png)

## Groups and administrators

* **Administrators** is built in: its members are administrators of the computers they have an account on.
* Add your own groups (`accounting`, `lab`): each is made on the computers, with its members in it.

## Join your computers

1. Under **Computers**, click **New join code**. Give it a label and how many computers it joins (it works for a week).
2. On each computer, in FBRX OS: **Settings → Directory**, pick your server and type the join code.
3. Someone with administrator rights on that computer applies the directory's changes there (the system asks for their
   password). The computer then shows here, with whether its accounts are in place.

![A new join code](img/directory-join-code.png)

![Computers that joined](img/directory-computers.png)

## Passwords

* Each computer starts a person with the password you set, and asks them to choose their own, which from then on is
  that computer's.
* A new password here is their new sign-in on the server, and a new first password on their computers.
* The **password rules** (length, age, lockout) are in Directory too, for every computer that joins.
