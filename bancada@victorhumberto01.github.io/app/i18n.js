import Gettext from 'gettext';
import GLib from 'gi://GLib';

export const ROOT = GLib.path_get_dirname(GLib.path_get_dirname(
    GLib.filename_from_uri(import.meta.url)[0]));

Gettext.setlocale(Gettext.LocaleCategory.ALL, '');
Gettext.bindtextdomain('bancada', `${ROOT}/locale`);

export const _ = text => Gettext.dgettext('bancada', text);
export const ngettext = (one, many, n) => Gettext.dngettext('bancada', one, many, n);
export const format = (text, ...args) => {
    let i = 0;
    return text.replace(/%[sd]/g, () => args[i++]);
};

// Para buscas: sem acentos nem maiúsculas
export const plain = text => text.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase();
