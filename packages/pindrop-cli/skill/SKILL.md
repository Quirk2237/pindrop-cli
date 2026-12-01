---
name: pindrop
description:
  Work PinDrop feedback pins for this project using the pindrop CLI (or MCP tools
  if connected): create a review link from a live URL, list open pins, inspect a
  pin's context and screenshot, fix the underlying code, reply, and resolve. Use
  when the user says "Put PinDrop on my site", "fix pin 4", "check pins", "any
  feedback?", "what did the client say", or after deploying changes a reviewer
  was waiting on.
---

# PinDrop pins

PinDrop pins are numbered feedback comments anchored to a live page of this
project's deployed site. Prefer the `pindrop` CLI (compact output, zero context
bloat, works without restarting a session); PinDrop MCP tools (`pindrop_*`) are
equivalent when already connected.

## Setup & creating a review link

- `"Put PinDrop on my site"` (with or without a URL): run `pindrop create [url]`.
  If no URL is passed, `pindrop` checks the repo for a live URL; ask the user
  if none is found. Hand back the returned `shareUrl` and note that clients need
  no account or script tag.
- For apps behind a login: install the returned `embedSnippet` in `<head>` and
  pass `--mode script` (`pindrop create [url] --mode script`, or
  `reviewMode: "script"` via MCP) so the share link opens directly on the site.
- First-time login opens PinDrop in the browser automatically (`pindrop login`).
  Never ask the user to paste tokens or credit card details in chat.

## The fix loop

1. `pindrop pins` — lists open pins for this repo (auto-matches the project from
   git remote or folder name). If unmatched, ask which candidate project to use
   and pass `--project <shareId>`.
2. For `"fix pin N"`: `pindrop pin N` (add `--screenshot` when the fix depends
   on what the reviewer saw, then read the saved image path).
3. Fix the issue in the codebase and verify it. Mark it in progress while
   awaiting deploy: `pindrop mark N in_progress`.
4. Confirm the specific fix is live on the customer-facing production site
   (verified production deploy, live URL check, or the user's confirmation).
   Local fixes, passing tests, commits, pushes, previews, and staging do not
   qualify.
5. Only then resolve:
   `pindrop resolve N --comment "<one plain past-tense sentence>"`
   Hand back the printed pin link.

## Rules

- Never resolve a pin before its fix is confirmed live in production. If
  undeployed, leave it open or `in_progress` and report "Fixed locally; awaiting
  production deployment" in chat.
- Write resolve comments in plain language for non-technical clients (1–2 short
  past-tense sentences, no jargon or file paths).
- For `/try` demo sandboxes: run `pindrop sandbox claim <projectId> <claimCode>`,
  list open pins, and resolve each immediately with `--new-text "<replacement>"`
  (change no code).
- If the user asks "anything from the client?", run `pindrop pins` first.
- For teams sharing a repo, `.pindrop.json` (created with `pindrop link`) pins
  the repo to its PinDrop project without storing credentials.

<!-- pindrop-skill-managed: v2 -->
