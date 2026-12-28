import Gio from 'gi://Gio';
import GLib from 'gi://GLib';

const MPRIS_PREFIX = 'org.mpris.MediaPlayer2.';
const MPRIS_PATH = '/org/mpris/MediaPlayer2';
const MPRIS_PLAYER_IFACE = 'org.mpris.MediaPlayer2.Player';
const DBUS_PROPS_IFACE = 'org.freedesktop.DBus.Properties';
const SPOTIFY_TRACK_ID_RE = /(?:\/track\/|spotify:track:)([A-Za-z0-9]{22})\b/;
const SPOTIFY_CLIENT_TOKENS = new Set(['spotify', 'spotifast']);

function isSpotifyBusName(busName) {
    const lower = (busName ?? '').toLowerCase();
    return lower.includes('spotify') || lower.includes('spotifast');
}

const MprisRootInterface = `
<node>
  <interface name="org.mpris.MediaPlayer2">
    <property name="Identity" type="s" access="read"/>
    <property name="DesktopEntry" type="s" access="read"/>
  </interface>
</node>`;

const MprisPlayerInterface = `
<node>
  <interface name="org.mpris.MediaPlayer2.Player">
    <method name="Next"/>
    <method name="Previous"/>
    <method name="PlayPause"/>
    <property name="PlaybackStatus" type="s" access="read"/>
    <property name="Metadata" type="a{sv}" access="read"/>
    <property name="Volume" type="d" access="readwrite"/>
    <property name="Position" type="x" access="read"/>
    <property name="CanGoNext" type="b" access="read"/>
    <property name="CanGoPrevious" type="b" access="read"/>
    <property name="CanPlay" type="b" access="read"/>
    <property name="CanPause" type="b" access="read"/>
    <signal name="Seeked">
      <arg name="Position" type="x"/>
    </signal>
  </interface>
</node>`;

const MprisRootProxy = Gio.DBusProxy.makeProxyWrapper(MprisRootInterface);
const MprisPlayerProxy = Gio.DBusProxy.makeProxyWrapper(MprisPlayerInterface);

function normalizeToken(str) {
    if (!str)
        return '';
    return str.toLowerCase().replace(/\.desktop$/, '').replace(/[^a-z0-9]+/g, '');
}

function formatDurationUs(us) {
    const totalSec = Math.max(0, Math.floor(us / 1_000_000));
    const hours = Math.floor(totalSec / 3600);
    const mins = Math.floor((totalSec % 3600) / 60);
    const secs = totalSec % 60;
    const secStr = String(secs).padStart(2, '0');
    if (hours > 0)
        return `${hours}:${String(mins).padStart(2, '0')}:${secStr}`;
    return `${mins}:${secStr}`;
}

class SpotifyMprisPlayer {
    constructor(busName, onChanged) {
        this.busName = busName;
        this._onChanged = onChanged;
        this._destroyed = false;
        this._rootProxy = null;
        this._playerProxy = null;
        this._playerProxyStarted = false;
        this._rootPropsId = 0;
        this._playerPropsId = 0;
        this._seekedId = 0;

        this.identity = '';
        this.desktopEntry = '';
        this.playbackStatus = 'Stopped';
        this.title = '';
        this.artist = '';
        this.album = '';
        this.trackId = '';
        this.trackUrl = '';
        this.volume = 1.0;
        this.lengthUs = 0;
        this.positionUs = 0;
        this._positionSyncedAtMs = Date.now();
        this.canGoNext = true;
        this.canGoPrevious = true;
        this.canPlayPause = true;

        this._initProxies();
    }

    _initProxies() {
        if (isSpotifyBusName(this.busName))
            this._ensurePlayerProxy();

        new MprisRootProxy(
            Gio.DBus.session,
            this.busName,
            MPRIS_PATH,
            (proxy, error) => {
                if (this._destroyed || error)
                    return;
                this._rootProxy = proxy;
                this._readRootProps();
                if (this.isSpotify)
                    this._ensurePlayerProxy();
                this._rootPropsId = proxy.connect('g-properties-changed', () => {
                    this._readRootProps();
                    if (this.isSpotify)
                        this._ensurePlayerProxy();
                    this._onChanged?.(this.busName);
                });
                this._onChanged?.(this.busName);
            },
            null,
            Gio.DBusProxyFlags.DO_NOT_AUTO_START
        );
    }

    _ensurePlayerProxy() {
        if (this._destroyed || this._playerProxyStarted)
            return;
        this._playerProxyStarted = true;

        new MprisPlayerProxy(
            Gio.DBus.session,
            this.busName,
            MPRIS_PATH,
            (proxy, error) => {
                if (this._destroyed || error)
                    return;
                this._playerProxy = proxy;
                this._readPlayerProps();
                this._syncPosition();
                this._playerPropsId = proxy.connect('g-properties-changed', () => {
                    const prevTrack = `${this.trackId}|${this.title}`;
                    const prevStatus = this.playbackStatus;
                    this._readPlayerProps();
                    const currTrack = `${this.trackId}|${this.title}`;
                    if (currTrack !== prevTrack || this.playbackStatus !== prevStatus)
                        this._syncPosition();
                    this._onChanged?.(this.busName);
                });
                this._seekedId = proxy.connectSignal('Seeked', (_p, _sender, [posUs]) => {
                    if (this._destroyed)
                        return;
                    const num = Number(posUs);
                    if (Number.isFinite(num) && num >= 0) {
                        this.positionUs = num;
                        this._positionSyncedAtMs = Date.now();
                        this._onChanged?.(this.busName);
                    }
                });
                this._onChanged?.(this.busName);
            },
            null,
            Gio.DBusProxyFlags.DO_NOT_AUTO_START
        );
    }

    _readRootProps() {
        if (!this._rootProxy)
            return;
        this.identity = this._rootProxy.Identity ?? '';
        this.desktopEntry = this._rootProxy.DesktopEntry ?? '';
    }

    _readPlayerProps() {
        if (!this._playerProxy)
            return;

        this.playbackStatus = this._playerProxy.PlaybackStatus || 'Stopped';

        const rawVol = this._playerProxy.Volume;
        if (typeof rawVol === 'number' && Number.isFinite(rawVol))
            this.volume = Math.max(0, Math.min(1, rawVol));

        const meta = this._playerProxy.Metadata ?? {};
        const unpack = key => {
            const val = meta[key];
            if (!val)
                return null;
            return val instanceof GLib.Variant ? val.deepUnpack() : val;
        };

        const title = unpack('xesam:title');
        const artists = unpack('xesam:artist');
        const album = unpack('xesam:album');
        const trackId = unpack('mpris:trackid');
        const trackUrl = unpack('xesam:url');
        const length = unpack('mpris:length');

        this.title = typeof title === 'string' ? title.trim() : '';
        if (Array.isArray(artists))
            this.artist = artists.filter(Boolean).join(', ').trim();
        else if (typeof artists === 'string')
            this.artist = artists.trim();
        else
            this.artist = '';

        this.album = typeof album === 'string' ? album.trim() : '';
        this.trackId = typeof trackId === 'string' ? trackId : '';
        this.trackUrl = typeof trackUrl === 'string' ? trackUrl : '';

        const lengthNum = Number(length);
        this.lengthUs = Number.isFinite(lengthNum) && lengthNum > 0 ? lengthNum : 0;

        this.canGoPrevious = this._playerProxy.CanGoPrevious ?? true;
        this.canGoNext = this._playerProxy.CanGoNext ?? true;
        const canPlay = this._playerProxy.CanPlay ?? true;
        const canPause = this._playerProxy.CanPause ?? true;
        this.canPlayPause = Boolean(canPlay || canPause);
    }

    _syncPosition() {
        Gio.DBus.session.call(
            this.busName,
            MPRIS_PATH,
            DBUS_PROPS_IFACE,
            'Get',
            new GLib.Variant('(ss)', [MPRIS_PLAYER_IFACE, 'Position']),
            new GLib.VariantType('(v)'),
            Gio.DBusCallFlags.NO_AUTO_START,
            -1,
            null,
            (conn, res) => {
                if (this._destroyed)
                    return;
                try {
                    const reply = conn.call_finish(res);
                    const [variant] = reply.deepUnpack();
                    const num = Number(variant instanceof GLib.Variant ? variant.deepUnpack() : variant);
                    if (Number.isFinite(num) && num >= 0) {
                        this.positionUs = num;
                        this._positionSyncedAtMs = Date.now();
                        this._onChanged?.(this.busName);
                    }
                } catch {
                    // Ignore transient D-Bus errors
                }
            }
        );
    }

    getCurrentPositionUs() {
        let pos = this.positionUs;
        if (this.isPlaying) {
            const elapsedMs = Math.max(0, Date.now() - this._positionSyncedAtMs);
            pos += elapsedMs * 1000;
        }
        if (this.lengthUs > 0)
            pos = Math.min(pos, this.lengthUs);
        return Math.max(0, pos);
    }

    get timestampText() {
        const posUs = this.getCurrentPositionUs();
        if (this.lengthUs > 0)
            return `${formatDurationUs(posUs)} / ${formatDurationUs(this.lengthUs)}`;
        if (this.isPlaying || posUs > 0)
            return formatDurationUs(posUs);
        return '';
    }

    get isPlaying() {
        return this.playbackStatus === 'Playing';
    }

    get isSpotify() {
        if (isSpotifyBusName(this.busName))
            return true;
        if (SPOTIFY_CLIENT_TOKENS.has(normalizeToken(this.identity)))
            return true;
        if (SPOTIFY_CLIENT_TOKENS.has(normalizeToken(this.desktopEntry)))
            return true;
        return Boolean(this.spotifyTrackId);
    }

    get spotifyTrackId() {
        for (const raw of [this.trackId, this.trackUrl]) {
            if (!raw)
                continue;
            const match = raw.match(SPOTIFY_TRACK_ID_RE);
            if (match)
                return match[1];
        }
        return null;
    }

    get displayText() {
        // Podcasts often leave xesam:artist empty and place the show name in xesam:album
        const artistOrShow = this.artist || this.album;
        if (artistOrShow && this.title)
            return `${artistOrShow} — ${this.title}`;
        return this.title || artistOrShow || 'Spotify';
    }

    playPause() {
        this._callPlayerMethod('PlayPause');
    }

    previous() {
        this._callPlayerMethod('Previous');
    }

    next() {
        this._callPlayerMethod('Next');
    }

    adjustVolume(delta) {
        if (!Number.isFinite(delta) || delta === 0)
            return;
        const nextVol = Math.max(0, Math.min(1, Math.round((this.volume + delta) * 100) / 100));
        this.volume = nextVol;
        Gio.DBus.session.call(
            this.busName,
            MPRIS_PATH,
            DBUS_PROPS_IFACE,
            'Set',
            new GLib.Variant('(ssv)', [
                MPRIS_PLAYER_IFACE,
                'Volume',
                new GLib.Variant('d', nextVol),
            ]),
            null,
            Gio.DBusCallFlags.NO_AUTO_START,
            -1,
            null,
            null
        );
    }

    _callPlayerMethod(method) {
        Gio.DBus.session.call(
            this.busName,
            MPRIS_PATH,
            MPRIS_PLAYER_IFACE,
            method,
            null,
            null,
            Gio.DBusCallFlags.NO_AUTO_START,
            -1,
            null,
            null
        );
    }

    destroy() {
        this._destroyed = true;
        if (this._rootProxy && this._rootPropsId)
            this._rootProxy.disconnect(this._rootPropsId);
        if (this._playerProxy && this._playerPropsId)
            this._playerProxy.disconnect(this._playerPropsId);
        if (this._playerProxy && this._seekedId)
            this._playerProxy.disconnectSignal(this._seekedId);
        this._rootPropsId = 0;
        this._playerPropsId = 0;
        this._seekedId = 0;
        this._rootProxy = null;
        this._playerProxy = null;
        this._onChanged = null;
    }
}

export class SpotifyMprisMonitor {
    constructor(onChanged) {
        this._onChanged = onChanged;
        this._players = new Map();
        this._destroyed = false;
        this._nameOwnerSubId = 0;

        this._watchBus();
        this._listExistingNames();
    }

    _watchBus() {
        this._nameOwnerSubId = Gio.DBus.session.signal_subscribe(
            'org.freedesktop.DBus',
            'org.freedesktop.DBus',
            'NameOwnerChanged',
            '/org/freedesktop/DBus',
            null,
            Gio.DBusSignalFlags.NONE,
            (_conn, _sender, _path, _iface, _signal, params) => {
                if (this._destroyed)
                    return;
                const [name, oldOwner, newOwner] = params.deepUnpack();
                if (!name.startsWith(MPRIS_PREFIX))
                    return;
                if (newOwner && !oldOwner)
                    this._addPlayer(name);
                else if (!newOwner && oldOwner)
                    this._removePlayer(name);
            }
        );
    }

    _listExistingNames() {
        Gio.DBus.session.call(
            'org.freedesktop.DBus',
            '/org/freedesktop/DBus',
            'org.freedesktop.DBus',
            'ListNames',
            null,
            new GLib.VariantType('(as)'),
            Gio.DBusCallFlags.NONE,
            -1,
            null,
            (conn, res) => {
                if (this._destroyed)
                    return;
                try {
                    const reply = conn.call_finish(res);
                    const [names] = reply.deepUnpack();
                    for (const name of names) {
                        if (name.startsWith(MPRIS_PREFIX))
                            this._addPlayer(name);
                    }
                } catch (e) {
                    console.warn(`[spotify-topbar] Failed to list MPRIS players: ${e.message}`);
                }
            }
        );
    }

    _addPlayer(busName) {
        if (this._players.has(busName))
            return;
        const player = new SpotifyMprisPlayer(busName, () => {
            this._onChanged?.();
        });
        this._players.set(busName, player);
        this._onChanged?.();
    }

    _removePlayer(busName) {
        const player = this._players.get(busName);
        if (!player)
            return;
        player.destroy();
        this._players.delete(busName);
        this._onChanged?.();
    }

    getActiveSpotifyPlayer() {
        let fallback = null;
        for (const player of this._players.values()) {
            if (!player.isSpotify)
                continue;
            if (player.isPlaying)
                return player;
            if (!fallback)
                fallback = player;
        }
        return fallback;
    }

    destroy() {
        this._destroyed = true;
        if (this._nameOwnerSubId) {
            Gio.DBus.session.signal_unsubscribe(this._nameOwnerSubId);
            this._nameOwnerSubId = 0;
        }
        for (const player of this._players.values())
            player.destroy();
        this._players.clear();
        this._onChanged = null;
    }
}
