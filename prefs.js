import Adw from 'gi://Adw';
import Gdk from 'gi://Gdk';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import Gtk from 'gi://Gtk';

import {ExtensionPreferences} from 'resource:///org/gnome/Shell/Extensions/js/extensions/prefs.js';

const REDIRECT_URI = 'http://127.0.0.1:8888/callback';
const DASHBOARD_URL = 'https://developer.spotify.com/dashboard';

const POSITIONS = [
    ['leftmost-right', 'Leftmost Right (Recommended)'],
    ['mid-right', 'Mid Right'],
    ['far-right', 'Far Right'],
    ['far-left', 'Far Left'],
    ['mid-left', 'Mid Left'],
    ['rightmost-left', 'Rightmost Left'],
    ['middle-left', 'Middle Left'],
    ['center', 'Center'],
    ['middle-right', 'Middle Right'],
];

const CONTROLS_POSITIONS = [
    ['right', 'Right of track info'],
    ['left', 'Left of track info'],
];

function getAuthPath() {
    return GLib.build_filenamev([
        GLib.get_user_config_dir(),
        'dock-media-preview',
        'spotify-auth.json',
    ]);
}

function readAuthFile() {
    try {
        const file = Gio.File.new_for_path(getAuthPath());
        if (!file.query_exists(null))
            return {};
        const [ok, contents] = file.load_contents(null);
        if (!ok)
            return {};
        const parsed = JSON.parse(new TextDecoder('utf-8').decode(contents));
        return parsed && typeof parsed === 'object' ? parsed : {};
    } catch {
        return {};
    }
}

function writeAuthFile(data) {
    const path = getAuthPath();
    const dir = GLib.path_get_dirname(path);
    GLib.mkdir_with_parents(dir, 0o700);
    const json = JSON.stringify(data, null, 2) + '\n';
    GLib.file_set_contents_full(
        path,
        json,
        GLib.FileSetContentsFlags.CONSISTENT,
        0o600
    );
}

export default class SpotifyTopbarPreferences extends ExtensionPreferences {
    fillPreferencesWindow(window) {
        window.set_default_size(560, 620);
        const settings = this.getSettings();
        let activeProc = null;

        // --- General Page ---
        const generalPage = new Adw.PreferencesPage({
            title: 'Top Bar',
            icon_name: 'preferences-desktop-display-symbolic',
        });
        window.add(generalPage);

        const layoutGroup = new Adw.PreferencesGroup({
            title: 'Placement & Layout',
            description: 'Defaults to Leftmost Right so it stays clear of your Global Menu and right-pinned clock.',
        });
        generalPage.add(layoutGroup);

        const positionModel = new Gtk.StringList();
        for (const [, label] of POSITIONS)
            positionModel.append(label);
        const positionRow = new Adw.ComboRow({
            title: 'Top Bar Position',
            model: positionModel,
        });
        const currentPos = settings.get_string('position');
        const posIdx = Math.max(0, POSITIONS.findIndex(([id]) => id === currentPos));
        positionRow.selected = posIdx;
        positionRow.connect('notify::selected', () => {
            const entry = POSITIONS[positionRow.selected];
            if (entry)
                settings.set_string('position', entry[0]);
        });
        layoutGroup.add(positionRow);

        const ctrlPosModel = new Gtk.StringList();
        for (const [, label] of CONTROLS_POSITIONS)
            ctrlPosModel.append(label);
        const ctrlPosRow = new Adw.ComboRow({
            title: 'Playback Controls Position',
            model: ctrlPosModel,
        });
        const currentCtrlPos = settings.get_string('controls-position');
        ctrlPosRow.selected = Math.max(0, CONTROLS_POSITIONS.findIndex(([id]) => id === currentCtrlPos));
        ctrlPosRow.connect('notify::selected', () => {
            const entry = CONTROLS_POSITIONS[ctrlPosRow.selected];
            if (entry)
                settings.set_string('controls-position', entry[0]);
        });
        layoutGroup.add(ctrlPosRow);

        const maxWidthRow = new Adw.SpinRow({
            title: 'Max Track Info Width (px)',
            subtitle: 'Set to 0 for no width limit',
            adjustment: new Gtk.Adjustment({
                lower: 0,
                upper: 800,
                step_increment: 10,
                page_increment: 40,
            }),
        });
        settings.bind('max-width', maxWidthRow, 'value', Gio.SettingsBindFlags.DEFAULT);
        layoutGroup.add(maxWidthRow);

        const visibilityGroup = new Adw.PreferencesGroup({
            title: 'Display & Behavior',
        });
        generalPage.add(visibilityGroup);

        const switches = [
            ['hide-when-inactive', 'Hide When Inactive', 'Only show in the top bar while Spotify is running'],
            ['show-spotify-icon', 'Show Spotify Icon', 'Display the Spotify logo next to track info'],
            ['show-track-info', 'Show Artist & Track Info', 'Display the currently playing artist/show and title'],
            ['show-library-button', 'Show Add to Library Button', 'Toggle Liked Songs save/unsave directly from the top bar'],
            ['show-playback-controls', 'Show Playback Controls', 'Show Previous, Play/Pause, and Next buttons'],
            ['enable-volume-control', 'Volume Control via Scroll Wheel', 'Scroll over the indicator to adjust Spotify volume'],
            ['enable-middle-click', 'Middle-Click Play/Pause', 'Toggle playback with a middle-click on the track info'],
            ['minimize-on-second-click', 'Minimize on Second Click', 'Clicking while Spotify is focused minimizes its window'],
        ];

        for (const [key, title, subtitle] of switches) {
            const row = new Adw.SwitchRow({title, subtitle});
            settings.bind(key, row, 'active', Gio.SettingsBindFlags.DEFAULT);
            visibilityGroup.add(row);
        }

        // --- Spotify Account Page ---
        const authPage = new Adw.PreferencesPage({
            title: 'Spotify Account',
            icon_name: 'audio-x-generic-symbolic',
        });
        window.add(authPage);

        const connGroup = new Adw.PreferencesGroup({
            title: 'Spotify Liked Songs',
            description: 'Shares the same secure OAuth PKCE credentials as Dock Media Preview (~/.config/dock-media-preview/spotify-auth.json).',
        });
        authPage.add(connGroup);

        const statusRow = new Adw.ActionRow({
            title: 'Status',
            subtitle: 'Not connected',
        });
        const statusIcon = new Gtk.Image({
            icon_name: 'dialog-information-symbolic',
            valign: Gtk.Align.CENTER,
        });
        statusRow.add_prefix(statusIcon);
        connGroup.add(statusRow);

        const clientIdRow = new Adw.EntryRow({
            title: 'Spotify Client ID',
            show_apply_button: false,
        });
        connGroup.add(clientIdRow);

        const actionsRow = new Adw.ActionRow({
            title: 'Account Authorization',
            subtitle: 'Opens Spotify in your browser using OAuth 2.0 PKCE',
        });

        const btnBox = new Gtk.Box({
            orientation: Gtk.Orientation.HORIZONTAL,
            spacing: 8,
            valign: Gtk.Align.CENTER,
        });

        const disconnectBtn = new Gtk.Button({
            label: 'Disconnect',
            valign: Gtk.Align.CENTER,
            visible: false,
        });
        disconnectBtn.add_css_class('destructive-action');

        const connectBtn = new Gtk.Button({
            label: 'Connect Spotify',
            valign: Gtk.Align.CENTER,
        });
        connectBtn.add_css_class('suggested-action');

        btnBox.append(disconnectBtn);
        btnBox.append(connectBtn);
        actionsRow.add_suffix(btnBox);
        connGroup.add(actionsRow);

        const showToast = text => {
            window.add_toast(new Adw.Toast({title: text, timeout: 4}));
        };

        const refreshUi = () => {
            const auth = readAuthFile();
            if (auth.client_id && !clientIdRow.text)
                clientIdRow.text = auth.client_id;

            const connected = Boolean(
                auth.client_id && (auth.refresh_token || auth.access_token)
            );

            if (connected) {
                statusRow.subtitle = auth.display_name
                    ? `Connected as ${auth.display_name}`
                    : 'Connected to Spotify';
                statusIcon.icon_name = 'emblem-ok-symbolic';
                connectBtn.label = 'Reconnect';
                disconnectBtn.visible = true;
            } else {
                statusRow.subtitle = 'Not connected';
                statusIcon.icon_name = 'dialog-information-symbolic';
                connectBtn.label = 'Connect Spotify';
                disconnectBtn.visible = false;
            }
        };

        connectBtn.connect('clicked', () => {
            const clientId = clientIdRow.text.trim();
            if (!clientId) {
                showToast('Enter your Spotify Client ID first.');
                return;
            }

            const existing = readAuthFile();
            try {
                writeAuthFile({...existing, client_id: clientId});
            } catch (e) {
                showToast(`Failed to save Client ID: ${e.message}`);
                return;
            }

            if (activeProc) {
                try {
                    activeProc.force_exit();
                } catch {
                    // Ignore
                }
                activeProc = null;
            }

            const helperPath = GLib.build_filenamev([this.path, 'spotify-auth.py']);
            connectBtn.sensitive = false;
            disconnectBtn.sensitive = false;
            statusRow.subtitle = 'Waiting for Spotify login in your browser…';

            try {
                activeProc = Gio.Subprocess.new(
                    ['python3', helperPath, '--client-id', clientId],
                    Gio.SubprocessFlags.STDOUT_PIPE | Gio.SubprocessFlags.STDERR_PIPE
                );
            } catch (e) {
                connectBtn.sensitive = true;
                disconnectBtn.sensitive = true;
                refreshUi();
                showToast(`Failed to launch auth helper: ${e.message}`);
                return;
            }

            activeProc.communicate_utf8_async(null, null, (proc, res) => {
                let ok = false;
                let stderrText = '';
                try {
                    const [, , stderr] = proc.communicate_utf8_finish(res);
                    ok = proc.get_successful();
                    stderrText = (stderr || '').trim();
                } catch (e) {
                    stderrText = e.message;
                }

                if (activeProc === proc)
                    activeProc = null;

                connectBtn.sensitive = true;
                disconnectBtn.sensitive = true;
                refreshUi();

                if (ok)
                    showToast('Spotify connected! You can now save tracks from the top bar.');
                else
                    showToast(stderrText.split('\n')[0] || 'Authorization did not complete.');
            });
        });

        disconnectBtn.connect('clicked', () => {
            const existing = readAuthFile();
            try {
                const clientId = (clientIdRow.text || existing.client_id || '').trim();
                if (clientId)
                    writeAuthFile({client_id: clientId});
                else
                    Gio.File.new_for_path(getAuthPath()).delete(null);
            } catch {
                // Ignore
            }
            refreshUi();
            showToast('Disconnected Spotify.');
        });

        window.connect('close-request', () => {
            if (activeProc) {
                try {
                    activeProc.force_exit();
                } catch {
                    // Ignore
                }
                activeProc = null;
            }
            return false;
        });

        const setupGroup = new Adw.PreferencesGroup({
            title: 'One-Time Setup',
            description: 'Only needed if you have not already connected via Dock Media Preview:',
        });
        authPage.add(setupGroup);

        const step1Row = new Adw.ActionRow({
            title: '1. Create an app in the Spotify Developer Dashboard',
            subtitle: 'Select "Web API" when asked which APIs you plan to use.',
        });
        const openDashBtn = new Gtk.Button({
            label: 'Open Dashboard',
            valign: Gtk.Align.CENTER,
        });
        openDashBtn.connect('clicked', () => {
            const launcher = new Gtk.UriLauncher({uri: DASHBOARD_URL});
            launcher.launch(window, null, () => {});
        });
        step1Row.add_suffix(openDashBtn);
        setupGroup.add(step1Row);

        const step2Row = new Adw.ActionRow({
            title: '2. Add this Redirect URI in your app settings',
            subtitle: REDIRECT_URI,
        });
        const copyUriBtn = new Gtk.Button({
            icon_name: 'edit-copy-symbolic',
            tooltip_text: 'Copy Redirect URI',
            valign: Gtk.Align.CENTER,
        });
        copyUriBtn.connect('clicked', () => {
            const display = Gdk.Display.get_default();
            display?.get_clipboard()?.set(REDIRECT_URI);
            showToast('Copied Redirect URI to clipboard.');
        });
        step2Row.add_suffix(copyUriBtn);
        setupGroup.add(step2Row);

        refreshUi();
    }
}
