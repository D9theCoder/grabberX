"""Runs gallery-dl inside the app, one run at a time, and says what happens line by line.

gallery-dl is a program for a terminal: it reads its options from sys.argv, writes to stdout and stderr, keeps its
settings in module globals and waits with time.sleep. Each run therefore starts from freshly imported modules, with
streams that go to the app and a sleep that Stop can end.
"""

import ctypes
import json
import logging
import os
import sys
import threading
import time

import grabberx_walk

# Only a site that said "later" makes gallery-dl wait this long.
LONG_WAIT = 20

_real_sleep = time.sleep
_lock = threading.Lock()
_run = None


class _Run:
    def __init__(self, sink):
        self.sink = sink
        self.stopped = threading.Event()
        self.paused = threading.Event()
        self.thread = threading.get_ident()
        self.saved = None


class _Stream:
    """Hands whole lines to the app. Not a terminal, so gallery-dl prints plain paths, as it does for the PC."""

    encoding = "utf-8"
    errors = "replace"

    def __init__(self, sink, kind, hear=None):
        self._sink = sink
        self._kind = kind
        self._hear = hear
        self._rest = ""

    def write(self, text):
        *lines, self._rest = (self._rest + text).split("\n")
        for line in lines:
            if self._hear:
                self._hear(line)
            self._sink.onLine(self._kind, line)
        return len(text)

    def flush(self):
        pass

    def finish(self):
        if self._rest:
            self._sink.onLine(self._kind, self._rest)
            self._rest = ""

    def isatty(self):
        return False


def _sleep(seconds):
    """time.sleep for the run's own thread, ended by Stop: gallery-dl waits up to 15 minutes for a rate limit."""
    run = _run
    if run is None or threading.get_ident() != run.thread:
        return _real_sleep(seconds)
    if seconds >= LONG_WAIT:
        _tell(run.sink, t="wait", seconds=int(seconds))
    if run.stopped.wait(max(0.0, float(seconds))):
        raise KeyboardInterrupt


def _forget():
    """Drops gallery-dl's modules, and with them its settings, so one run leaves nothing for the next."""
    for name in [name for name in sys.modules if name.partition(".")[0] in ("gallery_dl", "yt_dlp", "grabberx_page", "grabberx_tiktok")]:
        del sys.modules[name]
    root = logging.getLogger()
    for handler in list(root.handlers):
        root.removeHandler(handler)


def _tell(sink, **event):
    sink.onLine("event", json.dumps(event))


def _watch(run):
    """Adds what the output doesn't say: which archive entry a file became, and how many requests the site was asked."""
    from gallery_dl import archive, job
    from gallery_dl.extractor import common

    add = archive.DownloadArchive.add

    def noted_add(self, kwdict):
        add(self, kwdict)
        if run.saved is not None:
            key = kwdict.get(self._cache_key) or self.keygen(kwdict)
            _tell(run.sink, t="entry", key=key, path=run.saved)
            run.saved = None

    archive.DownloadArchive.add = noted_add

    initialize = job.DownloadJob.initialize

    def noted_initialize(self, kwdict=None):
        result = initialize(self, kwdict)
        success = self.out.success

        def noted_success(path):
            run.saved = path
            success(path)

        self.out.success = noted_success
        return result

    job.DownloadJob.initialize = noted_initialize

    request = common.Extractor.request

    def counted(self, *args, **kwargs):
        # While the PC downloads from the same site: one limit, so one of them asks at a time.
        while run.paused.is_set():
            _sleep(1)
        response = request(self, *args, **kwargs)
        headers = getattr(response, "headers", None) or {}
        left, reset = headers.get("x-rate-limit-remaining"), headers.get("x-rate-limit-reset")
        try:
            limit = {"left": int(left), "reset": int(reset)} if left and reset else {}
        except ValueError:
            limit = {}
        _tell(run.sink, t="request", **limit)
        if headers.get("Date"):
            run.clock.heard(headers["Date"])
        return response

    common.Extractor.request = counted


def _main(current, argv, cookies, cache_file, walk):
    """One start of gallery-dl, from freshly imported modules. Returns its exit code."""
    _forget()
    sys.argv = ["gallery-dl", "--config-ignore", "-o", "cache.file=" + json.dumps(cache_file), *argv]
    try:
        import gallery_dl
        from gallery_dl import config

        _watch(current)
        if walk is not None:
            try:
                grabberx_walk.watch(walk)
            except (AttributeError, ImportError) as exc:
                # A newer gallery-dl may be built another way. Nothing is told then, so the next update reads further down.
                current.sink.onLine("stderr", "[grabberX][info] This gallery-dl can't be watched: %s" % exc)
        if sys.argv[-1].startswith("page:"):
            import grabberx_page
            from gallery_dl import extractor

            extractor.add_module(grabberx_page)
        if sys.argv[-1].startswith("tt:"):
            import grabberx_tiktok
            from gallery_dl import extractor

            extractor.add_module(grabberx_tiktok)
        # Never on the command line or in a file: an option is echoed in logs, and a file would have to be cleaned up.
        for category, values in cookies.items():
            config.set(("extractor", category), "cookies", values)
        return gallery_dl.main() or 0
    except KeyboardInterrupt:
        return 1
    except grabberx_walk.Lost:
        raise
    except SystemExit as exc:
        return exc.code if isinstance(exc.code, int) else 1
    except BaseException as exc:  # The app has to hear of it whatever it is.
        current.sink.onLine("stderr", "[grabberX][error] %s: %s" % (type(exc).__name__, exc))
        if walk is not None:
            walk.broken = True
        return 1


def _walked(current, argv, cookies, cache_file, walk):
    """A walk down an account's list, from the place it is to go on from, or else from the top."""
    if walk.cursor:
        try:
            code = _main(current, [*walk.options(), *argv], cookies, cache_file, walk)
        except grabberx_walk.Lost:
            code = 1
        if walk.listed or current.stopped.is_set():
            return code
        # The site forgets such places, and some answer an old one with nothing: only posts that were seen prove it right.
        current.sink.onLine("stderr", "[grabberX][info] The place where the last download ended is gone, so the list is read from the top.")
        walk.from_top()
    return _main(current, argv, cookies, cache_file, walk)


def run(argv_json, cookies_json, site_dir, cache_file, sink, ytdlp_dir="", before_json=""):
    """Runs gallery-dl with these arguments. Returns its exit code; -2 when it was stopped.

    A `page:` address is read by grabberx_page.py, the PC's own page reader, with yt-dlp from `ytdlp_dir` for the videos,
    and a `tt:` one by grabberx_tiktok.py. Arguments that begin with an order for grabberx_walk.py have how far it gets told;
    `before_json` is what was told of this very step before it was cut off, and it goes on from there.
    """
    global _run
    with _lock:
        current = _Run(sink)
        order, argv = grabberx_walk.take(json.loads(argv_json))
        current.clock = grabberx_walk.Clock(lambda line: sink.onLine("stderr", line), not order or order["role"] == "news")
        walk = order and grabberx_walk.Walk(order, json.loads(before_json or "null"), lambda facts: _tell(sink, t="walk", facts=facts), current.clock)
        out, err = _Stream(sink, "stdout"), _Stream(sink, "stderr", walk and walk.hear)
        before = sys.argv, sys.stdout, sys.stderr, time.sleep
        _run = current
        sys.stdout, sys.stderr, time.sleep = out, err, _sleep
        own = [path for path in (site_dir, ytdlp_dir) if path]
        sys.path[:] = [*own, *(path for path in sys.path if path not in own)]
        cookies = json.loads(cookies_json)
        code = 1
        try:
            if walk:
                code = _walked(current, argv, cookies, cache_file, walk)
                if not current.stopped.is_set():
                    code = walk.end(code)
            else:
                code = _main(current, argv, cookies, cache_file, None)
        except KeyboardInterrupt:
            pass
        finally:
            _run = None
            current.clock.end()
            sys.argv, sys.stdout, sys.stderr, time.sleep = before
            out.finish()
            err.finish()
            _forget()
        return -2 if current.stopped.is_set() else code


def stop():
    """Ends the run that is going: at once when it waits, else between two steps of what it does."""
    current = _run
    if current is None:
        return False
    current.stopped.set()
    ctypes.pythonapi.PyThreadState_SetAsyncExc(ctypes.c_ulong(current.thread), ctypes.py_object(KeyboardInterrupt))
    return True


def pause(on):
    """Holds back the run's next request, or lets it go on. A file that is coming in finishes."""
    current = _run
    if current is None:
        return False
    (current.paused.set if on else current.paused.clear)()
    return True


def version(site_dir):
    """The version of gallery-dl in a folder, read without running anything of it."""
    path = os.path.join(site_dir, "gallery_dl", "version.py")
    with open(path, encoding="utf-8") as file:
        for line in file:
            if line.startswith("__version__"):
                return line.split("=", 1)[1].strip().strip("\"'")
    return None
