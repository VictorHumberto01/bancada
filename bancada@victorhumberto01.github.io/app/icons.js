import Gdk from 'gi://Gdk?version=4.0';
import GObject from 'gi://GObject';
import Gio from 'gi://Gio';
import Gtk from 'gi://Gtk?version=4.0';
import Pango from 'gi://Pango';
import {_, format, ngettext} from './i18n.js';
import {load} from './thumbnails.js';

// O Gtk.Picture pede o tamanho original da imagem; este fica no pedido
export const Art = GObject.registerClass(
class BancadaArt extends Gtk.Picture {
    _init(params, size) {
        super._init(params);
        this.fit(size, size);
    }

    fit(width, height) {
        this._size = [width, height];
        this.queue_resize();
    }

    vfunc_get_request_mode() {
        return Gtk.SizeRequestMode.CONSTANT_SIZE;
    }

    vfunc_measure(orientation) {
        const size = this._size?.[orientation === Gtk.Orientation.HORIZONTAL ? 0 : 1] ?? 0;
        return [size, size, -1, -1];
    }
});

function picture(item, size) {
    const theme = Gtk.IconTheme.get_for_display(Gdk.Display.get_default());
    const paintable = theme.lookup_by_gicon(
        item.gicon ?? new Gio.ThemedIcon({name: 'text-x-generic'}), size, 1,
        Gtk.TextDirection.NONE, 0);
    const view = new Art({
        paintable,
        content_fit: Gtk.ContentFit.CONTAIN,
        can_shrink: true,
        halign: Gtk.Align.CENTER,
        valign: Gtk.Align.CENTER,
        css_classes: ['picture'],
    }, size);
    load(item, texture => {
        view.paintable = texture;
        view.add_css_class('thumbnail');
        // Encosta a moldura na imagem, em vez de deixar faixas vazias
        const ratio = texture.get_width() / texture.get_height();
        view.fit(Math.round(ratio >= 1 ? size : size * ratio),
            Math.round(ratio >= 1 ? size / ratio : size));
    });
    return view;
}

const Base = GObject.registerClass(
class BancadaItem extends Gtk.Box {
    _init(item, art, size) {
        super._init({
            orientation: Gtk.Orientation.VERTICAL,
            spacing: 2,
            css_classes: ['item'],
            accessible_role: Gtk.AccessibleRole.BUTTON,
        });
        this.item = item;
        const frame = new Gtk.CenterBox({
            center_widget: art,
            height_request: size,
            halign: Gtk.Align.CENTER,
            css_classes: ['art'],
        });
        this.label = new Gtk.Label({
            label: item.name,
            justify: Gtk.Justification.CENTER,
            wrap: true,
            wrap_mode: Pango.WrapMode.WORD_CHAR,
            ellipsize: Pango.EllipsizeMode.END,
            lines: 2,
            halign: Gtk.Align.CENTER,
            valign: Gtk.Align.START,
            max_width_chars: 1,
            hexpand: true,
        });
        this.label.halign = Gtk.Align.FILL;
        this.append(frame);
        this.append(this.label);
        this.tooltip_text = item.name;
        this.update_property([Gtk.AccessibleProperty.LABEL], [item.name]);
    }

    get selected() {
        return this.has_css_class('selected');
    }

    set selected(selected) {
        if (selected)
            this.add_css_class('selected');
        else
            this.remove_css_class('selected');
    }
});

export const IconView = GObject.registerClass(
class BancadaIcon extends Base {
    _init(item, size) {
        const overlay = new Gtk.Overlay({child: picture(item, size)});
        if (item.isLink) {
            overlay.add_overlay(new Gtk.Image({
                icon_name: 'emblem-symbolic-link',
                pixel_size: 16,
                halign: Gtk.Align.END,
                valign: Gtk.Align.END,
            }));
        }
        super._init(item, overlay, size);
    }
});

export const StackView = GObject.registerClass(
class BancadaStack extends Base {
    _init(item, size) {
        const overlay = new Gtk.Overlay();
        const small = Math.round(size * 0.82);
        // O primeiro da pilha fica por cima
        const top = item.children.slice(0, 3).reverse();
        overlay.child = new Gtk.Box({width_request: size + 8, height_request: size});
        top.forEach((child, i) => {
            const view = picture(child, small);
            view.add_css_class(`pile-${top.length - 1 - i}`);
            overlay.add_overlay(view);
        });
        const chevron = new Gtk.Image({
            icon_name: 'pan-down-symbolic',
            css_classes: ['chevron'],
            halign: Gtk.Align.CENTER,
            valign: Gtk.Align.CENTER,
        });
        overlay.add_overlay(chevron);
        super._init(item, overlay, size);
        const count = item.children.length;
        this.label.lines = 1;
        this.append(new Gtk.Label({label: `${count}`, css_classes: ['count']}));
        this.tooltip_text = format(ngettext('%s: %d item', '%s: %d items', count), item.name, count);
        this.add_css_class('stack');
    }

    set open(open) {
        if (open)
            this.add_css_class('open');
        else
            this.remove_css_class('open');
        this.update_state([Gtk.AccessibleState.EXPANDED], [open ? 1 : 0]);
    }
});
