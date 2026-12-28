# Spotify Top Bar Controls

Minimal, secure GNOME Shell 45–51 extension that puts Spotify track info, a **live playback timestamp**, playback controls, and a **Liked Songs save/unsave toggle** (`+` / ✓) directly in the top bar.

Designed to stay compatible with global menu extensions (on the left) and right-pinned clocks by defaulting to `leftmost-right`.

## Features

- **Add to Library toggle (`+` / ✓):** Positioned to the left of the track info. Uses Spotify Web API OAuth 2.0 PKCE with `/me/library` (fallback to `/me/tracks`) and shares credentials with [dock-media-preview](https://github.com/mikegofficial/dock-media-preview) (`~/.config/dock-media-preview/spotify-auth.json`).
- **Live timestamp:** Displays `m:ss / m:ss` (or `h:mm:ss`) using tabular numerals (`font-feature-settings: "tnum"`), syncing via MPRIS `Position` / `Seeked` signals and ticking only while playing.
- **Playback controls:** Previous, Play/Pause, and Next (placeable left or right of track info).
- **Track & podcast info:** Shows `Artist — Track`, falling back to album/show name for podcasts.
- **Mouse actions:** Scroll wheel adjusts Spotify volume, middle-click toggles play/pause, left-click focuses or minimizes the Spotify window.
- **Dynamic visibility:** Hides automatically when Spotify or [Spotifast](https://github.com/crmne/spotifast) isn't running.
- **Configurable placement:** Choose from 9 top bar positions (defaults to `leftmost-right`), max width, and individual visibility toggles in Preferences.

## Security & Compatibility

- Zero shell execution inside `extension.js`.
- HTTPS-only Spotify API requests with strict 22-character Base62 track ID validation.
- OAuth 2.0 PKCE flow (no client secret stored) with atomic `0600` token persistence inside a `0700` config directory.
- Redacted error logging (tokens and API response bodies are never logged).
- `DO_NOT_AUTO_START` / `NO_AUTO_START` on all MPRIS D-Bus calls so clicking controls never launches Spotify.
- **Lazy MPRIS proxy initialization:** Only attaches `MprisPlayerProxy` immediately for bus names containing `spotify`. For other MPRIS players, only `MprisRootProxy` is attached first, avoiding startup `GetAll("org.mpris.MediaPlayer2.Player")` calls that can deadlock apps like GNOME Showtime while buffering.
  - *Caveat:* Because `MprisPlayerProxy` is no longer attached to generic browser bus names up front, Spotify Web Player running inside Chrome/Firefox won't be detected by track URL alone unless browser bus names are allowlisted.
- No prototype monkey-patching (`InjectionManager`).

## Installation

```bash
git clone https://github.com/mikegofficial/spotify-topbar.git
cd spotify-topbar
chmod +x install.sh
./install.sh
gnome-extensions enable spotify-topbar@mikeg.local
```

On Wayland, log out and back in once so GNOME Shell discovers the newly installed extension.

## Credits

- Inspired by [Sonath21/spotify-controls](https://github.com/Sonath21/spotify-controls)
- Liked Songs integration shared with [mikegofficial/dock-media-preview](https://github.com/mikegofficial/dock-media-preview)
