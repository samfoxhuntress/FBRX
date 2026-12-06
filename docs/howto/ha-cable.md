---
title: Copy over a cable between the two servers of a pair
summary: Plug a cable straight between the two FBRX Servers of a high-availability pair and they find it by themselves, then copy over it instead of your network.
product: FBRX Server
for: administrators
edition: blackhole
---

# Copy over a cable between the two servers of a pair

The two servers of a pair copy everything to the standby: the virtual machines' disks, the files in the shares and the
rest. With a network cable straight between them, that copying stays off your network, and the two still hear each
other if the network between them breaks.

## Before you start

* Pair the two servers (**Availability → High availability** in the console's menu).
* Each needs a free network port: one with nothing set up on it (no address of its own, not in a bridge).

## Plug it in

1. Plug a network cable into the free port of each server.
2. On either server, open **Availability → High availability**, then **Settings**. Within a few seconds **Cable between
   the two** shows the port on each server and the speed, and that the copies go over it. In **The pair**, the two are
   joined by **Cable** and **Network**.

![The cable found, and the copies going over it](img/ha-cable.png)

## Choose what the copies go over

In **Copy over**, pick:

* **The cable, else the network**: while the cable is down, the copies take the network (the default).
* **The cable only**: while it is down, copying waits; the page says the standby is behind.
* **The network**: the cable carries only the heartbeat.

> **Good to know:** no addresses to type: the two give each end of the cable an address of their own (in 169.254.0.0/16)
> and put it back after a restart. Pulled out or moved to other ports, the cable is looked for again. Turn off **Find a
> cable straight between the two by itself** to keep FBRX from using free ports.
