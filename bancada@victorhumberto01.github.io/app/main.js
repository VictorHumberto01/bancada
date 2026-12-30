import Adw from 'gi://Adw?version=1';
import Gdk from 'gi://Gdk?version=4.0';
import Gio from 'gi://Gio';
import GioUnix from 'gi://GioUnix';
import GLib from 'gi://GLib';
import GLibUnix from 'gi://GLibUnix';
import Gtk from 'gi://Gtk?version=4.0';
import {ROOT} from './i18n.js';
import {Desktop} from './desktop.js';

Math.clamp ??= (x, low, high) => Math.min(Math.max(x, low), high);

const source = Gio.SettingsSchemaSource.new_from_directory(`${ROOT}/schemas`,
    Gio.SettingsSchemaSource.get_default(), false);
const settings = new Gio.Settings({
    settings_schema: source.lookup('org.gnome.shell.extensions.bancada', true),
});

const app = new Adw.Application({
    application_id: 'io.github.victorhumberto01.Bancada',
    flags: Gio.ApplicationFlags.NON_UNIQUE,
});
let desktop = null;

app.connect('startup', () => {
    const css = new Gtk.CssProvider();
    css.load_from_path(`${ROOT}/app/style.css`);
    Gtk.StyleContext.add_provider_for_display(Gdk.Display.get_default(), css,
        Gtk.STYLE_PROVIDER_PRIORITY_APPLICATION);
});

// O GNOME Shell manda a área livre da tela, uma linha de JSON por mudança
const input = new Gio.DataInputStream({
    base_stream: new GioUnix.InputStream({fd: 0, close_fd: false}),
});
function listen() {
    input.read_line_async(GLib.PRIORITY_DEFAULT, null, (stream, res) => {
        const [line] = stream.read_line_finish_utf8(res);
        if (line === null) {
            app.quit();
            return;
        }
        const message = JSON.parse(line);
        // Até o próximo login, a versão 1.0 da extensão ainda manda um monitor só
        const areas = message.screens ?? [{...message, key: 'primary', primary: true}];
        if (desktop)
            desktop.setAreas(areas);
        else
            desktop = new Desktop(app, settings, areas);
        listen();
    });
}

app.connect('activate', () => {
    app.hold();
    listen();
});
app.connect('shutdown', () => desktop?.close());
GLibUnix.signal_add(GLib.PRIORITY_DEFAULT, 15, () => {
    app.quit();
    return GLib.SOURCE_REMOVE;
});

app.run([]);
