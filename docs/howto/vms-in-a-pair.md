---
title: Keep your virtual machines running when a server stops
summary: With two FBRX Servers as a pair, each virtual machine is copied to the standby a few seconds behind, and started there in the order you choose when it takes over.
product: FBRX Server
for: administrators
edition: blackhole
---

# Keep your virtual machines running when a server stops

When two FBRX Servers are a high-availability pair, the standby keeps a copy of each virtual machine: its disks a few
seconds behind, with its settings. If the active server stops, the standby starts the machines that were running there,
from their copies, in the order you choose. A switchover moves them without losing anything.

## Before you start

* Pair the two servers (**Availability → High availability** in the console's menu: **Make a pairing code** on the
  standby, **Pair with a standby** on the other).
* Give both servers the `virtual` role (**Roles**). Make and change the machines on the active server.
* Give the standby at least as much room in its images folder as the active one uses.

## Check that the machines are copied

1. On the active server, open **Availability → High availability**.
2. Under **What** the standby **has**, **Virtual machines** shows **Up to date** once the standby has a whole copy of
   each machine. The first copy of a big disk takes a while; after it, only what changes goes. If a machine cannot be
   copied, its name and why show under the line.

![Virtual machines up to date on the standby](img/ha-vms-copied.png)

## Choose the order they start in

When the standby takes over, a database or a directory may need to be running before the machines that use it.

1. On the active server, open the machine (**Virtual machines**, then its name) and its **Settings**.
2. In **CD drive and start-up**, pick its **Order on a takeover**: 1 starts first, then 2, and so on. Machines without
   one start after them, by name.
3. Under **Then wait**, give it time to be ready before the next one starts.

![A machine's order on a takeover, and the wait after it](img/ha-vm-order.png)

## Optional: copy on a schedule, and wait before taking over

On the active server, open **Availability → High availability**, then **Settings**:

1. **Copy the virtual machines**: keep **Continuously**, or pick **Every…** (minutes) or **At set times** (times like
   `02:00, 13:00` and the days). Click **Save**. A takeover then starts each machine from its last copy; a switchover
   still sends everything first.
2. **Take over after**: how long the active server can be silent before the standby takes over by itself. A few
   **minutes** rides out a restart of the active server without moving the machines. Click **Save**.

![When the machines are copied, and how long before a takeover](img/ha-vm-schedule.png)

## Try it

1. On the active server, open **Availability → High availability** and click **Switch over**.
2. Each machine shuts down, the standby gets it as it was left, and starts it: the steps of the switchover say what
   happened to each. **Hand back** when you are done.

> **Good to know:** on a takeover each machine starts as it was a few seconds before the server stopped, like after a
> power cut. Machines that were off stay off. A snapshot stays on the server that took it. In a pair, the server that
> serves starts the machines that **start with the server**, not each server as it boots.
