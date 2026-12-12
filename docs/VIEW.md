# FBRX View

FBRX View is FBRX's **remote desktop app**: every way into another machine in one window, in tabs. Windows computers
and servers (RDP), Macs and Linux desktops (VNC), and servers, switches, routers and firewalls (SSH and Telnet). It
runs on Windows, macOS and Linux, beside FBRX Endpoint, and comes with **Endpoint Ultra** (and Black Hole Edition).

## Connect

**Connections → New** (or a kind on the Start tab): choose the kind, then the address, and the port when it is not the
usual one (3389 for remote desktop, 5900 for screen sharing, 22 for SSH, 23 for Telnet).

* **Remote desktop (RDP)**: the user name (`name`, or `DOMAIN\name`) and its password. The desktop opens in a tab,
  drawn in View itself: no other program is needed. The other computer must allow remote desktop (on Windows:
  *Settings → System → Remote Desktop*; on Linux, XRDP).
* **Screen sharing (VNC)**: the password, if the computer asks for one (some also want a user name). If it asks while
  connecting, View asks you.
* **SSH and Telnet**: the device consoles, as in FBRX Digger, with the device guides and the device's identity checked
  the first time.

Each connection is kept in the list on the left; click one to connect again. **Find a connection** searches by name,
address, user or kind.

From FBRX Endpoint or FBRX Digger, **Open in FBRX View** on a remote desktop or screen sharing connection opens View
with that connection filled in; you connect from there.

**Import** (the arrow beside *New*) brings in connections from a Remote Desktop file (`.rdp`) or a Remote Desktop
Manager export (`.rdm`, XML): remote desktop, VNC, SSH and Telnet entries, with their names, addresses, ports and user
names (and the folder they were in, in the connection's notes). Passwords are never imported: View asks once, then keeps
them if you say so. Folders, web pages and other kinds of entries are left out, and View says how many.

## In a session

* **Keys → Ctrl+Alt+Del** and **Keys → Start key** (the Windows key) are sent to the other computer; the keyboard and mouse work as
  usual in the tab.
* **Actual size** shows the other screen pixel for pixel; **Fit** fits it to the tab.
* **Full screen** fills the screen with it; *Esc* leaves full screen.
* **Disconnect** ends it; a session that ends by itself, or cannot connect, says why, with **Reconnect**, and
  **Ask Fabrix** helps find out why when it will not connect.
* Every tab keeps its session while you look at another.
* **Quick commands** (console tabs): the commands you type often, saved once (*Edit quick commands*) and typed into the
  console with one click. They are typed without Enter, so you read them first and press Enter yourself.

## Copy, paste and files

* **The clipboard works both ways.** On a remote desktop, text and pictures you copy on either computer can be pasted
  on the other. Screen sharing (VNC) carries text: what you copy over there comes here, and what you copied here goes
  there when the pointer comes onto its screen.
* **Clipboard → Paste here** pastes what you copied on this computer into the other one.
* **Clipboard → Type it** types what you copied, key by key, up to 2,000 characters: for a sign-in screen, or anywhere
  that takes no paste.
* **Console tabs** (SSH and Telnet): **Paste** in the bar, Ctrl+V or right-click → Paste. Several lines ask first, since
  each line goes to the device as a command. Ctrl+C with text selected copies it.
* **Files, on a remote desktop**: drop files on its screen, or **Files → Send files…**, then open a folder over there and
  paste (Ctrl+V). The other way: copy files over there (Ctrl+C) and View offers **Save here**; they go in your
  Downloads folder, under *FBRX View*. Folders come as the files in them.
* **Files, over SSH**: on an SSH console, **Files** opens the other computer's folders beside the console, over the
  same connection (SFTP, with the login and the checked key the console uses). Open a folder (**Up** goes back), save a
  file here (the arrow: Downloads → FBRX View), **Send a file…** into the folder that is open, make a **New folder**,
  or remove a file or an empty folder (it asks first; a folder with things in it is never removed). Macs and Linux
  computers with SSH on get their files this way, beside screen sharing.
* Every file sent or saved is in the audit log (its name and size), and so is every connection.
* **An organization can turn the clipboard or files off** for View (Settings `view.clipboard` and `view.files`, from
  FBRX Command): the menus then say so.

## Passwords

With **Keep the password in the vault once it works** on, the password goes into the FBRX vault (encrypted on this
computer) after the first connection that works, and the connection opens without asking next time. A key on a
connection in the list means its login is saved. Passwords are never shown to Fabrix.

## How it stays safe

* View draws the remote screen itself, so it connects through a small relay inside View that listens on this computer
  only. Nothing gets through it without a one-time ticket View makes when you connect: one connection, to the computer
  you chose, used once and good for a minute.
* Remote desktop connections are encrypted (TLS), with Network Level Authentication when the computer asks for it, and
  the other computer's certificate is checked by View as a remote desktop app does. A computer that only offers old,
  unencrypted RDP security is refused.
* Every connection, refusal and end is in the audit log, with the address and the amount of data, never the
  password.

## FBRX Server

With **Black Hole Edition**, View has the **FBRX Server** page: your servers (their console and a command line, at home
or through FBRX VPN), letting Fabrix look at one, and setting up a new one. The servers saved in FBRX Endpoint come
along the first time View starts, with the certificate you trusted for each (sign in to each console again; Fabrix's
access to a server is set up again from View). FBRX Endpoint's FBRX Server page points to View, and keeps working
meanwhile. The installer ISO and bundle stay with FBRX Endpoint's installers for now.

## Fabrix in View

With FBRX Endpoint running on the same computer, View's Fabrix thinks with Endpoint's AI (nothing leaves the computer
for it). **Ask** in the top bar opens the chat; **Ask Fabrix** on a console tab shares that console with it, so it can
read what is on screen and help.

