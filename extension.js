import Clutter from 'gi://Clutter';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import Pango from 'gi://Pango';
import St from 'gi://St';

import {Extension} from 'resource:///org/gnome/shell/extensions/extension.js';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import * as PanelMenu from 'resource:///org/gnome/shell/ui/panelMenu.js';

import {SpotifyMprisMonitor} from './mpris.js';
import {SpotifyApi} from './spotifyApi.js';

const VOLUME_STEP = 0.05;
const INDICATOR_ROLE = 'spotify-topbar-controls';

function resolvePanelPlacement(positionKey) {
    const boxes = {
        left: Main.panel._leftBox,
        center: Main.panel._centerBox,
        right: Main.panel._rightBox,
    };

    const spec = {
        'far-left': {boxName: 'left', ratio: 0},
        'mid-left': {boxName: 'left', ratio: 0.5},
        'rightmost-left': {boxName: 'left', ratio: 1},
        'middle-left': {boxName: 'center', ratio: 0},
        'center': {boxName: 'center', ratio: 0.5},
        'middle-right': {boxName: 'center', ratio: 1},
        'leftmost-right': {boxName: 'right', ratio: 0},
        'mid-right': {boxName: 'right', ratio: 0.5},
        'far-right': {boxName: 'right', ratio: 1},
    }[positionKey] ?? {boxName: 'right', ratio: 0};

    const box = boxes[spec.boxName];
    const count = box ? box.get_n_children() : 0;
    const index = Math.floor(count * spec.ratio);
    return {boxName: spec.boxName, index};
}

function findPlayerWindow(player = null) {
    const windows = global.get_window_actors()
        .map(actor => actor.meta_window)
        .filter(win => win && !win.skip_taskbar);

    const matchesToken = (win, token) => {
        const wmClass = (win.get_wm_class() ?? '').toLowerCase();
        const wmInstance = (win.get_wm_class_instance() ?? '').toLowerCase();
        return wmClass.includes(token) || wmInstance.includes(token);
    };

    const preferredTokens = [];
    const hint = `${player?.desktopEntry ?? ''} ${player?.identity ?? ''} ${player?.busName ?? ''}`.toLowerCase();
    if (hint.includes('spotifast'))
        preferredTokens.push('spotifast');
    if (hint.includes('spotify'))
        preferredTokens.push('spotify');
    for (const token of ['spotifast', 'spotify']) {
        if (!preferredTokens.includes(token))
            preferredTokens.push(token);
    }

    for (const token of preferredTokens) {
        const match = windows.find(win => matchesToken(win, token));
        if (match)
            return match;
    }
    return null;
}

export default class SpotifyTopbarExtension extends Extension {
    enable() {
        this._settings = this.getSettings();
        this._settingsChangedId = this._settings.connect('changed', (_settings, key) => {
            if (key === 'position') {
                this._recreateIndicator();
                return;
            }
            if (key === 'controls-position') {
                this._rebuildLayoutOrder();
                return;
            }
            this._applySettings();
            this._updateUi();
        });

        this._savedState = null; // null | boolean
        this._isSaving = false;
        this._activeTrackId = null;
        this._checkSeq = 0;
        this._timeTimeoutId = 0;

        this._loadIcons();

        this._spotifyApi = new SpotifyApi({
            onAuthChanged: () => {
                this._savedState = null;
                this._activeTrackId = null;
                this._updateSaveButton();
                this._refreshSavedState({force: true});
            },
        });

        this._mpris = new SpotifyMprisMonitor(() => {
            this._updateUi();
        });

        this._createIndicator();
    }

    _loadIcons() {
        const iconDir = GLib.build_filenamev([this.path, 'icons']);
        this._spotifyIcon = Gio.icon_new_for_string(GLib.build_filenamev([iconDir, 'spotify.svg']));
        this._saveIcon = Gio.icon_new_for_string(GLib.build_filenamev([iconDir, 'spotify-save-symbolic.svg']));
        this._savedIcon = Gio.icon_new_for_string(GLib.build_filenamev([iconDir, 'spotify-saved.svg']));
    }

    _createIndicator() {
        this._indicator = new PanelMenu.Button(0.5, 'Spotify Controls', true);
        this._indicator.add_style_class_name('spotify-topbar-button');
        this._indicator.reactive = false;

        this._rootBox = new St.BoxLayout({
            style_class: 'spotify-topbar-box',
            y_align: Clutter.ActorAlign.CENTER,
        });
        this._indicator.add_child(this._rootBox);

        // Info area button (icon + track text)
        this._infoBtn = new St.Button({
            style_class: 'spotify-topbar-info-btn',
            reactive: true,
            can_focus: true,
            track_hover: true,
            y_align: Clutter.ActorAlign.CENTER,
        });
        this._infoBtn.connect('button-press-event', (_actor, event) => this._onInfoButtonPress(event));
        this._infoBtn.connect('scroll-event', (_actor, event) => this._onScroll(event));

        this._infoBox = new St.BoxLayout({
            style_class: 'spotify-topbar-info-box',
            y_align: Clutter.ActorAlign.CENTER,
        });

        this._logoActor = new St.Icon({
            gicon: this._spotifyIcon,
            style_class: 'spotify-topbar-logo',
            y_align: Clutter.ActorAlign.CENTER,
        });

        this._trackLabel = new St.Label({
            text: 'Spotify',
            style_class: 'spotify-topbar-label',
            y_align: Clutter.ActorAlign.CENTER,
        });
        this._trackLabel.clutter_text.ellipsize = Pango.EllipsizeMode.END;

        this._timeLabel = new St.Label({
            text: '',
            style_class: 'spotify-topbar-time',
            y_align: Clutter.ActorAlign.CENTER,
            visible: false,
        });

        this._infoBox.add_child(this._logoActor);
        this._infoBox.add_child(this._trackLabel);
        this._infoBox.add_child(this._timeLabel);
        this._infoBtn.set_child(this._infoBox);

        // Add to Library / Liked Songs button
        this._saveBtn = new St.Button({
            style_class: 'spotify-topbar-save-btn',
            reactive: true,
            can_focus: true,
            track_hover: true,
            y_align: Clutter.ActorAlign.CENTER,
            accessible_name: 'Save to Spotify Liked Songs',
        });
        this._saveIconActor = new St.Icon({
            gicon: this._saveIcon,
            y_align: Clutter.ActorAlign.CENTER,
        });
        this._saveBtn.set_child(this._saveIconActor);
        this._saveBtn.connect('clicked', () => this._onSaveClicked());
        this._saveBtn.connect('scroll-event', (_actor, event) => this._onScroll(event));

        // Playback controls box
        this._controlsBox = new St.BoxLayout({
            style_class: 'spotify-topbar-controls-box',
            y_align: Clutter.ActorAlign.CENTER,
        });
        this._controlsBox.connect('scroll-event', (_actor, event) => this._onScroll(event));

        this._prevBtn = this._makeIconButton('media-skip-backward-symbolic', 'Previous track', () => {
            this._mpris?.getActiveSpotifyPlayer()?.previous();
        });
        this._playPauseBtn = this._makeIconButton('media-playback-start-symbolic', 'Play or pause', () => {
            this._mpris?.getActiveSpotifyPlayer()?.playPause();
        });
        this._nextBtn = this._makeIconButton('media-skip-forward-symbolic', 'Next track', () => {
            this._mpris?.getActiveSpotifyPlayer()?.next();
        });

        this._controlsBox.add_child(this._prevBtn);
        this._controlsBox.add_child(this._playPauseBtn);
        this._controlsBox.add_child(this._nextBtn);

        this._rebuildLayoutOrder();

        const {boxName, index} = resolvePanelPlacement(this._settings.get_string('position'));
        Main.panel.addToStatusArea(INDICATOR_ROLE, this._indicator, index, boxName);

        this._applySettings();
        this._updateUi();
    }

    _makeIconButton(iconName, accessibleName, onClick) {
        const btn = new St.Button({
            style_class: 'spotify-topbar-icon-btn',
            reactive: true,
            can_focus: true,
            track_hover: true,
            y_align: Clutter.ActorAlign.CENTER,
            accessible_name: accessibleName,
        });
        btn.set_child(new St.Icon({
            icon_name: iconName,
            y_align: Clutter.ActorAlign.CENTER,
        }));
        btn.connect('clicked', onClick);
        return btn;
    }

    _rebuildLayoutOrder() {
        if (!this._rootBox)
            return;
        for (const child of [this._controlsBox, this._infoBtn, this._saveBtn]) {
            if (child?.get_parent() === this._rootBox)
                this._rootBox.remove_child(child);
        }

        const controlsPos = this._settings.get_string('controls-position');
        if (controlsPos === 'left') {
            this._rootBox.add_child(this._controlsBox);
            this._rootBox.add_child(this._saveBtn);
            this._rootBox.add_child(this._infoBtn);
        } else {
            this._rootBox.add_child(this._saveBtn);
            this._rootBox.add_child(this._infoBtn);
            this._rootBox.add_child(this._controlsBox);
        }
    }

    _recreateIndicator() {
        if (this._indicator) {
            this._indicator.destroy();
            this._indicator = null;
        }
        this._createIndicator();
    }

    _applySettings() {
        if (!this._indicator)
            return;

        this._logoActor.visible = this._settings.get_boolean('show-spotify-icon');
        this._trackLabel.visible = this._settings.get_boolean('show-track-info');
        this._controlsBox.visible = this._settings.get_boolean('show-playback-controls');

        const maxWidth = this._settings.get_int('max-width');
        this._trackLabel.style = maxWidth > 0 ? `max-width: ${maxWidth}px;` : '';
    }

    _onInfoButtonPress(event) {
        const button = event.get_button();
        if (button === 2 && this._settings.get_boolean('enable-middle-click')) {
            this._mpris?.getActiveSpotifyPlayer()?.playPause();
            return Clutter.EVENT_STOP;
        }
        if (button === 1) {
            this._toggleSpotifyWindow();
            return Clutter.EVENT_STOP;
        }
        return Clutter.EVENT_PROPAGATE;
    }

    _toggleSpotifyWindow() {
        const player = this._mpris?.getActiveSpotifyPlayer() ?? null;
        const win = findPlayerWindow(player);
        if (!win)
            return;

        const isActive = global.display.focus_window === win && !win.minimized;
        if (isActive && this._settings.get_boolean('minimize-on-second-click')) {
            win.minimize();
            return;
        }

        if (win.minimized)
            win.unminimize();
        const workspace = win.get_workspace();
        if (workspace)
            workspace.activate(global.get_current_time());
        win.activate(global.get_current_time());
    }

    _onScroll(event) {
        if (!this._settings.get_boolean('enable-volume-control'))
            return Clutter.EVENT_PROPAGATE;

        const player = this._mpris?.getActiveSpotifyPlayer();
        if (!player)
            return Clutter.EVENT_PROPAGATE;

        const dir = event.get_scroll_direction();
        if (dir === Clutter.ScrollDirection.UP) {
            player.adjustVolume(VOLUME_STEP);
            return Clutter.EVENT_STOP;
        }
        if (dir === Clutter.ScrollDirection.DOWN) {
            player.adjustVolume(-VOLUME_STEP);
            return Clutter.EVENT_STOP;
        }
        if (dir === Clutter.ScrollDirection.SMOOTH) {
            const [, dy] = event.get_scroll_delta();
            if (Math.abs(dy) > 0.01) {
                player.adjustVolume(dy < 0 ? VOLUME_STEP : -VOLUME_STEP);
                return Clutter.EVENT_STOP;
            }
        }
        return Clutter.EVENT_PROPAGATE;
    }

    _updateUi() {
        if (!this._indicator)
            return;

        const player = this._mpris?.getActiveSpotifyPlayer() ?? null;
        const hideWhenInactive = this._settings.get_boolean('hide-when-inactive');

        if (!player) {
            this._stopTimeTicker();
            this._indicator.visible = !hideWhenInactive;
            this._trackLabel.text = 'Spotify';
            this._timeLabel.text = '';
            this._timeLabel.visible = false;
            this._activeTrackId = null;
            this._savedState = null;
            this._saveBtn.visible = false;
            this._playPauseBtn.child.icon_name = 'media-playback-start-symbolic';
            return;
        }

        this._indicator.visible = true;
        this._trackLabel.text = player.displayText;

        this._updateTimestamp(player);
        if (player.isPlaying)
            this._startTimeTicker();
        else
            this._stopTimeTicker();

        this._infoBtn.visible =
            this._settings.get_boolean('show-spotify-icon') ||
            this._settings.get_boolean('show-track-info');

        this._playPauseBtn.child.icon_name = player.isPlaying
            ? 'media-playback-pause-symbolic'
            : 'media-playback-start-symbolic';
        this._playPauseBtn.reactive = player.canPlayPause;
        this._prevBtn.reactive = player.canGoPrevious;
        this._nextBtn.reactive = player.canGoNext;

        const trackId = player.spotifyTrackId;
        const showLibraryBtn = this._settings.get_boolean('show-library-button');
        this._saveBtn.visible = Boolean(showLibraryBtn && trackId);

        if (trackId !== this._activeTrackId) {
            this._activeTrackId = trackId;
            this._savedState = trackId ? this._spotifyApi.getCachedSaved(trackId) : null;
            this._updateSaveButton();
            if (trackId && this._spotifyApi.isConfigured)
                this._refreshSavedState({force: false});
        } else {
            this._updateSaveButton();
        }
    }

    _updateTimestamp(player) {
        if (!this._timeLabel)
            return;
        const text = player?.timestampText ?? '';
        const show = Boolean(text && this._settings?.get_boolean('show-track-info'));
        this._timeLabel.visible = show;
        if (show)
            this._timeLabel.text = text;
    }

    _startTimeTicker() {
        if (this._timeTimeoutId)
            return;
        this._timeTimeoutId = GLib.timeout_add_seconds(GLib.PRIORITY_DEFAULT, 1, () => {
            const player = this._mpris?.getActiveSpotifyPlayer() ?? null;
            if (!player || !player.isPlaying) {
                this._updateTimestamp(player);
                this._timeTimeoutId = 0;
                return GLib.SOURCE_REMOVE;
            }
            this._updateTimestamp(player);
            return GLib.SOURCE_CONTINUE;
        });
    }

    _stopTimeTicker() {
        if (this._timeTimeoutId) {
            GLib.source_remove(this._timeTimeoutId);
            this._timeTimeoutId = 0;
        }
    }

    _updateSaveButton() {
        if (!this._saveBtn)
            return;

        this._saveBtn.remove_style_class_name('is-saved');
        this._saveBtn.remove_style_class_name('is-unconfigured');
        this._saveBtn.remove_style_class_name('is-loading');

        if (!this._spotifyApi?.isConfigured) {
            this._saveIconActor.gicon = this._saveIcon;
            this._saveBtn.add_style_class_name('is-unconfigured');
            this._saveBtn.accessible_name = 'Connect Spotify in extension preferences to save tracks';
            return;
        }

        if (this._isSaving) {
            this._saveBtn.add_style_class_name('is-loading');
            this._saveBtn.accessible_name = 'Updating Spotify library';
            return;
        }

        if (this._savedState === true) {
            this._saveIconActor.gicon = this._savedIcon;
            this._saveBtn.add_style_class_name('is-saved');
            this._saveBtn.accessible_name = 'Remove from Spotify Liked Songs';
        } else {
            this._saveIconActor.gicon = this._saveIcon;
            this._saveBtn.accessible_name = 'Save to Spotify Liked Songs';
        }
    }

    async _refreshSavedState({force = false} = {}) {
        const trackId = this._activeTrackId;
        if (!trackId || !this._spotifyApi?.isConfigured)
            return;

        const seq = ++this._checkSeq;
        try {
            const saved = await this._spotifyApi.checkSaved(trackId, {force});
            if (seq !== this._checkSeq || trackId !== this._activeTrackId)
                return;
            this._savedState = saved;
            this._updateSaveButton();
        } catch (e) {
            if (e.message === 'NOT_CONFIGURED' || e.message === 'DESTROYED')
                return;
            console.warn(`[spotify-topbar] Failed to check saved state: ${e.message}`);
        }
    }

    async _onSaveClicked() {
        if (!this._spotifyApi?.isConfigured) {
            this.openPreferences();
            return;
        }

        const trackId = this._activeTrackId;
        if (!trackId || this._isSaving)
            return;

        const prevSaved = this._savedState;
        const targetSaved = prevSaved !== true;

        this._isSaving = true;
        this._savedState = targetSaved;
        this._updateSaveButton();

        try {
            await this._spotifyApi.setSaved(trackId, targetSaved);
            if (trackId === this._activeTrackId)
                this._savedState = targetSaved;
        } catch (e) {
            if (trackId === this._activeTrackId)
                this._savedState = prevSaved;
            console.warn(`[spotify-topbar] Failed to update Liked Songs: ${e.message}`);
        } finally {
            this._isSaving = false;
            this._updateSaveButton();
        }
    }

    disable() {
        this._stopTimeTicker();

        if (this._settings && this._settingsChangedId) {
            this._settings.disconnect(this._settingsChangedId);
            this._settingsChangedId = 0;
        }
        this._settings = null;

        this._mpris?.destroy();
        this._mpris = null;

        this._spotifyApi?.destroy();
        this._spotifyApi = null;

        if (this._indicator) {
            this._indicator.destroy();
            this._indicator = null;
        }

        this._rootBox = null;
        this._infoBtn = null;
        this._infoBox = null;
        this._logoActor = null;
        this._trackLabel = null;
        this._timeLabel = null;
        this._saveBtn = null;
        this._saveIconActor = null;
        this._controlsBox = null;
        this._prevBtn = null;
        this._playPauseBtn = null;
        this._nextBtn = null;
        this._spotifyIcon = null;
        this._saveIcon = null;
        this._savedIcon = null;
        this._activeTrackId = null;
        this._savedState = null;
    }
}
