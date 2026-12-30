import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import Meta from 'gi://Meta';
import St from 'gi://St';
import {Extension, gettext as _} from 'resource:///org/gnome/shell/extensions/extension.js';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import * as MessageTray from 'resource:///org/gnome/shell/ui/messageTray.js';
import {LEGACY} from './legacyList.js';

const MAX_FAILURES = 5;
const HEALTHY_US = 10 * GLib.USEC_PER_SEC;

function legacyInUse() {
    const enabled = global.settings.get_strv('enabled-extensions');
    const disabled = global.settings.get_strv('disabled-extensions');
    const roots = [GLib.get_user_data_dir(), ...GLib.get_system_data_dirs()];
    return LEGACY.find(([uuid]) => enabled.includes(uuid) && !disabled.includes(uuid) &&
        roots.some(root => GLib.file_test(
            `${root}/gnome-shell/extensions/${uuid}/metadata.json`, GLib.FileTest.EXISTS)));
}

export default class BancadaExtension extends Extension {
    enable() {
        this._settings = this.getSettings();
        this._failures = 0;
        this._relaunchId = 0;
        this._windows = new Map();
        global.settings.connectObject(
            'changed::enabled-extensions', () => this._sync(),
            'changed::disabled-extensions', () => this._sync(), this);
        this._settings.connectObject('changed::replace-legacy', () => {
            if (!this._settings.get_boolean('replace-legacy'))
                return;
            this._settings.set_boolean('replace-legacy', false);
            this._replaceLegacy();
        }, this);
        Main.layoutManager.connectObject('monitors-changed', () => this._sendGeometry(), this);
        global.display.connectObject(
            'workareas-changed', () => this._sendGeometry(),
            'window-created', (_d, window) => this._windowCreated(window), this);
        this._sync();
    }

    disable() {
        global.settings.disconnectObject(this);
        this._settings.disconnectObject(this);
        Main.layoutManager.disconnectObject(this);
        global.display.disconnectObject(this);
        this._stop();
        this._source?.destroy();
        this._settings = null;
    }

    // Duas extensões de ícones ao mesmo tempo desenhariam uma sobre a outra
    _sync() {
        const legacy = legacyInUse();
        if (legacy) {
            this._stop();
            if (!this._settings.get_boolean('legacy-declined'))
                this._offer(legacy[1]);
        } else {
            this._source?.destroy();
            if (!this._client && !this._relaunchId)
                this._start();
        }
    }

    _offer(name) {
        if (this._source)
            return;
        this._source = new MessageTray.Source({
            title: this.metadata.name,
            iconName: 'user-desktop-symbolic',
        });
        this._source.connect('destroy', () => (this._source = null));
        Main.messageTray.add(this._source);
        const notification = new MessageTray.Notification({
            source: this._source,
            title: _('%s found').format(name),
            body: _('Import its icon positions and settings and use Bancada instead? %s will be turned off, not uninstalled.').format(name),
            iconName: 'user-desktop-symbolic',
            urgency: MessageTray.Urgency.CRITICAL,
        });
        notification.addAction(_('Not now'), () =>
            this._settings.set_boolean('legacy-declined', true));
        notification.addAction(_('Import and replace'), () => {
            // A notificação se fecha sozinha depois da ação
            this._source = null;
            this._replaceLegacy();
        });
        this._source.addNotification(notification);
    }

    _replaceLegacy() {
        this._settings.set_boolean('imported', false);
        for (let legacy = legacyInUse(); legacy; legacy = legacyInUse()) {
            if (!Main.extensionManager.disableExtension(legacy[0]))
                break;
        }
    }

    _start() {
        const launcher = new Gio.SubprocessLauncher({flags: Gio.SubprocessFlags.STDIN_PIPE});
        launcher.set_cwd(GLib.get_home_dir());
        let client;
        try {
            client = Meta.WaylandClient.new_subprocess(global.context, launcher,
                ['gjs', '-m', `${this.path}/app/main.js`]);
        } catch (e) {
            this.getLogger().error(`could not start: ${e.message}`);
            return;
        }
        this._client = client;
        this._sent = null;
        const started = GLib.get_monotonic_time();
        client.get_subprocess().wait_async(null, (process, res) => {
            process.wait_finish(res);
            if (this._client !== client)
                return;
            this._client = null;
            this._failures = GLib.get_monotonic_time() - started > HEALTHY_US ? 1 : this._failures + 1;
            if (this._failures > MAX_FAILURES) {
                this.getLogger().error('the desktop keeps closing; giving up');
                return;
            }
            this._relaunchId = GLib.timeout_add_seconds(GLib.PRIORITY_DEFAULT, this._failures, () => {
                this._relaunchId = 0;
                this._start();
                return GLib.SOURCE_REMOVE;
            });
        });
        this._sendGeometry();
    }

    _stop() {
        if (this._relaunchId)
            GLib.source_remove(this._relaunchId);
        this._relaunchId = 0;
        const client = this._client;
        this._client = null;
        for (const window of this._windows.keys())
            window.disconnectObject(this);
        this._windows.clear();
        // O aplicativo salva o que falta e sai
        client?.get_subprocess().send_signal(15);
    }

    // Área livre de cada monitor, identificado pelo conector (HDMI-1, eDP-1...)
    _screens() {
        const {monitors, primaryIndex} = Main.layoutManager;
        const logical = global.backend.get_monitor_manager().get_logical_monitors();
        return monitors.map((monitor, index) => ({
            key: logical.find(l => l.get_number() === index)
                ?.get_monitors()[0]?.get_connector() ?? `${index}`,
            primary: index === primaryIndex,
            monitor,
            area: Main.layoutManager.getWorkAreaForMonitor(index),
        }));
    }

    _sendGeometry() {
        const screens = this._screens();
        if (!this._client || screens.length === 0)
            return;
        const {scaleFactor} = St.ThemeContext.get_for_stage(global.stage);
        const line = JSON.stringify({
            screens: screens.map(({key, primary, monitor, area}) => ({
                key,
                primary,
                monitorX: Math.round(monitor.x / scaleFactor),
                monitorY: Math.round(monitor.y / scaleFactor),
                x: Math.round(area.x / scaleFactor),
                y: Math.round(area.y / scaleFactor),
                width: Math.floor(area.width / scaleFactor),
                height: Math.floor(area.height / scaleFactor),
            })),
        });
        if (line !== this._sent) {
            try {
                this._client.get_subprocess().get_stdin_pipe()
                    .write_all(new TextEncoder().encode(`${line}\n`), null);
                this._sent = line;
            } catch (e) {
                this.getLogger().warn(e.message);
            }
        }
        for (const window of this._windows.keys())
            this._place(window);
    }

    _windowCreated(window) {
        if (!this._client?.owns_window(window))
            return;
        // O título, que diz o monitor, pode chegar depois da janela
        this._windows.set(window, null);
        const adopt = () => {
            const [, key] = /^Bancada (.+)$/.exec(window.get_title() ?? '') ?? [];
            if (!key || this._windows.get(window))
                return;
            this._windows.set(window, key);
            window.set_type(Meta.WindowType.DESKTOP);
            window.stick();
            // Antes de aparecer, a janela ainda não pode ser movida
            if (window.get_frame_rect().width > 0)
                this._place(window);
        };
        window.connectObject(
            'notify::title', adopt,
            'shown', () => this._place(window),
            'size-changed', () => this._place(window),
            'unmanaged', () => {
                window.disconnectObject(this);
                this._windows.delete(window);
            }, this);
        adopt();
    }

    _place(window) {
        const key = this._windows.get(window);
        const area = this._screens().find(s => s.key === key)?.area;
        if (!area)
            return;
        const rect = window.get_frame_rect();
        if (rect.x !== area.x || rect.y !== area.y ||
            rect.width !== area.width || rect.height !== area.height)
            window.move_resize_frame(false, area.x, area.y, area.width, area.height);
    }
}
