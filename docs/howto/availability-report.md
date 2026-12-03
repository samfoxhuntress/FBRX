---
title: See how available your FBRX Server was this month
summary: Each role's uptime, its outages with why, every incident, and every takeover and switchover, month by month.
product: FBRX Server
for: administrators
edition: blackhole
---

# See how available your FBRX Server was this month

FBRX Server keeps a record of each of its roles: when it was up, when it was down and why. The **Availability** page
turns it into a monthly report. With two servers as a high-availability pair, both count as one: a role is up while
either server serves it.

## Open the report

1. In the server's console, open **Availability** (Server section).
2. The current month shows, up to now. Pick another month at the top right.

The tiles at the top give the month at a glance: the role with the lowest uptime, how many outages there were (and the
longest), how many incidents, and how many takeovers and switchovers.

![The month at a glance](img/availability-tiles.png)

## Read each role's month

Each role has a bar for the month: green while it was up, red while it was down, gray while nothing was recorded (or
this server was the standby). A short outage is still drawn wide enough to see. Point at a red mark for when it was,
how long it lasted and why.

![Each role's month, with an outage explained](img/availability-roles.png)

A role counts as down while its server is not running (a restart or a power cut), while a critical alert about it is
open, and in the gap a takeover leaves: from the moment the active server fell silent until the standby serves.

## Look into what happened

1. **Outages** lists each time a role was down, with how long and why.
2. **Incidents** lists the warnings and critical alerts of the month, and how long each lasted.
3. **Takeovers and switchovers** lists each one; click it to see what happened, step by step.

![Each outage, with why](img/availability-outages.png)

![The takeovers and switchovers of the month](img/availability-events.png)

> **Good to know:** when the server's alerts go to FBRX Command, the report goes there too, every hour: Command's
> **Availability** page shows each of your servers. Each server keeps its record for a year. If the other server of
> the pair does not answer, the page says so and shows this server's half only.
