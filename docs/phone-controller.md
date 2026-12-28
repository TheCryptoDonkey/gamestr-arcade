# Phone controllers

Changing the cabinet's `controllerRelay` requires a full service restart. A
renderer reload keeps the startup relay so its connection and the main-process
Origin policy always agree.

The cabinet and both public web editions offer **Pair phone**. The QR opens Joystick in the phone's browser; a six-character code displays as `ABC DEF`. The controller-options page retains the exact session/version/broker and offers browser installation or an already-installed native app. App Store/Google Play links remain unavailable until Joystick's public store listings exist.

The cabinet uses the existing Joystick v2 host SDK and validates a narrow input snapshot before forwarding it from the trusted shell to the active isolated game view. The game sees a standard virtual Gamepad; physical input remains usable. Keyboard/pointer translation still follows the game's manifest adapter. Input does not grant Nostr signing or wallet permission.

## Native games

A native game receives phone input only when its manifest sets `controller.phoneProtocol` to `joystick-pipe-v1`. The arcade then starts it with `JOYSTICK_PIPE=1` and writes six-byte frames to its standard input: four signed axes from −127 to 127 (left X and Y, right X and Y), a button byte with A, B, X, Y, L1, R1, L2 and R2 in bits 0 to 7, and a byte that is 1 while the phone has control. This is the layout of the Rust reader in the Joystick repository's `integrations/fray`. A game without a compatible reader ignores the phone.

Frames are sent on every change and every 75 ms. A stick returns to centre after 750 ms without phone data. The phone takes control when it is first used in a session and gives it up after 10 seconds without input or when it disconnects, so a paired phone that nobody is using does not block the cabinet controller. `controller.profile` sets the phone's layout. Without one the phone shows the general game layout. The d-pad's up, down, left and right share bits 1 to 4 with B, X, Y and L1, so a layout can use one set or the other, not both. Start and select have no place in the frame, so leave them out of the layout.

Only one phone can play. Menus depend on the game, and leaving the game still needs the cabinet controller or keyboard.

## Pairing and web games

The arcade explicitly selects `controllerRelay` in `arcade.config.json` (default `wss://controller.pallasite.app/`) rather than relying on SDK defaults. The owner's hosted relay accepts game screens only from the owner's own sites, so the Electron cabinet, which loads from a file, presents `https://arcade.600.wtf` as the `Origin` only on the trusted shell's host WebSocket handshakes to the production relay (`src/main/relay-origin.ts`). Custom relays keep their original headers. The relay forwards only a closed vocabulary of labels and names, so the built-in menu and game specs and the shipped game profiles use words from it (`scripts/check-owner-games-vocab.mjs` in the Joystick repository runs them); a game definition with other labels still pairs, but the phone shows its own default for those buttons. The bundled Joystick SDK applies the same list before sending and logs a console warning for each field it removes, so a custom relay with its own word list is still limited to the bundled words.

The public catalogue can be navigated with the paired phone. A publisher must explicitly implement `gamestr-controller-v1` to keep that connection in its own page. Hang On, Fren is the first integrated game. Its controller profile changes labels and layout when play moves into the publisher window. Other games disclose that only catalogue pairing is available. Popups still need the browser's normal permission; modified clicks open an independent game.

The input handshake is separate from `gamestr-auth-v1`. It pins the exact opened child and publisher origin, validates the game's declarative profile, and transfers a dedicated MessageChannel. Publisher clients pin permitted Arcade origins. Closing a channel or losing its heartbeat releases input; profile/geometry changes start neutral. Existing login, signing revocation, selected-account and wallet approval journeys retain their own authority boundaries.

The open draft NIP, schema, shared fixtures and portable browser/Swift/Kotlin reference are at [nostr-game-controller](https://github.com/forgesworn/nostr-game-controller). No NIP number or event-kind allocation is claimed. SDK tarballs are pinned locally with MIT licence and hashes in `vendor/joystick/provenance.json`; no registry publication is claimed.

Validation: complete config/schema/type/unit/Electron/web build gates, both editions' initial JavaScript budget and CSP checks, and 57 browser journeys including actual cross-origin input/profile handoff and input-channel neutralisation. Physical cabinet and publisher gameplay remain a separate acceptance check.

Version 0.2.1 restricts phone catalogue navigation and activation to game cards, play links and Arcade/Scores navigation. Pairing cannot activate focused account, signing or payment controls; an open dialog suspends catalogue navigation. The regression covers these focused approval controls. The 0.4.1 profile SDK also retains physical HAT directions and rumble beside the phone.

Game definitions own their default phone controls in `controller.profile`, alongside name, URL, artwork, players, scoring and capabilities in the same `game.json`. The schema and publisher UI validate the complete definition plus profile semantics. The NIP-89 submission carries the whole definition in `content.gamestr_manifest`; it does not publish a second controller event. Cabinet and public catalogue select that profile at launch; the running game may replace it for its active session. `games/hang-on-fren/game.json` is a reviewed catalogue cache of the publisher file. Gamestr.io still needs adoption of the proposed extension.
