import Adw from 'gi://Adw?version=1';
import Gdk from 'gi://Gdk?version=4.0';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import GObject from 'gi://GObject';
import Gtk from 'gi://Gtk?version=4.0';
import Pango from 'gi://Pango';

// Margem externa (6) mais a interna (14), como no style.css
const PADDING = 20;

// Cada widget só atualiza enquanto a área de trabalho está visível.
export const Widget = GObject.registerClass(
class BancadaWidget extends Gtk.Overlay {
    _init(config, desktop, seconds = 0) {
        super._init({css_classes: ['widget'], overflow: Gtk.Overflow.HIDDEN});
        this.config = config;
        this.desktop = desktop;
        this.w = this.h = 160;
        this._seconds = seconds;
        this._timer = 0;
        this.body = new Gtk.Box({
            orientation: Gtk.Orientation.VERTICAL, spacing: 6, css_classes: ['body'],
        });
        // Com EXTERNAL o conteúdo nunca impede o widget de encolher
        this.child = new Gtk.ScrolledWindow({
            child: this.body,
            hscrollbar_policy: Gtk.PolicyType.EXTERNAL,
            vscrollbar_policy: Gtk.PolicyType.EXTERNAL,
        });
        const grip = new Gtk.DrawingArea({
            css_classes: ['grip'],
            content_width: 24, content_height: 24,
            halign: Gtk.Align.END, valign: Gtk.Align.END,
            cursor: Gdk.Cursor.new_from_name('se-resize', null),
        });
        grip.set_draw_func((area, cr) => {
            setColor(cr, area.get_color());
            cr.setLineWidth(3);
            cr.setLineCap(1);
            cr.arc(8, 8, 10, 0.15, Math.PI / 2 - 0.15);
            cr.stroke();
            cr.$dispose();
        });
        this.add_overlay(grip);
    }

    save() {
        this.desktop.store.save();
    }

    refresh() {}

    // Chamado quando o tamanho muda; w e h já descontam as margens
    arrange() {}

    fit(width, height) {
        const w = width - 2 * PADDING;
        const h = height - 2 * PADDING;
        if (this._fitted && w === this.w && h === this.h)
            return;
        this._fitted = true;
        this.w = w;
        this.h = h;
        this.arrange();
    }

    get active() {
        return !!this._active;
    }

    set active(active) {
        this._active = active;
        if (this._timer)
            GLib.source_remove(this._timer);
        this._timer = 0;
        if (!active)
            return;
        this.refresh();
        if (this._seconds) {
            this._timer = GLib.timeout_add_seconds(GLib.PRIORITY_DEFAULT, this._seconds, () => {
                this.refresh();
                return GLib.SOURCE_CONTINUE;
            });
        }
    }

    stop() {
        this.active = false;
    }
});

export function clear(box) {
    for (let child = box.get_first_child(); child; child = box.get_first_child())
        box.remove(child);
}

export function label(text = '', ...classes) {
    return new Gtk.Label({
        label: text, css_classes: classes, ellipsize: Pango.EllipsizeMode.END,
    });
}

export function fontSize(widget, px) {
    const attributes = new Pango.AttrList();
    attributes.insert(Pango.attr_size_new_absolute(Math.round(px) * Pango.SCALE));
    widget.attributes = attributes;
}

export function iconButton(icon, tooltip, action, ...classes) {
    const button = new Gtk.Button({
        icon_name: icon, tooltip_text: tooltip, valign: Gtk.Align.CENTER,
        // Um botão de destaque não pode ser também plano: ficaria sem fundo
        css_classes: ['circular', ...classes.length ? classes : ['flat']],
    });
    button.connect('clicked', action);
    return button;
}

export function heading(text, ...suffixes) {
    const row = new Gtk.Box({spacing: 4});
    const title = label(text, 'heading');
    title.xalign = 0;
    title.hexpand = true;
    row.append(title);
    suffixes.forEach(s => row.append(s));
    row.title = title;
    return row;
}

// Mensagem no meio do widget, com um botão opcional
export function placeholder(icon, text, action = null, run = null) {
    const box = new Gtk.Box({
        orientation: Gtk.Orientation.VERTICAL, spacing: 8, vexpand: true,
        valign: Gtk.Align.CENTER, halign: Gtk.Align.CENTER,
    });
    box.append(new Gtk.Image({icon_name: icon, pixel_size: 32, css_classes: ['dimmed']}));
    box.append(new Gtk.Label({
        label: text, wrap: true, justify: Gtk.Justification.CENTER, css_classes: ['dimmed'],
    }));
    if (action) {
        const button = new Gtk.Button({label: action, halign: Gtk.Align.CENTER, css_classes: ['pill-small']});
        button.connect('clicked', run);
        box.append(button);
    }
    return box;
}

export const accent = () => Adw.StyleManager.get_default().get_accent_color_rgba();

export function setColor(cr, color, alpha = 1) {
    cr.setSourceRGBA(color.red, color.green, color.blue, color.alpha * alpha);
}

export function drawing(width, height, draw) {
    const area = new Gtk.DrawingArea({content_width: width, content_height: height});
    area.set_draw_func((self, cr, w, h) => {
        try {
            draw(cr, w, h, self.get_color());
        } finally {
            cr.$dispose();
        }
    });
    return area;
}

// Anel de progresso com alguma coisa no meio
export const Ring = GObject.registerClass(
class BancadaRing extends Gtk.Overlay {
    _init(size, width, center) {
        super._init({halign: Gtk.Align.CENTER, valign: Gtk.Align.CENTER});
        this.fraction = 0;
        this.color = null;
        this._area = drawing(size, size, (cr, w, h, fg) => {
            const radius = Math.min(w, h) / 2 - width / 2;
            cr.setLineWidth(width);
            cr.setLineCap(1);
            setColor(cr, fg, 0.13);
            cr.arc(w / 2, h / 2, radius, 0, 2 * Math.PI);
            cr.stroke();
            if (this.fraction <= 0)
                return;
            setColor(cr, this.color ?? accent());
            cr.arc(w / 2, h / 2, radius, -Math.PI / 2,
                -Math.PI / 2 + 2 * Math.PI * Math.min(1, this.fraction));
            cr.stroke();
        });
        this.child = this._area;
        center.halign = Gtk.Align.CENTER;
        center.valign = Gtk.Align.CENTER;
        this.add_overlay(center);
    }

    update(fraction, color = null) {
        this.fraction = fraction;
        this.color = color;
        this._area.queue_draw();
    }

    resize(size) {
        this._area.content_width = this._area.content_height = Math.round(size);
    }
});

// Gráfico de linha preenchida; os valores vão de 0 a max
export function sparkline(cr, w, h, values, max, color, slots) {
    if (values.length < 2 || max <= 0)
        return;
    const step = w / (slots - 1);
    const x0 = w - (values.length - 1) * step;
    const y = v => h - 1 - (h - 3) * Math.min(1, v / max);
    cr.moveTo(x0, y(values[0]));
    values.forEach((v, i) => cr.lineTo(x0 + i * step, y(v)));
    setColor(cr, color);
    cr.setLineWidth(2);
    cr.strokePreserve();
    cr.lineTo(w, h);
    cr.lineTo(x0, h);
    cr.closePath();
    setColor(cr, color, 0.18);
    cr.fill();
}

const clockSettings = new Gio.Settings({schema_id: 'org.gnome.desktop.interface'});

export function clockTime(date) {
    const twelve = clockSettings.get_string('clock-format') === '12h';
    return date.format(twelve ? '%-I:%M %p' : '%H:%M').trim();
}

export const now = () => GLib.DateTime.new_now_local();
export const isoDay = date => date.format('%F');

export function rgba(text) {
    const color = new Gdk.RGBA();
    color.parse(text);
    return color;
}

export function notify(title, body, icon) {
    Gio.DBus.session.call('org.freedesktop.Notifications', '/org/freedesktop/Notifications',
        'org.freedesktop.Notifications', 'Notify',
        new GLib.Variant('(susssasa{sv}i)', ['Bancada', 0, icon, title, body, [],
            {'sound-name': new GLib.Variant('s', 'complete')}, -1]),
        null, Gio.DBusCallFlags.NONE, -1, null, null);
}
