---
title: Let Hermes Agent answer in Fabrix's chat
summary: Make Hermes Agent the primary, secondary or tertiary agent behind Fabrix's chat, in the same chat you use now.
product: FBRX Endpoint
for: everyone
edition: ultra
---

# Let Hermes Agent answer in Fabrix's chat

If you use Hermes Agent, it can answer when you chat with Fabrix: the chat looks and works the same, and Hermes does
the work behind it. You choose the order: Hermes first and Fabrix's own agent if Hermes cannot answer, or the other way
round.

## Before you start

* Install Hermes Agent on this computer and set it up (its model and keys), so that `hermes` works in a terminal.
* Optional, in **AI coordination**: connect Hermes to FBRX OS, so it can use FBRX's tools too (they go through FBRX's
  approvals, as always).

## Choose the agents

1. Open **AI models** (in the Command section).
2. In **Agents for the chat**, set **Primary** to **Hermes Agent (on this computer)**.
3. Set **Secondary** to **Fabrix's own agent**: it answers whenever Hermes cannot (not installed, or it fails).
4. FBRX shows whether it found Hermes, and which version. On Windows, Hermes's first starts after an install or an
   update can take up to a minute: FBRX waits for it.
5. If it says **New chats start offline**, choose **Start new chats online**. An offline chat stays with Fabrix's own
   agent: Hermes may use the internet, and an offline chat never does.
6. Optional: a **Hermes profile** and a **Hermes model**. Empty uses Hermes's own defaults.

![Agents for the chat, with Hermes Agent first](img/hermes-agents-for-the-chat.png)

## Chat as before

Ask in Fabrix's chat as you always do; under the message box, an online chat says **Hermes Agent answers in this
chat**. Hermes's answer shows as it writes it, each command it runs shows as a step, and under the answer the chat says
**Hermes Agent** and the model it used. A follow-up carries on in the same Hermes session, so Hermes remembers the chat.
Switch a chat to **Offline** and Fabrix's own agent answers it instead.

![A chat answered by Hermes Agent](img/hermes-answer.png)

> **Good to know:** Hermes works under its own settings: its model, its tools, and when it asks before running a command
> (in its `config.yaml`: `~/.hermes`, or `%LOCALAPPDATA%\hermes` on Windows). Automations, requests from other computers and answers-only chats stay with Fabrix's own
> agent.

## Go back

Set **Primary** to **Fabrix's own agent** and the others to **None**. Your chats stay where they are.
