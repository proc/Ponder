# Development

## Build and run

You need [Node.js](https://nodejs.org) 22.12+ and [Go](https://go.dev/dl/) 1.27+.

```sh
npm install
npm start        # builds the Go backend into ./bin, then opens the app
npm test         # the Go tests: move generation (perft), clocks, full games
```

The voice-command parser has tests of its own, which read legal moves from
the built backend: `npm run build:backend`, then `node --test 'test/**/*.test.js'`.

## Packaging

```sh
npm run package                                        # dist/Ponder-<platform>-<arch>/ (macOS: Ponder.app)
npm run package -- --zip                               # macOS: also a .zip
npm run package -- --arch=x64                          # for the other processor (arm64, x64)
npm run package -- --platform=win32 --arch=x64 --zip   # for Windows, from a Mac
```

The package holds the Go backend, the two bundled engines, the window's
files and the piece sets, and runs without Go, Node or the source. It is
for the system it is made on unless `--platform=` names another (`win32`,
`darwin`, `linux`). The first time, Electron for that system is downloaded.

- **Windows** packages made this way aren't code-signed, so SmartScreen
  warns before running them.
- **macOS** bundles are signed ad hoc: they run on the Mac that built them,
  but another Mac refuses them until they're signed with a Developer ID and
  notarized.
- **Icon** – made from `icon.svg`. After changing it, run
  `scripts/make-icons.sh` (needs librsvg and ImageMagick).

Settings, engines and the game database stay where they were.

## CI

GitHub Actions runs two workflows from `.github/workflows/`:

- **CI** (`ci.yml`), on every push and pull request: `go vet` (also for
  Windows and macOS), `go test ./...`, `npm ci`, `npm run build:backend`
  and `node --test 'test/**/*.test.js'`. It uses the Go version in `backend/go.mod` and
  Node 24 (the Electron packages need 22.12+).
- **Package** (`package.yml`), on a `v*` tag or when run by hand from the
  Actions tab: `npm run package -- --zip` for macOS (arm64 and x64),
  Windows x64 and Linux x64. Each zip is kept as an artifact of the run for
  14 days. On a tag they're also attached to a **draft** release for that
  tag. Nothing is published: publish the draft yourself on GitHub. A
  release that's already published is left alone.

Signing is skipped unless its repository secrets are set
(Settings → Secrets and variables → Actions). Without them macOS bundles
are signed ad hoc and Windows ones aren't signed, as with a local build.

| Secret | What it is |
| --- | --- |
| `MAC_CERT_P12` | Developer ID Application certificate and key, exported as .p12, base64-encoded (`base64 -i cert.p12`) |
| `MAC_CERT_PASSWORD` | The .p12's password |
| `APPLE_API_KEY_P8` | App Store Connect API key (.p8 contents) for notarization |
| `APPLE_API_KEY_ID` | That key's ID |
| `APPLE_API_ISSUER` | Its issuer ID |
| `WIN_CERT_PFX` | Windows code-signing certificate as .pfx, base64-encoded |
| `WIN_CERT_PASSWORD` | The .pfx's password |

macOS is signed when both `MAC_CERT_*` secrets are set. It is also
notarized when the three `APPLE_API_*` secrets are set as well. Windows is
signed when both `WIN_CERT_*` secrets are set. The workflow passes them to
`scripts/package.js` as environment variables. You can set the same ones
to sign a local build: `PONDER_MAC_SIGN_IDENTITY`, and optionally
`APPLE_API_KEY` (the .p8 file's path), `APPLE_API_KEY_ID` and
`APPLE_API_ISSUER`, on a Mac. On Windows, `PONDER_WIN_CERT_FILE` and
`PONDER_WIN_CERT_PASSWORD`.

## Code layout

```
app/                 Electron main process, preload and renderer (plain JS)
  renderer/vendor/   three.js (the 3D board), the Windows flag font and Vosk
                     (speech recognition for voice commands)
backend/             Go module
  chess/             rules: move generation, FEN, SAN, draw detection
  uci/               UCI engine process driver
  game/              game manager, players, clocks
  analysis/          the analysis engine, following the shown position
  pgn/               PGN reading and indexing of large files
  openings/          the embedded opening book
  lichess/           Lichess Bot API client and bot (fake/: stand-in server)
  cmd/basicengine/   the bundled "Ponder Basic" UCI engine
  cmd/randomengine/  the bundled random-move UCI engine
  main.go            JSON-lines server on stdin/stdout
svg/<theme>/         piece sets, one folder per theme: <color>-<name>.svg
scripts/             build helpers
test/                JavaScript tests (the voice-command parser)
```

The renderer talks to the backend through Electron IPC. The main process
relays JSON lines such as `{"id":1,"cmd":"move","args":{"uci":"e2e4"}}` and
forwards events such as `state`, `engineInfo`, `analysis` and `lichess`
back to the window.

The renderer's scripts are plain scripts (not modules), loaded in order
by `index.html`, and they share one global scope. If two of them declare
the same top-level `const`, `let` or `class` name, the browser runs none of
the second file. Everything that file sets up is then missing, with no
error in sight. `test/renderer-globals.test.js` fails on such a clash.
`load-guard.js`, the page's first script, shows a red banner at the top of
the window for any script that fails to load or stops with an error while
the page starts. The banner names the file, the error and the line.

## Trying Lichess without an account

The tests use a stand-in Lichess server, which you can run yourself:

```sh
cd backend && go run ./lichess/testdata/fakelichess -addr 127.0.0.1:8765
```

Set **Server** (Settings → Lichess) to `http://127.0.0.1:8765` and the token
to `test`. To try switching accounts, add `-others other=SecondBot`: the
token `other` then signs in as SecondBot. Add `-notbot` to sign in as a person instead: **Sign in with
Lichess** then works against it, and its lobby pairs you with a
random-moving player. Then, for example:

```sh
curl 'http://127.0.0.1:8765/_fake/challenge?from=Alice&limit=180&inc=2'   # challenge your bot
curl 'http://127.0.0.1:8765/_fake/autogame?white=maia1&black=SlowBot'     # a game to watch
curl 'http://127.0.0.1:8765/_fake/chat?game=ID&from=Kibitzer&text=Hello'  # say something (room=player for the players' room)
```

With `-notbot`, the Lichess home (Play) shows the fake account's ratings, the
games it has going, four players it follows (two online) and two
correspondence seeks in the lobby (`/lobby/seeks`). Correspondence seeks you
post are accepted and kept, but no game starts from them.

## Formerly "Board"

Ponder used to be called **Board**. The first time it starts under the new
name it brings your engines, Lichess settings and game database settings
along, and keeps using `Documents/Board` for games and tournaments if that
folder exists. Lichess tokens saved encrypted have to be entered again,
because the system keychain keeps them under the app's name.
