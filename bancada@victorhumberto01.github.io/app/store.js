import Gio from 'gi://Gio';
import GLib from 'gi://GLib';

const SAVE_MS = 400;

// Posições dos ícones (em células da grade) e widgets.
export class Store {
    constructor() {
        this._path = GLib.build_filenamev([GLib.get_user_config_dir(), 'bancada', 'layout.json']);
        this._timer = 0;
        let data = {};
        try {
            const [, bytes] = GLib.file_get_contents(this._path);
            data = JSON.parse(new TextDecoder().decode(bytes));
        } catch (e) {
            if (!e.matches?.(GLib.FileError, GLib.FileError.NOENT)) {
                console.warn(`layout.json: ${e.message}`);
                // Guarda o arquivo ilegível em vez de gravar por cima
                const file = Gio.File.new_for_path(this._path);
                try {
                    file.move(Gio.File.new_for_path(`${this._path}.bak`),
                        Gio.FileCopyFlags.OVERWRITE, null, null);
                } catch (error) {
                    console.warn(error.message);
                }
            }
        }
        this.positions = new Map(Object.entries(data.positions ?? {}));
        this.widgets = data.widgets ?? [];
        // Escala em que as posições dos widgets foram guardadas
        this.widgetScale = data.widgetScale ?? 100;
    }

    save() {
        if (this._timer)
            return;
        this._timer = GLib.timeout_add(GLib.PRIORITY_DEFAULT, SAVE_MS, () => {
            this._timer = 0;
            this._write();
            return GLib.SOURCE_REMOVE;
        });
    }

    flush() {
        if (!this._timer)
            return;
        GLib.source_remove(this._timer);
        this._timer = 0;
        this._write();
    }

    _write() {
        const data = {
            version: 1,
            positions: Object.fromEntries(this.positions),
            widgetScale: this.widgetScale,
            widgets: this.widgets,
        };
        try {
            GLib.mkdir_with_parents(GLib.path_get_dirname(this._path), 0o700);
            Gio.File.new_for_path(this._path).replace_contents(
                new TextEncoder().encode(JSON.stringify(data, null, 2)), null, false,
                Gio.FileCreateFlags.PRIVATE, null);
        } catch (e) {
            console.warn(`layout.json: ${e.message}`);
        }
    }
}
