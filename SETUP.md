# gamestr-arcade - Booth Setup

Install Gamestr Arcade and set up a Windows or Linux cabinet.

For Bitfest release preparation, machine selection, physical acceptance and
recovery evidence, use [the Bitfest readiness checklist](docs/bitfest-readiness.md).

---

## 1. Install the arcade

### Windows installer

On 64-bit Windows, run `gamestr-arcade-<version>-x64-setup.exe` and open
**Gamestr Arcade** from the Start menu. Press **Ctrl+Q** to quit kiosk mode.
Uninstall from **Settings → Apps → Installed apps**. The installer keeps the
cabinet library in your user profile. Native AppImage games require Linux.

To build the installer on Windows, run `npm ci` followed by `npm run dist:win`.
The installer is written to `release/`.

### Ubuntu and Debian installer

Install `gamestr-arcade_<version>_amd64.deb` from the directory containing the
download. For example, for version 0.2.18:

```bash
sudo apt install ./gamestr-arcade_0.2.18_amd64.deb
```

Open **Gamestr Arcade** from the applications menu. For a windowed session, run
`ARCADE_KIOSK=0 gamestr-arcade-desktop`. Press **Ctrl+Q** to quit kiosk mode.
On a booth with the per-user systemd launcher, run `gamestr-arcade-desktop` to
open the package directly. Set `ARCADE_GAMES_DIR` to the booth's existing game
directory to use that catalogue.

Use `sudo apt remove gamestr-arcade` to uninstall the app and keep the cabinet
library in your user profile.

To build the installer on Ubuntu or Debian, install `binutils` and `xz-utils`.
Run `npm ci` followed by `npm run dist:deb`. The installer is written to `release/`.

### Portable AppImage

The cabinet AppImage also targets **x86_64 Linux**.

```bash
npm ci
npm run dist
```

Output: `release/gamestr-arcade-<version>-x86_64.AppImage`

The exact name comes from `electron-builder.yml`:
```
artifactName: gamestr-arcade-${version}-${arch}.AppImage
```

Copy the self-contained AppImage to the booth laptop. In the file's properties,
allow it to run as a program, then open it as the user who will run the cabinet.

### Install games for offline play

The Windows and Linux builds include offline copies of Pallasite, Neon Sentinel
and Hang On, Fren. Open a tile marked **INSTALL** and choose **Install on this
Arcade**. Choose **Start game** when the copy completes. The install stays
available after restarting the arcade.

Open **Games Settings** with **G** on the keyboard, **Ⓧ** on the controller or
**Install games** at the bottom left. Use the arrow keys or the d-pad to highlight
**Install … for offline play**, then press **Enter** or **Ⓐ**. If the
cabinet already has a hosted Hang On, Fren tile, its Settings action switches
the tile to the offline copy.

In a development checkout, run `npm run build:cabinet-games` once, then start
with `ARCADE_CABINET_GAMES_DIR=release/cabinet-games ARCADE_KIOSK=0 npm run dev`
to get the same installs. Games Settings explains when a build has no offline
packages.

On 64-bit Windows and Linux, **Download and install Pallasite Desktop** gets
the publisher's desktop edition and verifies the published checksum. On Windows,
Gamestr Arcade installs it for your Windows account. Select **Pallasite → Play Now**
to launch the desktop game. Use **Find Pallasite Desktop on this PC** in Games
Settings to link a copy you installed separately. Installing the offline copy in
Games Settings selects that copy again.

Pallasite opens at the **Station 1** booth lobby when launched from Gamestr
Arcade. Choose **Tap to Start**, join a player slot and pick guest or sign-in
before selecting your controls. You can join with a controller or by selecting
a player card. The offline copy supports local guest play.

The cabinet keeps the installed files under `cabinet-games/` in its Electron
user-data directory. Run the arcade as the same Linux user to keep using that
library. The install and local play work with networking disconnected. This
edition offers local practice, with online scores, Nostr sign-in and Lightning
payments unavailable.

Plug an Xbox controller in by USB before starting. Press **A** in the game to
take control. If it disconnects during play, release the controls and press **A**
on the reconnected controller to reclaim them. Use the game's pause menu to
resume. In Hang On, Fren, **P** pauses and **Enter** or **Ⓐ** resumes the ride.
Check the games with the actual controllers before the event using the
[cabinet acceptance runbook](docs/conference-acceptance.md).

### Add BTC: Proof of Play to a Windows cabinet

In Gamestr Arcade on 64-bit Windows, select **BTC: Proof of Play**, then
choose **Install on this Arcade**. You can also press **G** and choose
**Install BTC: Proof of Play game pack**. Gamestr downloads the publisher's
Unity build (about 410 MB), checks its SHA-256 and installs it in your arcade
profile. Once installed, **Play Now** opens the game directly.

If you already have the Unity build, press **G** and choose **Find BTC Proof of
Play on this PC**. If Gamestr asks for a file, select `BTC Proof of Play.exe` in
the folder containing `UnityPlayer.dll` and `BTC Proof of Play_Data`. Play with
keyboard and mouse. Use the game's **Quit** command to return to the arcade.

### Add BTC: Proof of Play to a Linux cabinet

The [publisher's itch.io AppImage](https://btcproofofplay.itch.io/btcproofofplay#download)
installs the Linux Unity client. Package the installed game directory, or get
the ZIP from the [publisher's Linux release feed](https://updates.btcproofofplay.xyz/btcpop/linux/latest.json),
verify its SHA-256 against the feed, and extract it. Keep the executable and
its data files together.

```bash
node scripts/package-btc-proof-of-play.mjs release/btc-proof-of-play/games \
  "/path/to/extracted game directory" btcproofofplay.x86_64
```

The script bundles the publisher's logo and hero art into the tile when the
machine is online. Its metadata comes from `resources/btc-proof-of-play.game.json`,
which the Windows tile also uses. On an existing cabinet, copy the generated
`btc-proof-of-play` folder into the configured games directory and press **F5**
to rescan.

The Linux Unity player starts with the OpenGL core profile (`-force-glcore`).
If your existing tile runs `launch.sh`, replace it with
[btc-proof-of-play-linux-launch.sh](scripts/btc-proof-of-play-linux-launch.sh)
and keep the filename `launch.sh`. For the prepared `~/gamestr-games` library,
run this from the directory where you downloaded the replacement launcher.

```bash
install -m 0755 btc-proof-of-play-linux-launch.sh "$HOME/gamestr-games/btc-proof-of-play/launch.sh"
```

#### First run on a fresh Ubuntu cabinet

Use an Intel or AMD Ubuntu desktop and sign in to its graphical session as the
cabinet user. Put the published
[Gamestr Arcade 0.2.10 AppImage](https://github.com/TheCryptoDonkey/gamestr-arcade/releases/tag/v0.2.10),
the [AppArmor profile](systemd/apparmor-gamestr-arcade) and the prepared
`games/btc-proof-of-play` folder together for transfer.

Open a terminal in the prepared folder. These commands install the files for a
fresh account and extract the arcade to the path covered by the AppArmor profile.

```bash
(
  set -eu
  test "$(uname -m)" = x86_64
  test ! -e "$HOME/gamestr-arcade.AppImage"
  test ! -e "$HOME/arcade-app"
  test ! -e "$HOME/gamestr-games/btc-proof-of-play"
  mkdir -p "$HOME/gamestr-games"
  cp -a games/btc-proof-of-play "$HOME/gamestr-games/"
  chmod u+x "$HOME/gamestr-games/btc-proof-of-play/launch.sh" \
    "$HOME/gamestr-games/btc-proof-of-play/runtime/btcproofofplay.x86_64"
  install -m 0755 gamestr-arcade-0.2.10-x86_64.AppImage "$HOME/gamestr-arcade.AppImage"
  arcade_extract=$(mktemp -d "$HOME/.gamestr-arcade-extract.XXXXXXXX")
  (cd "$arcade_extract" && "$HOME/gamestr-arcade.AppImage" --appimage-extract >/dev/null)
  mv -T "$arcade_extract/squashfs-root" "$HOME/arcade-app"
  rmdir "$arcade_extract"
)
```

On Ubuntu 24.04 and later, install and load the bundled profile as an
administrator, then start the arcade as the cabinet user.

```bash
sudo install -m 0644 apparmor-gamestr-arcade /etc/apparmor.d/gamestr-arcade
sudo apparmor_parser -r /etc/apparmor.d/gamestr-arcade
ARCADE_KIOSK=1 ARCADE_GAMES_DIR="$HOME/gamestr-games" "$HOME/arcade-app/AppRun"
```

Select **BTC: Proof of Play**, play a match with keyboard and mouse, and use the
game's Quit command to confirm the arcade grid returns. Launch it again to check
that a second session starts cleanly.

---

## 2. Games folder layout

The AppImage keeps the default catalogue under `games/` in its writable Electron
user-data directory. `ARCADE_GAMES_DIR` overrides that location. With a custom
`ARCADE_CONFIG`, a relative `gamesDir` is resolved beside that config file.
Create one sub-folder per game:

```
games/
  <slug>/
    game.json          # required for web games; optional metadata for AppImage games
    MyGame.AppImage    # present → native game
    logo.webp          # optional: tile logo (PNG/JPEG/SVG also supported)
    hero.webp          # optional: hero image (PNG/JPEG also supported)
    hero.mp4           # optional: hero video (WebM also supported; preferred over images)
```

A loose `*.AppImage` file at the **top level** of the games folder is also picked up (slug = filename without extension).

### `game.json` fields

Manifest v2 adds a player-facing launch contract while keeping every v1 manifest
working. The canonical JSON Schema is
[`schemas/game-manifest-v2.schema.json`](schemas/game-manifest-v2.schema.json).

```jsonc
{
  "manifestVersion": 2,
  "url":     "https://example.com/game",   // required for web games; absent for AppImage games
  "exec":    "MyGame.AppImage",            // optional native build; URL is the fallback if absent
  "sessionDataEnv": "MYGAME_DATA_DIR",     // optional, native only: new data folder every session
  "name":    "My Game",                    // display name (default: prettified slug)
  "tagline": "A short one-liner",          // shown under the name on the tile
  "gameId":  "my-game",                    // kind-30762 game tag the leaderboard filters on
                                           // (default: the folder slug - set explicitly if the
                                           //  game publishes a different tag)
  "accent":  "#ff6a00",                    // tile accent colour (CSS hex)
  "order":   1,                            // sort order in the grid (default: 999)
  "inputModes": ["gamepad", "keyboard"],
  "controller": { "adapter": "native" },  // native | keyboard | pointer | hybrid
  "controlHints": ["D-PAD = MOVE", "Ⓐ = ACTION"],
  "tips": "you@walletofsatoshi.com",         // author Lightning address - the post-game
                                           // zap ask tips YOU instead of the booth
  "developer": "Your Studio",              // named on the zap card when tips is set
  "players": { "min": 1, "max": 1 },
  "sessionMinutes": 5,
  "network": "required",                  // required | optional | offline
  "conferenceFallback": false,             // true only for a locally installed, outage-tested title
  "capabilities": {                        // requests, never automatic grants
    "nostrSign": true,
    "walletPay": false,
    "persistentStorage": true,
    "externalNavigation": false
  },
  "allowedOrigins": ["https://example.com"]
}
```

The selector shows these facts in a controller-accessible **Ready to Play** panel.
If both `exec` and `url` are declared, an installed AppImage wins; when the binary
is missing, the scanner falls back to the web build. An exec-only missing binary
stays visible as **Not Ready** so the operator gets a useful diagnosis.

A native game with a Joystick pipe reader can be played from a paired phone. Set
`controller.phoneProtocol` to `joystick-pipe-v1`. See
[native games](docs/phone-controller.md#native-games).

#### Public rooms

A native game whose hosts list public rooms on Nostr can show them before
launch. Add `publicRooms` to its manifest:

```jsonc
"publicRooms": {
  "kind": 31234,                          // the listing's addressable event kind
  "topic": "my-game-public-rooms",        // the listing's `t` tag
  "relays": ["wss://relay.example.com"],  // where the game lists its rooms
  "joinArgs": ["--join"]                  // opens the join page; replaces `args`
}
```

The Ready to Play panel then lists the fullest rooms and offers **Join a room**
beside **Start game**. Joining opens the game with `joinArgs`. The player picks
the room there, so the game still handles sign-in, versions and full rooms. The
arcade connects to these relays only while the panel is open. It passes nothing
from a listing to the game.

A listing needs the tags `d`, `t`, `expiration`, `status` (`open` or `closed`),
`arena`, `mode`, `seats` (taken, then total) and `build`. It counts for at most
90 seconds, so a host must refresh it. Anyone can publish a listing, so treat
the list as unverified.

#### Player data on a shared cabinet

A native game normally keeps its settings and any sign-in between launches, so
the next player can open the last player's account. If the game reads its data
folder from an environment variable, name that variable in `sessionDataEnv`. The
name must be capitals, digits and underscores ending in `_DATA_DIR`. The arcade
creates an empty folder for each session, passes it to the game and deletes it
when the game exits. Folders left by a power cut are deleted when the arcade
next starts. Saves, replays and crash reports in that folder go too.

To start every session with the same settings, such as fullscreen, put those
files in a `session-data` folder beside `game.json`. The arcade copies them into
each new folder. Never include a sign-in or a key.

A game installed by a system package can be used in place. Set `exec` to its
absolute path.

`conferenceFallback: true` is an operational claim, not catalogue copy. It
requires `network: optional` or `offline`, a local executable or
`site/index.html`, and the physical outage run in
[`docs/conference-acceptance.md`](docs/conference-acceptance.md).

`gameId` is the value the leaderboard reads from the `game` tag of kind-30762 events. If a game publishes its scores under a specific tag, set `gameId` to match - otherwise boards will be empty for that tile.

### Logo resolution order

1. `logo.png`, `logo.webp`, `logo.jpg`, `logo.jpeg` or `logo.svg` sibling
2. Explicit `logoUrl`, then a safe icon discovered from the declared HTTPS game page
3. Bundled placeholder icon

The scanner deliberately does not execute an AppImage to extract `.DirIcon`.
Ship `logo.png` beside every native title instead.

Hero reels use `hero.mp4` or `hero.webm` (muted, looping, and preferred over
WebP/PNG/JPEG sibling art). The static image remains the lightweight fallback.

---

## 3. `arcade.config.json`

The AppImage includes a default in `resources/`. Copy `arcade.config.json` from
this repository and set `ARCADE_CONFIG` to the path of your copy to customise it.

```jsonc
{
  "theme": {
    "title":  "gamestr arcade",   // window / header title
    "accent": "#7cf3ff",          // global accent colour (CSS hex)
    "crt":    true                // CRT scanline overlay on/off
  },
  "attractTimeoutMs": 20000,      // idle ms before attract mode starts (20 s)
  "leaderboard": {
    "provider": "gamestr",        // "gamestr" = kind-30762 via Nostr | "none" = hide boards
    "relays":   ["wss://relay.trotters.cc", "wss://nos.lol"],
    "topN":     5                 // how many scores to show per board
  },
  "webln": {                       // optional booth wallet; keep this file private
    "nwc": "nostr+walletconnect://…",
    "maxSats": 100,                // ceiling for one invoice
    "sessionBudgetSats": 500,      // cumulative reservation per game launch
    "maxPaymentsPerMinute": 5
  },
  "donation": {                    // optional post-game "zap the arcade" ask
    "address": "you@coinos.io",    // RECEIVE-side Lightning address (or LNURL) - shown as a QR
    "message": "ZAP THE ARCADE - IT KEEPS THE GAMES FREE",  // headline under the title (optional)
    "minSessionSeconds": 45,       // only ask after a session at least this long
    "showSeconds": 30              // auto-dismiss after this long (any button also dismisses)
  }
}
```

The donation card appears when a player returns from a game that lasted at
least `minSessionSeconds` - one big `lightning:` QR any wallet can scan. It is
a receive-only address (safe to display), never touches the `webln` spend
credentials, and is omitted entirely when the block is absent.

For a self-hosted least-authority wallet, use the isolated Phoenixd deployment in
[`deploy/phoenixd`](deploy/phoenixd/README.md). Never commit the generated NWC URI:
it grants payment authority and belongs only in the booth-local configuration.

When configured, wallet credentials stay in the Electron main process. A web
game receives `sendPayment` only when its manifest explicitly requests
`capabilities.walletPay`; invoices are amount-checked, rate-limited, deduplicated
and charged against a launch-scoped budget. Amount-less invoices, keysend and
invoice creation are not exposed. Protect a credential-bearing config with
`chmod 600 arcade.config.json`.

The renderer reload path re-reads the config. Theme, leaderboard and wallet
policy changes therefore apply after **F5**. `gamesDir` and `kiosk` define
process-level startup state and require an app/service restart; explicit
`ARCADE_GAMES_DIR` and `ARCADE_KIOSK` environment values take precedence.

---

## 4. Leaderboards

Boards populate in real time when games publish **kind-30762** events to a relay that the arcade also subscribes to. The default relay is `wss://relay.trotters.cc`.

- After a player finishes a game, their score appears on the board within seconds.
- If the machine is offline, boards show empty (or cached scores from the same session).
- **Offline-first option:** run a local Nostr relay (e.g. `nostr-rs-relay` on `ws://localhost:7777`) and add it to `arcade.config.json` → `leaderboard.relays`. Games should also point to the same relay. This removes the dependency on internet connectivity during play.

---

## 5. Running the arcade

### Windowed test (any OS, development)

```bash
ARCADE_KIOSK=0 npm run dev
```

This runs in a normal window. The kiosk flag is off so you can use OS controls normally.

### Full kiosk run (Linux, production)

```bash
ARCADE_KIOSK=1 ARCADE_GAMES_DIR=/path/to/games /path/to/gamestr-arcade-<version>-x86_64.AppImage
```

### Install the systemd service (Linux booth)

```bash
# If you'll ever START/restart the service over SSH (not from the booth's own
# graphical login), enable lingering first - otherwise systemd-logind reaps the
# user manager the moment your SSH session closes and the app dies with it:
loginctl enable-linger "$(whoami)"

cp systemd/gamestr-arcade.service ~/.config/systemd/user/gamestr-arcade.service
systemctl --user daemon-reload
systemctl --user enable --now gamestr-arcade
```

For an exact, checksum-pinned deployment with restart, renderer readiness and
automatic AppImage rollback:

```bash
npm run deploy -- --ship-only \
  --artifact release/gamestr-arcade-<version>-x86_64.AppImage \
  --sha256 <64-hex-digest> \
  --no-games \
  --restart
```

Deployment preserves the installed games catalogue by default. `--no-games`
states that shell-only intent explicitly. To install or reconcile the source
catalogue, add `--sync-games` only after inspecting and backing up the target:
its `rsync --delete` preserves native `*.AppImage` files, but overwrites
booth-edited manifests (including physical certifications) and removes
booth-only local sites/assets absent from source. Native game binaries must be
installed separately. Pass `--booth <user@confirmed-host>` for the selected
machine; the tracked default is historical configuration.

The service uses `Restart=always` with `RestartSec=2` - a one-off crash returns to the game grid within 2 seconds - **capped** by a `StartLimitBurst=4` / `StartLimitIntervalSec=120` guard so a persistently-failing launch can't crash-loop forever (it trips to `failed` after 4 starts in 2 min instead of hammering the machine).

Quitting or restarting the arcade, including through `deploy.sh`, also ends a
running native game. After a crash, the game is ended when the arcade next
starts. A native game has 5 seconds to close before it is killed.

### Ubuntu 24.04+ Chromium sandbox

Ubuntu restricts unprivileged user namespaces by default. The Debian package
installs its own AppArmor profile on supported systems. For an AppImage booth,
install the narrow AppArmor grant to keep Electron's Chromium sandbox enabled:

```bash
sudo install -m 0644 systemd/apparmor-gamestr-arcade /etc/apparmor.d/gamestr-arcade
sudo apparmor_parser -r /etc/apparmor.d/gamestr-arcade
```

Then run the Wayland override without `--no-sandbox` (the tracked
`systemd/booth-wayland.conf` already does this). The profile grants `userns` only
to the launcher paths; it does not disable AppArmor system-wide.

**If the unit is stuck `failed`:** check `systemctl --user status gamestr-arcade`. Once the cause is fixed, clear the limit with `systemctl --user reset-failed gamestr-arcade`. If it core-dumps on *every* launch (SIGTRAP/SIGBUS, often after a burst of earlier crashes), the **GPU driver is wedged** - do a **clean reboot** to reset it. Don't paper over it by forcing software rendering globally; that pins the cabinet to a slideshow.

See `systemd/gamestr-arcade.service` for the path placeholders you must update, and for the screen-blanking / DPMS commands to run once in the booth session.

### Disable screen blanking / screensaver

On plain X11:
```bash
xset s off -dpms
xset s noblank
```

On GNOME:
```bash
gsettings set org.gnome.desktop.session idle-delay 0
gsettings set org.gnome.settings-daemon.plugins.power sleep-inactive-ac-timeout 0
```

---

## 6. Admin and demo keys

| Key       | Action |
|-----------|--------|
| `Ctrl+Q`  | Quit the arcade (admin exit - kiosk mode hides the window chrome) |
| `F5`      | Reload the renderer - rescans the active games folder and reloads non-startup config |
| `c`       | Toggle the CRT scanline overlay on/off |
| `m`       | Toggle audio mute on/off |

While a game is running, `Escape`, Guide, or the gamepad View + Menu chord returns to the game grid. Start/Menu on its own remains available to the game.

---

## 7. Adding a game at the booth

Press **G** on the carousel and select **Add** beside a game. It appears in the
carousel and launches from the publisher's site, so it needs an internet
connection. The catalogue keeps your additions for the next launch.

To add a game from files:

1. Drop a new folder into the profile's `games/` directory or your `ARCADE_GAMES_DIR` override.
2. Press **F5** to reload - the new tile appears immediately.

No restart required.

---

## 8. Example game structure

See `examples/games/` for a tracked example showing the folder convention.
