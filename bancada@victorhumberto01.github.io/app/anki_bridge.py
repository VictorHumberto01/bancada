"""Ponte entre a Bancada e o motor do Anki instalado neste computador.

Uso: anki_bridge.py PASTA_DO_ANKI [PASTA_COM_O_MOTOR]
Recebe um pedido JSON por linha e responde do mesmo jeito; sai quando a entrada fecha.

Os cards vêm de uma cópia privada da coleção. A coleção de verdade só é aberta
por um instante, para gravar uma resposta. Com o Anki aberto isso não é possível:
as respostas esperam em um arquivo e entram quando ele fechar.
"""
import html
import json
import os
import re
import shutil
import sys
import time
from html.parser import HTMLParser
from urllib.parse import unquote

BASE = sys.argv[1]
sys.path.extend(sys.argv[2:3])
# O motor pode escrever avisos; a saída fica só para as respostas
OUT = os.fdopen(os.dup(1), "w", encoding="utf-8")
os.dup2(2, 1)

# A coleção vem primeiro: os outros módulos dependem dela
from anki.collection import Collection  # noqa: E402
from anki.cards import Card  # noqa: E402
from anki.errors import DBError, NotFoundError  # noqa: E402
from anki.scheduler.v3 import CardAnswer  # noqa: E402
from anki.sound import SoundOrVideoTag  # noqa: E402

HOME = os.path.expanduser("~")
CACHE = os.path.join(os.environ.get("XDG_CACHE_HOME") or f"{HOME}/.cache", "bancada", "anki")
WAITING = os.path.join(os.environ.get("XDG_DATA_HOME") or f"{HOME}/.local/share", "bancada", "anki-waiting.json")
RATINGS = {"again": CardAnswer.AGAIN, "hard": CardAnswer.HARD, "good": CardAnswer.GOOD, "easy": CardAnswer.EASY}
FILES = ("collection.anki2", "collection.anki2-wal")

VOID = {"br", "img", "hr", "input", "meta", "link", "wbr", "col", "source"}
HIDDEN = {"script", "style", "button", "canvas", "title", "textarea", "select", "svg", "video", "audio"}
BLOCKS = {"div", "p", "li", "tr", "ul", "ol", "table", "blockquote", "pre", "section", "center",
          "h1", "h2", "h3", "h4", "h5", "h6", "dl", "dt", "dd", "details", "summary"}
STYLES = {"b": "b", "strong": "b", "i": "i", "em": "i", "u": "u", "s": "s", "del": "s", "sub": "sub",
          "sup": "sup", "code": "tt", "tt": "tt", "kbd": "tt", "th": "b", **{f"h{n}": "b" for n in range(1, 7)}}
MASKS = {"cloze": "active", "cloze-inactive": "inactive", "cloze-highlight": "highlight"}
PLAY = re.compile(r"\[anki:play:([qa]):(\d+)\]")
# O widget troca pela cor de destaque do sistema
ACCENT = '<span color="@accent">'


class Blocks(HTMLParser):
    """Separa o HTML de um card em textos com marcação do Pango, imagens e sons."""

    def __init__(self, sounds):
        super().__init__(convert_charrefs=True)
        self.sounds = sounds
        self.blocks = []
        self.text = []
        self.stack = []
        self.masks = []

    def flush(self):
        text = re.sub(r" *\n *", "\n", "".join(self.text))
        text = re.sub(r"\n{3,}", "\n\n", text).strip()
        self.text = []
        if re.sub(r"<[^>]+>", "", text).strip():
            self.blocks.append({"text": text})

    def newline(self):
        if self.text and not self.text[-1].endswith("\n"):
            self.text.append("\n")

    def handle_starttag(self, tag, attrs):
        attrs = {k: v or "" for k, v in attrs}
        classes = attrs.get("class", "").split()
        if "data-shape" in attrs:
            self.mask(classes, attrs)
        hidden = tag in HIDDEN or re.search(r"display\s*:\s*none", attrs.get("style", "")) is not None
        if tag not in VOID:
            style = STYLES.get(tag) or ("cloze" if "cloze" in classes else None)
            frame = attrs.get("id") == "image-occlusion-container"
            self.stack.append((tag, style, hidden, frame))
        if hidden or self.hidden:
            return
        if tag == "br":
            self.text.append("\n")
        elif tag == "hr":
            self.flush()
            self.blocks.append({"answer": True} if attrs.get("id") == "answer" else {"line": True})
        elif tag == "img":
            self.image(attrs.get("src", ""))
        elif tag in BLOCKS:
            self.newline()
            if tag == "li":
                self.text.append("•\u00a0")
        elif tag in ("td", "th"):
            self.text.append("  ")

    def handle_endtag(self, tag):
        if tag not in [frame[0] for frame in self.stack]:
            return
        visible = not self.hidden
        while self.stack.pop()[0] != tag:
            pass
        if visible and tag in BLOCKS:
            self.newline()

    @property
    def hidden(self):
        return any(frame[2] for frame in self.stack)

    def handle_data(self, data):
        if self.hidden:
            return
        at = 0
        for match in PLAY.finditer(data):
            self.write(data[at:match.start()])
            at = match.end()
            tags = self.sounds[match[1]]
            tag = tags[int(match[2])] if int(match[2]) < len(tags) else None
            if isinstance(tag, SoundOrVideoTag):
                self.flush()
                self.blocks.append({"sound": os.path.basename(tag.filename)})
        self.write(data[at:])

    def write(self, data):
        # Delimitadores de fórmula: sem um navegador, elas aparecem como texto
        data = re.sub(r"\\[()\[\]]", "", data)
        data = re.sub(r"[ \t\r\n\f]+", " ", data)
        if not data or data == " " and (not self.text or self.text[-1].endswith(("\n", " "))):
            return
        data = html.escape(data, quote=False)
        # Cada trecho abre e fecha as próprias marcas: HTML malfeito não quebra o texto
        for style in dict.fromkeys(frame[1] for frame in reversed(self.stack) if frame[1]):
            data = f"{ACCENT}<b>{data}</b></span>" if style == "cloze" else f"<{style}>{data}</{style}>"
        self.text.append(data)

    def image(self, src):
        self.flush()
        block = {"image": os.path.basename(unquote(src))}
        if re.match(r"(https?|data):", src) or not block["image"]:
            return
        if any(frame[3] for frame in self.stack):
            block["masks"] = self.masks
        self.blocks.append(block)

    def mask(self, classes, attrs):
        state = next((MASKS[c] for c in classes if c in MASKS), None)
        if state is None or state == "inactive" and attrs.get("data-occludeinactive") != "1":
            return
        number = lambda key: float(attrs.get(f"data-{key}") or 0)
        points = [[float(v) for v in p.split(",")] for p in attrs.get("data-points", "").split()]
        self.masks.append({
            "shape": attrs["data-shape"], "state": state, "x": number("left"), "y": number("top"),
            "w": number("width"), "h": number("height"), "rx": number("rx"), "ry": number("ry"),
            "angle": number("angle"), "points": points, "text": attrs.get("data-text", ""),
        })


def blocks(source, sounds):
    parser = Blocks(sounds)
    parser.feed(source)
    parser.close()
    parser.flush()
    return parser.blocks


def typed(card, source, answer):
    """Campo de digitar a resposta: some na pergunta e vira o texto certo na resposta."""
    def field(match):
        note = card.note()
        return html.escape(html.unescape(re.sub(r"<[^>]+>", "", note[match[1]]))) \
            if answer and match[1] in note else ""
    return re.sub(r"\[\[type:(?:[a-z]+:)*([^\]]+)\]\]", field, source)


def load_waiting():
    try:
        with open(WAITING, encoding="utf-8") as file:
            return json.load(file)
    except (OSError, ValueError):
        return []


def save_waiting(items):
    os.makedirs(os.path.dirname(WAITING), mode=0o700, exist_ok=True)
    if not items:
        if os.path.exists(WAITING):
            os.remove(WAITING)
        return
    with open(f"{WAITING}.new", "w", encoding="utf-8") as file:
        json.dump(items, file)
        file.flush()
        os.fsync(file.fileno())
    os.replace(f"{WAITING}.new", WAITING)


def apply(col, item):
    """Responde um card. Se ele já foi revisado em outro lugar, não faz nada."""
    try:
        card = col.get_card(item["card"])
    except NotFoundError:
        return False
    if card.reps != item["reps"]:
        return False
    states = col._backend.get_scheduling_states(card.id)
    col.sched.answer_card(CardAnswer(
        card_id=card.id, current_state=states.current, new_state=getattr(states, item["rating"]),
        rating=RATINGS[item["rating"]], answered_at_millis=item["at"], milliseconds_taken=item["ms"]))
    return True


class Profile:
    def __init__(self, name):
        self.name = name
        self.folder = os.path.join(BASE, name)
        self.real = os.path.join(self.folder, FILES[0])
        self.cache = os.path.join(CACHE, name)
        self.copy = None
        self.seen = None

    @property
    def stamp(self):
        stamps = []
        for name in FILES:
            try:
                info = os.stat(os.path.join(self.folder, name))
                stamps.append((info.st_mtime_ns, info.st_size))
            except FileNotFoundError:
                stamps.append(None)
        return stamps

    @property
    def waiting(self):
        return [item for item in load_waiting() if item["profile"] == self.name]

    def open(self):
        """Cópia da coleção, refeita sempre que a verdadeira muda."""
        if self.copy and self.seen == self.stamp:
            return self.copy
        self.close()
        os.makedirs(self.cache, mode=0o700)
        for _ in range(5):
            before = self.stamp
            for name, stamp in zip(FILES, before):
                target = os.path.join(self.cache, name)
                if stamp:
                    shutil.copyfile(os.path.join(self.folder, name), target)
                elif os.path.exists(target):
                    os.remove(target)
            if self.stamp == before:
                break
            time.sleep(0.2)
        self.copy = Collection(os.path.join(self.cache, FILES[0]))
        self.seen = before
        for item in self.waiting:
            apply(self.copy, item)
        return self.copy

    def close(self):
        if self.copy:
            self.copy.close()
        self.copy = None
        shutil.rmtree(self.cache, ignore_errors=True)

    def flush(self):
        """Grava as respostas na coleção de verdade; devolve quantas ainda esperam."""
        waiting = self.waiting
        if not waiting:
            return 0
        current = self.seen == self.stamp
        try:
            col = Collection(self.real)
        except DBError:
            return len(waiting)
        try:
            # O próprio Anki decide se já passou tempo bastante desde a última
            col.create_backup(backup_folder=os.path.join(self.folder, "backups"),
                              force=False, wait_for_completion=True)
            for item in waiting:
                apply(col, item)
        finally:
            col.close()
        save_waiting([item for item in load_waiting() if item["profile"] != self.name])
        if current:
            self.seen = self.stamp
        return 0

    def decks(self):
        found = []

        def walk(node, path):
            for child in node.children:
                name = [*path, child.name]
                if child.total_including_children:
                    found.append({"profile": self.name, "id": child.deck_id, "path": name,
                                  "new": child.new_count, "learn": child.learn_count, "review": child.review_count})
                walk(child, name)
        walk(self.open().sched.deck_due_tree(), [])
        return found

    def next(self, deck):
        waiting = self.flush()
        col = self.open()
        if not col.decks.get(deck, default=False):
            return {"missing": True}
        if col.decks.selected() != deck:
            col.decks.set_current(deck)
        queue = col.sched.get_queued_cards(fetch_limit=1)
        result = {
            "counts": [queue.new_count, queue.learning_count, queue.review_count],
            "waiting": waiting, "until": col.sched.day_cutoff,
            "media": os.path.join(self.folder, "collection.media"),
        }
        if queue.cards:
            card = Card(col, backend_card=queue.cards[0].card)
            output = card.render_output()
            sounds = {"q": output.question_av_tags, "a": output.answer_av_tags}
            result["card"] = {
                "id": card.id, "reps": card.reps,
                "front": blocks(typed(card, output.question_text, False), sounds),
                "back": blocks(typed(card, output.answer_text, True), sounds),
                "waits": list(col.sched.describe_next_states(queue.cards[0].states)),
            }
        return result

    def answer(self, deck, card, reps, rating, ms):
        item = {"profile": self.name, "card": card, "reps": reps, "rating": rating,
                "ms": ms, "at": int(time.time() * 1000)}
        if apply(self.open(), item):
            save_waiting([*load_waiting(), item])
        return self.next(deck)


profiles = {}


def profile(name):
    if name not in profiles:
        if os.path.basename(name) != name or not os.path.isfile(os.path.join(BASE, name, FILES[0])):
            raise NotFoundError("profile", None, None, None)
        profiles[name] = Profile(name)
    return profiles[name]


def handle(request):
    command = request.pop("command")
    if command == "decks":
        names = sorted(e.name for e in os.scandir(BASE) if os.path.isfile(os.path.join(e.path, FILES[0])))
        return {"decks": [deck for name in names for deck in profile(name).decks()]}
    target = profile(request.pop("profile"))
    return target.next(**request) if command == "next" else target.answer(**request)


def reply(message):
    OUT.write(json.dumps(message, ensure_ascii=False) + "\n")
    OUT.flush()


reply({"ready": True})
for line in sys.stdin:
    request = json.loads(line)
    number = request.pop("number")
    try:
        reply({"number": number, **handle(request)})
    except Exception as error:  # noqa: BLE001 - o widget mostra a mensagem
        reply({"number": number, "error": f"{type(error).__name__}: {error}"})
for item in profiles.values():
    item.close()
