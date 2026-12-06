#!/usr/bin/env python3
"""Full-screen overlay and chimes for Focus Curtain on Linux (the twin of overlay.ps1).

  -Mode screensaver : dark on every monitor with the chat title, once idle
  -Mode gradient    : the question screen on every monitor, at once
  -Mode sound       : plays -Sound and exits
  -Mode pick        : asks for a picture file, prints its path and exits

The flags have the same names as in overlay.ps1, so the mod calls both alike.
CLAUDE_SS_COLOR is the working screen's colour; CLAUDE_SS_IMAGE is 'default',
'none' or a picture's path. The title is read from CLAUDE_SS_TITLE and the
question from CLAUDE_SS_QUESTION. -TestSeconds and -Snapshot are for testing.

Needs python3 with PyGObject (GTK 3, Pango, Cairo). No network.
Idle time comes from GNOME (Mutter), then the X11 screensaver extension,
then the xprintidle command. With none of them, the working screen never
drops, but the question screen and the sounds still work.
"""
import argparse
import atexit
import ctypes
import json
import math
import os
import shutil
import signal
import subprocess
import sys
import time

HERE = os.path.dirname(os.path.abspath(__file__))
WAITING_PREFIX = "claude-screensaver-waiting-"


def say(text):
    sys.stdout.write(text + "\n")
    sys.stdout.flush()


# ---------------------------------------------------------------- sound / pick

def play_sound(path):
    players = [
        ["paplay", path],
        ["pw-play", path],
        ["aplay", "-q", path],
        ["ffplay", "-nodisp", "-autoexit", "-loglevel", "quiet", path],
        ["mpv", "--no-video", "--really-quiet", path],
        ["play", "-q", path],
    ]
    for argv in players:
        if shutil.which(argv[0]):
            if subprocess.run(argv, stdin=subprocess.DEVNULL).returncode == 0:
                return 0
    sys.stderr.write("No sound player found (paplay, pw-play, aplay, ffplay, mpv or play).\n")
    return 1


def pick_picture():
    title = "Picture for the question screen"
    patterns = ["*.png", "*.jpg", "*.jpeg", "*.bmp", "*.gif"]
    if shutil.which("zenity"):
        argv = ["zenity", "--file-selection", "--title=" + title,
                "--file-filter=Pictures | " + " ".join(patterns)]
    elif shutil.which("kdialog"):
        argv = ["kdialog", "--title", title, "--getopenfilename", os.path.expanduser("~"),
                "Pictures (" + " ".join(patterns) + ")"]
    else:
        import gi
        gi.require_version("Gtk", "3.0")
        from gi.repository import Gtk
        dialog = Gtk.FileChooserDialog(title=title, action=Gtk.FileChooserAction.OPEN)
        dialog.add_buttons("Cancel", Gtk.ResponseType.CANCEL, "Open", Gtk.ResponseType.OK)
        filt = Gtk.FileFilter()
        filt.set_name("Pictures")
        for pattern in patterns:
            filt.add_pattern(pattern)
        dialog.add_filter(filt)
        if dialog.run() == Gtk.ResponseType.OK:
            say(dialog.get_filename())
        dialog.destroy()
        return 0
    result = subprocess.run(argv, stdin=subprocess.DEVNULL, capture_output=True, text=True)
    path = result.stdout.strip()
    if result.returncode == 0 and path:
        say(path)
    return 0


# ----------------------------------------------------------------- idle time

class Idle:
    """Seconds since the last mouse or keyboard input, or None if unknown."""

    def __init__(self):
        self.source = None
        self.read = lambda: None
        self._try_mutter() or self._try_xss() or self._try_xprintidle()

    def _try_mutter(self):
        try:
            from gi.repository import Gio, GLib
            bus = Gio.bus_get_sync(Gio.BusType.SESSION, None)
            proxy = Gio.DBusProxy.new_sync(
                bus, Gio.DBusProxyFlags.DO_NOT_LOAD_PROPERTIES | Gio.DBusProxyFlags.DO_NOT_CONNECT_SIGNALS,
                None, "org.gnome.Mutter.IdleMonitor", "/org/gnome/Mutter/IdleMonitor/Core",
                "org.gnome.Mutter.IdleMonitor", None)

            def read():
                try:
                    reply = proxy.call_sync("GetIdletime", None, Gio.DBusCallFlags.NONE, 250, None)
                    return reply.unpack()[0] / 1000.0
                except Exception:
                    return None

            if read() is None:
                return False
            self.read, self.source = read, "mutter"
            return True
        except Exception:
            return False

    def _try_xss(self):
        # X11 only; on Wayland the extension cannot see input to native windows.
        if os.environ.get("XDG_SESSION_TYPE") == "wayland" or not os.environ.get("DISPLAY"):
            return False
        try:
            xlib = ctypes.CDLL("libX11.so.6")
            xss = ctypes.CDLL("libXss.so.1")

            class Info(ctypes.Structure):
                _fields_ = [("window", ctypes.c_ulong), ("state", ctypes.c_int), ("kind", ctypes.c_int),
                            ("til_or_since", ctypes.c_ulong), ("idle", ctypes.c_ulong),
                            ("event_mask", ctypes.c_ulong)]

            xlib.XOpenDisplay.restype = ctypes.c_void_p
            xlib.XOpenDisplay.argtypes = [ctypes.c_char_p]
            xlib.XDefaultRootWindow.restype = ctypes.c_ulong
            xlib.XDefaultRootWindow.argtypes = [ctypes.c_void_p]
            xss.XScreenSaverAllocInfo.restype = ctypes.POINTER(Info)
            xss.XScreenSaverQueryInfo.argtypes = [ctypes.c_void_p, ctypes.c_ulong, ctypes.POINTER(Info)]
            display = xlib.XOpenDisplay(None)
            if not display:
                return False
            root = xlib.XDefaultRootWindow(display)
            info = xss.XScreenSaverAllocInfo()

            def read():
                if not xss.XScreenSaverQueryInfo(display, root, info):
                    return None
                return info.contents.idle / 1000.0

            if read() is None:
                return False
            self.read, self.source = read, "xss"
            return True
        except Exception:
            return False

    def _try_xprintidle(self):
        if not shutil.which("xprintidle"):
            return False

        def read():
            try:
                out = subprocess.run(["xprintidle"], capture_output=True, text=True, timeout=1).stdout
                return int(out.strip()) / 1000.0
            except Exception:
                return None

        if read() is None:
            return False
        self.read, self.source = read, "xprintidle"
        return True


# ------------------------------------------------------------ chat title / style

def read_title(default, history):
    """The chat's name is saved in its history file, one line each time it changes.
    A name the person or app set wins over a generated one; the last one counts."""
    if not history:
        return default
    named = generated = ""
    try:
        with open(os.path.expanduser(history), "r", encoding="utf-8", errors="replace") as handle:
            for line in handle:
                if line.startswith('{"type":"custom-title"'):
                    named = line
                elif line.startswith('{"type":"ai-title"'):
                    generated = line
        found = ""
        if named:
            found = json.loads(named).get("customTitle", "")
        elif generated:
            found = json.loads(generated).get("aiTitle", "")
        return str(found) if found else default
    except Exception:
        return default


def parse_color(text, fallback=(30 / 255, 30 / 255, 30 / 255)):
    text = (text or "").strip().lstrip("#")
    try:
        if len(text) == 6:
            return tuple(int(text[i:i + 2], 16) / 255 for i in (0, 2, 4))
    except ValueError:
        pass
    return fallback


def is_light(rgb):
    return 0.299 * rgb[0] * 255 + 0.587 * rgb[1] * 255 + 0.114 * rgb[2] * 255 > 140


def ease_out(t):
    left = 1.0 - max(0.0, min(1.0, t))
    return 1.0 - left ** 5


# ------------------------------------------------------------------- the screen

def run_overlay(args):
    import gi
    gi.require_version("Gtk", "3.0")
    gi.require_version("Gdk", "3.0")
    gi.require_version("Pango", "1.0")
    from gi.repository import Gdk, GdkPixbuf, GLib, Gtk, Pango

    # Widgets only: no Cairo, so python3-gi-cairo is not needed.
    gradient = args.Mode == "gradient"
    title = read_title(os.environ.get("CLAUDE_SS_TITLE") or "Claude", os.environ.get("CLAUDE_SS_TRANSCRIPT", ""))
    if os.environ.get("CLAUDE_SS_SHOWTITLE"):
        say("title " + title)
    question = os.environ.get("CLAUDE_SS_QUESTION", "")
    plain = parse_color(os.environ.get("CLAUDE_SS_COLOR"))

    picture = os.environ.get("CLAUDE_SS_IMAGE", "")
    if not picture or picture == "default":
        picture = os.path.join(HERE, "..", "assets", "question-background.png")
    elif picture == "none":
        picture = ""

    # The picture is for the question screen only.
    backdrop = None
    light_picture = False
    if gradient and picture and os.path.isfile(picture):
        try:
            backdrop = GdkPixbuf.Pixbuf.new_from_file(picture)
            tiny = backdrop.scale_simple(8, 8, GdkPixbuf.InterpType.BILINEAR)
            px, step, chans = tiny.get_pixels(), tiny.get_rowstride(), tiny.get_n_channels()
            r = g = b = 0
            for y in range(8):
                for x in range(8):
                    o = y * step + x * chans
                    r, g, b = r + px[o], g + px[o + 1], b + px[o + 2]
            light_picture = is_light((r / 64 / 255, g / 64 / 255, b / 64 / 255))
        except Exception:
            backdrop = None

    # Dark words on a light colour, white on a dark one.
    dark_ink, white_ink = (30 / 255,) * 3, (1.0, 1.0, 1.0)
    ink = dark_ink if is_light(plain) else white_ink
    if gradient and backdrop is not None:
        ink = dark_ink if light_picture else white_ink

    style = Gtk.CssProvider()
    style.load_from_data(
        ("window.focus-curtain { background-color: rgb(%d,%d,%d); }"
         % tuple(round(c * 255) for c in plain)).encode())
    pango_context = Gtk.Label().get_pango_context()

    # ---- text --------------------------------------------------------------
    def font_for(size):
        desc = Pango.FontDescription("Inter, Noto Sans, DejaVu Sans, Sans")
        desc.set_absolute_size(max(8.0, size) * Pango.SCALE)
        return desc

    def new_layout(text, size, width=None):
        layout = Pango.Layout.new(pango_context)
        layout.set_font_description(font_for(size))
        layout.set_text(text, -1)
        layout.set_wrap(Pango.WrapMode.WORD_CHAR)
        if width is not None:
            layout.set_width(int(width * Pango.SCALE))
        return layout

    def measure(text, size, width):
        return float(new_layout(text, size, width).get_pixel_size()[1])

    def make_label(text, size, x, y, w, h, xalign, lines=1, yalign=0.5):
        label = Gtk.Label(label=text)
        attrs = Pango.AttrList()
        attrs.insert(Pango.attr_font_desc_new(font_for(size)))
        attrs.insert(Pango.attr_foreground_new(*(int(c * 65535) for c in ink)))
        label.set_attributes(attrs)
        label.set_size_request(int(w), max(1, int(h)))
        label.set_xalign(xalign)
        label.set_yalign(yalign)
        label.set_ellipsize(Pango.EllipsizeMode.END)
        label.set_line_wrap(True)
        label.set_line_wrap_mode(Pango.WrapMode.WORD_CHAR)
        label.set_lines(max(1, int(lines)))
        return label, x, y

    def fitted(text, size, room, xalign):
        """One line, with smaller type when the words are too wide for it."""
        x, y, w, h = room
        wide = new_layout(text, size).get_pixel_size()[0]
        if wide > w:
            size = max(20.0, size * w / wide)
        return make_label(text, size, x, y, w, h, xalign, 1)

    def whole_lines(room, line):
        return max(0.0, math.floor(room / line) * line)

    def question_labels(area_w, area_h):
        bx, by, bw, bh = area_w * 0.065, area_h * 0.30, area_w * 0.735, area_h * 0.62
        unit = min(area_h / 1080.0, area_w / 1080.0)
        choices, head, detail, another = [], "", "", False
        for raw in question.split("\n"):
            text = raw.strip()
            if not text:
                continue
            if not head:
                head = text
            elif text.startswith("\u2022"):
                if not another:
                    choices.append(text[1:].strip())
            elif choices or another:
                another = True  # Only the first question is shown.
            else:
                detail = text if not detail else detail + "\n" + text

        left, width = bx, bw
        top = by + 70 * unit
        room = bh - 120 * unit
        size, floor = 40 * unit, 26 * unit
        while True:
            line = measure("Ag", size, width)
            head_need = measure(head, size, width)
            detail_need = measure(detail, size, width) + 24 * unit if detail else 0
            choices_need = 36 * unit if choices else 0
            for choice in choices:
                choices_need += min(measure(choice, size, width), line * 2 + 2) + 14 * unit
            if head_need + detail_need + choices_need <= room or size <= floor:
                break
            size = max(floor, size - 2 * unit)

        out = []

        def block(text, y, height, lines):
            out.append(make_label(text, size, left, y, width, height, 0.0, lines, 0.0))

        # The question gives up room first, so the choices stay.
        head_room = max(line * 2, room - choices_need - min(detail_need, line * 2))
        head_h = min(head_need, whole_lines(head_room, line))
        block(head, top, head_h + 1, round(head_h / line))
        y = top + head_h
        if detail:
            y += 24 * unit
            height = min(detail_need - 24 * unit, whole_lines(top + room - y - choices_need, line))
            if height > 0:
                block(detail, y, height + 1, round(height / line))
                y += height
        if choices:
            y += 36 * unit
        for choice in choices:
            height = min(measure(choice, size, width), line * 2 + 2)
            if y + height > by + bh - 20 * unit:
                break
            block(choice, y, height + 1, round(height / line))
            y += height + 14 * unit
        return out

    # ---- windows -----------------------------------------------------------
    state = {"covers": [], "shown_at": 0.0, "dismissed": False,
             "input_at_show": 0.0, "first": True, "slide": []}
    idle = Idle()
    flag_file = None

    def build_cover(index, geometry, screen):
        w, h = geometry.width, geometry.height
        win = Gtk.Window(type=Gtk.WindowType.TOPLEVEL)
        win.get_style_context().add_class("focus-curtain")
        Gtk.StyleContext.add_provider_for_screen(screen, style, Gtk.STYLE_PROVIDER_PRIORITY_APPLICATION)
        win.set_decorated(False)
        win.set_skip_taskbar_hint(True)
        win.set_skip_pager_hint(True)
        win.set_keep_above(True)
        win.set_title("Focus Curtain")
        win.set_opacity(0.0)
        win.add_events(Gdk.EventMask.KEY_PRESS_MASK | Gdk.EventMask.BUTTON_PRESS_MASK
                       | Gdk.EventMask.POINTER_MOTION_MASK)

        def on_input(widget, event):
            if event.type == Gdk.EventType.MOTION_NOTIFY:
                # Without an idle source, motion is the only sign of the person.
                if idle.source is None and time.monotonic() - state["shown_at"] > 0.5:
                    state["dismissed"] = True
            else:
                state["dismissed"] = True
            return True

        win.connect("key-press-event", on_input)
        win.connect("button-press-event", on_input)
        win.connect("motion-notify-event", on_input)

        fixed = Gtk.Fixed()
        win.add(fixed)
        if gradient and backdrop is not None:
            # Fills the screen, cropped at the edges rather than stretched.
            bw, bh = backdrop.get_width(), backdrop.get_height()
            scale = max(w / bw, h / bh)
            sw, sh = max(w, math.ceil(bw * scale)), max(h, math.ceil(bh * scale))
            big = backdrop.scale_simple(sw, sh, GdkPixbuf.InterpType.BILINEAR)
            cropped = big.new_subpixbuf((sw - w) // 2, (sh - h) // 2, w, h)
            fixed.put(Gtk.Image.new_from_pixbuf(cropped), 0, 0)

        title_size = max(24.0, min(w, h) / 11.0)
        if not gradient:
            # Working: the chat title in the middle, and nothing else.
            label, x, y = fitted(title, title_size, (w * 0.05, 0, w * 0.9, h), 0.5)
            fixed.put(label, int(x), int(y))
        else:
            # Waiting: title top left, a question mark top right, the question below.
            line = h * 0.186
            label, x, y = fitted(title, title_size, (w * 0.065, line - title_size, w * 0.735, title_size * 2), 0.0)
            fixed.put(label, int(x), int(y))
            label, x, y = fitted("?", title_size * 1.8, (w * 0.84, line - title_size * 1.8, w * 0.136, title_size * 3.6), 0.5)
            fixed.put(label, int(x), int(y))
            for label, x, y in question_labels(w, h):
                fixed.put(label, int(x), int(y))
                state["slide"].append((fixed, label, int(x), int(y), h))

        win.set_default_size(w, h)
        win.move(geometry.x, geometry.y)
        win.show_all()
        win.fullscreen_on_monitor(screen, index)
        blank = Gdk.Cursor.new_for_display(win.get_display(), Gdk.CursorType.BLANK_CURSOR)
        win.get_window().set_cursor(blank)
        return win

    def slide(age):
        # Only the question moves, and only as it arrives.
        offset = (1.0 - ease_out((age - 0.08) / 0.35)) * 1.0
        for fixed, label, x, y, h in state["slide"]:
            fixed.move(label, x, int(y + offset * h / 60.0))

    def show():
        state["dismissed"] = False
        state["slide"] = []
        display = Gdk.Display.get_default()
        screen = display.get_default_screen()
        # Monitors are read at every show, so one plugged in later is covered too.
        for index in range(display.get_n_monitors()):
            geometry = display.get_monitor(index).get_geometry()
            state["covers"].append(build_cover(index, geometry, screen))
            say("covered monitor%d %dx%d+%d+%d" % (index, geometry.width, geometry.height, geometry.x, geometry.y))
        state["shown_at"] = time.monotonic()
        # Showing a window makes the desktop count a fake input, so the quiet
        # time is measured again once the screen has settled (see step()).
        state["input_at_show"] = None
        if gradient:
            slide(0.0)
        if args.Snapshot and state["covers"]:
            # Works where the display lets a program read its own window (X11).
            def snap():
                window = state["covers"][0].get_window() if state["covers"] else None
                if window is not None:
                    pixbuf = Gdk.pixbuf_get_from_window(window, 0, 0, window.get_width(), window.get_height())
                    if pixbuf is not None:
                        pixbuf.savev(args.Snapshot, "png", [], [])
                return False
            GLib.timeout_add(700, snap)

    def hide():
        for win in state["covers"]:
            win.destroy()
        state["covers"] = []
        state["slide"] = []
        say("hidden")

    # ---- the one flag file that tells other helpers a question is waiting ---
    runtime = os.environ.get("XDG_RUNTIME_DIR") or "/tmp"

    def other_is_waiting():
        try:
            for name in os.listdir(runtime):
                if name.startswith(WAITING_PREFIX):
                    pid = int(name[len(WAITING_PREFIX):])
                    if pid != os.getpid():
                        try:
                            os.kill(pid, 0)
                            return True
                        except ProcessLookupError:
                            pass
                        except PermissionError:
                            return True
        except (OSError, ValueError):
            pass
        return False

    if gradient:
        flag_file = os.path.join(runtime, WAITING_PREFIX + str(os.getpid()))
        try:
            open(flag_file, "w").close()
        except OSError:
            flag_file = None

    def cleanup():
        if flag_file:
            try:
                os.remove(flag_file)
            except OSError:
                pass

    atexit.register(cleanup)

    # ---- the loop ----------------------------------------------------------
    parent = os.getppid()
    started = time.monotonic()
    ticks = {"beat": 0.0}

    def tick():
        try:
            return step()
        except Exception as error:
            # Never leave a curtain on the screen because of a bug.
            sys.stderr.write("overlay error: %r\n" % (error,))
            return stop()

    def step():
        now = time.monotonic()
        seconds = now - started
        if (args.TestSeconds > 0 and seconds >= args.TestSeconds) or os.getppid() != parent:
            if state["covers"]:
                hide()
            Gtk.main_quit()
            return False

        # The mod reads these lines, and stops this process by leaving the read.
        # "p N" is how close the curtain is to dropping, 0 to 100.
        if now - ticks["beat"] >= 0.25:
            ticks["beat"] = now
            value = idle.read()
            waited = 0.0 if value is None else (value if gradient else min(value, seconds))
            percent = 100 if state["covers"] else int(min(100.0, 100.0 * waited / max(1, args.IdleSeconds)))
            say("p %d" % percent)

        if state["covers"]:
            value = idle.read()
            if state["input_at_show"] is None and now - state["shown_at"] >= 0.6 and value is not None:
                state["input_at_show"] = now - value
            base = state["input_at_show"]
            moved = value is not None and base is not None and (now - value) - base > 0.3
            if state["dismissed"] or moved:
                if os.environ.get("CLAUDE_SS_DEBUG"):
                    sys.stderr.write("dismiss dismissed=%s moved=%s idle=%s base=%s now=%s\n" % (state["dismissed"], moved, value, base, now))
                hide()
                return True
            # Fades in; leaving is instant, because the person asked for it.
            age = now - state["shown_at"]
            opacity = ease_out(age / (0.3 if gradient else 0.4))
            if gradient and age < 0.6:
                slide(age)
            for win in state["covers"]:
                if win.get_opacity() < 1.0:
                    win.set_opacity(opacity)
            return True

        at_once = gradient and state["first"]
        value = idle.read()
        due = at_once or (value is not None and value >= args.IdleSeconds and (gradient or seconds >= args.IdleSeconds))
        if not due:
            return True
        # Another session waiting on the person keeps its gradient on top.
        if not gradient and other_is_waiting():
            return True
        state["first"] = False
        show()
        return True

    def stop():
        # The mod ends this helper with a signal; leave at once, windows gone.
        try:
            if state["covers"]:
                hide()
        finally:
            cleanup()
            os._exit(0)

    for sig in (signal.SIGTERM, signal.SIGINT, signal.SIGHUP):
        GLib.unix_signal_add(GLib.PRIORITY_HIGH, sig, stop)
    GLib.timeout_add(15, tick)
    Gtk.main()
    cleanup()
    return 0


def main():
    parser = argparse.ArgumentParser(allow_abbrev=False)
    parser.add_argument("-Mode", default="screensaver", choices=["screensaver", "gradient", "sound", "pick"])
    parser.add_argument("-Sound", default="")
    parser.add_argument("-IdleSeconds", type=int, default=10)
    parser.add_argument("-TestSeconds", type=int, default=0)
    parser.add_argument("-Snapshot", default="")
    args = parser.parse_args()
    if args.Mode == "sound":
        return play_sound(args.Sound)
    if args.Mode == "pick":
        return pick_picture()
    return run_overlay(args)


if __name__ == "__main__":
    sys.exit(main())
