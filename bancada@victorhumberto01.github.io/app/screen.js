import Adw from 'gi://Adw?version=1';
import Gtk from 'gi://Gtk?version=4.0';

// Uma janela por monitor. O título diz à extensão em qual monitor ela fica.
export class Screen {
    constructor(app, area) {
        this.key = area.key;
        this.area = area;
        // Uma grade para os ícones e outra, na escala escolhida, para os widgets
        this.grid = null;
        this.widgetGrid = null;
        this.layer = new Gtk.Fixed({focusable: true, hexpand: true, vexpand: true});
        this.band = new Gtk.Box({css_classes: ['rubberband'], visible: false});
        const top = new Gtk.Fixed({can_target: false});
        top.put(this.band, 0, 0);
        const overlay = new Gtk.Overlay({child: this.layer});
        overlay.add_overlay(top);
        this.toasts = new Adw.ToastOverlay({child: overlay});
        this.window = new Gtk.ApplicationWindow({
            application: app,
            title: `Bancada ${area.key}`,
            decorated: false,
            css_classes: ['bancada'],
            child: this.toasts,
            default_width: area.width,
            default_height: area.height,
        });
        this.window.connect('close-request', () => true);
    }

    get primary() {
        return this.area.primary;
    }

    // O monitor principal não é nomeado: os ícones seguem quem for o principal
    mark(cell) {
        return this.primary ? [cell[0], cell[1]] : [cell[0], cell[1], this.key];
    }

    contains(x, y) {
        return x >= this.area.x && x < this.area.x + this.area.width &&
            y >= this.area.y && y < this.area.y + this.area.height;
    }
}
