import Gdk from 'gi://Gdk?version=4.0';
import GnomeDesktop from 'gi://GnomeDesktop?version=4.0';

const factory = GnomeDesktop.DesktopThumbnailFactory.new(GnomeDesktop.DesktopThumbnailSize.LARGE);
const queue = [];
let busy = false;

function texture(path) {
    try {
        return path ? Gdk.Texture.new_from_filename(path) : null;
    } catch {
        return null;
    }
}

// Uma miniatura por vez, para não disputar o processador no login
function next() {
    if (busy || queue.length === 0)
        return;
    busy = true;
    const {item, done} = queue.shift();
    const uri = item.file.get_uri();
    const finish = () => {
        busy = false;
        next();
    };
    factory.generate_thumbnail_async(uri, item.type, null, (f, res) => {
        let pixbuf = null;
        try {
            pixbuf = f.generate_thumbnail_finish(res);
        } catch {
            f.create_failed_thumbnail_async(uri, item.modified, null, null);
            finish();
            return;
        }
        f.save_thumbnail_async(pixbuf, uri, item.modified, null, (g, result) => {
            try {
                g.save_thumbnail_finish(result);
                done(texture(g.lookup(uri, item.modified)));
            } catch (e) {
                console.debug(e.message);
            }
            finish();
        });
    });
}

export function load(item, done) {
    if (item.isDir || item.app || item.special)
        return;
    const uri = item.file.get_uri();
    const ready = texture(item.thumbnail ?? factory.lookup(uri, item.modified));
    if (ready) {
        done(ready);
    } else if (factory.can_thumbnail(uri, item.type, item.modified)) {
        queue.push({item, done});
        next();
    }
}
