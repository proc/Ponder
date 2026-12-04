# Ponder in a browser, over Tailscale

Ponder can be opened from your other devices – a laptop, a tablet, a phone –
in a browser, over your [Tailscale](https://tailscale.com) network. It is
the same Ponder, running on the computer it is installed on: the same game,
engines, Lichess account and settings, shown in a browser tab.

## Turn it on

1. Tailscale must be installed and connected on the computer running Ponder.
2. In Ponder: **Settings → Web**, switch on *Open Ponder in a browser, over
   Tailscale*.
3. Open the **Address** shown there (for example
   `http://my-computer.tailnet-name.ts.net:8372/`) on another device that is
   on the same tailnet.

It is off until you turn it on. The port can be changed in the same place.

## Signing in

Tailscale knows which person every connection on the tailnet belongs to,
and Ponder asks it. The sign-in page shows who Tailscale says you are, with
one button to continue and no password.

- **You** – the Tailscale account the computer is signed in to – may always
  sign in.
- **Others** on your tailnet may if their Tailscale login (such as
  `name@example.com`) is listed under *Who may sign in*.
- Tagged devices, which have no person behind them, are never let in.

Someone signed in can do what you can in the window: play, run engines and
tournaments, use your Lichess account and AI keys. Add only people you
would hand the computer to. Taking a login off the list signs it out.

### With a password

A password can be set as well, under **Settings → Web → Sign in with a
password** (8 characters or more). Then:

- Ponder is also reached from your **local network** (Wi-Fi), at the *On
  your network* address shown there, by devices that are not on the tailnet.
  It no longer needs Tailscale to be running.
- Anyone who knows the password gets in, from the local network or the
  tailnet. The Tailscale accounts listed still get in without it.
- After 5 wrong passwords an address is shut out for a quarter of an hour.
- Changing or removing the password signs out everyone who used it.
  Removing it puts Ponder back on the tailnet only.

Outside Tailscale the page is plain `http://`: the password and everything
else cross the network unencrypted, so use it on networks you trust, and do
not forward the port to the internet. Ponder keeps only a salted hash of the
password (in `web.json`), never the password.

Sign out under **Settings → Web** in the browser. A sign-in lasts 30 days,
or until Ponder is closed.

## How it is kept to the tailnet

- Without a password, the server listens only on the computer's Tailscale
  addresses, not on your Wi-Fi or the internet. (With one, on all of them:
  see above.)
- Every request is checked with Tailscale (`tailscale whois`) for who sent
  it, as well as for the sign-in.
- Requests under another site's name, or sent from another site's page, are
  refused.

Traffic between tailnet devices is encrypted by Tailscale; the address is
plain `http://` inside it.

## What is different in a browser

- **Files** – *Open PGN*, test positions, tournament openings and the
  puzzle file are chosen on the device in your hand and sent to the
  computer. *Save Game* downloads the PGN.
- **Done on the computer only** – adding engines and choosing their files,
  choosing where the database, tournament games, exports and binpacks are
  written, the match report window, signing in to Lichess, music from a
  folder, and Settings → Web itself.
- **Voice commands** and reading the clipboard need an `https://` page, so
  they are left to the window. Paste asks for the text instead.
- **Settings and history** – a browser starts from the window's: its
  appearance, layout, match history, puzzle results and every other
  setting, as they are when the page is opened. What you change in the
  browser is saved to the computer too; the window itself takes those
  changes up the next time Ponder is started, and a page already open
  elsewhere does when reloaded.

## For developers

`app/web.js` is the server (in Electron's main process). It serves
`app/renderer/` and adds `renderer/web-bridge.js`, which gives the page the
same `window.board` that `preload.js` gives the window: calls go to
`POST /api/invoke`, which runs the `ipcMain.handle` handler of that name,
and events come back on `GET /api/events`. Handlers that open dialogs or
windows on the computer are listed in `HOST_ONLY` and refused. A handler
added to `main.js` and `preload.js` needs a line in `web-bridge.js` too.
