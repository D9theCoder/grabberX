"""Reads a page of a site gallery-dl has no extractor for (ADR-42).

gallery-dl loads this file with `-X` and uses it for `page:<address>`. Videos come from the yt-dlp inside gallery-dl.exe.
Without one, the pictures of the page and of the pages after it are taken, each once and in the largest size the page
names. gallery-dl's own `generic:` reader saves every size of a picture as a file of its own, with the site's icons.

A page that gives a downloader too little is read again from what grabberX's browser window saw of it (ADR-43): the option
`saved` names a file with that. The phone runs this file too, inside its own gallery-dl.
"""

import hashlib
import ipaddress
import json
import os
import re
import shutil
import sqlite3
import tempfile
from contextlib import closing
from html.parser import HTMLParser
from urllib.parse import parse_qsl, unquote, urlencode, urljoin, urlsplit

from gallery_dl import config
from gallery_dl.downloader.http import HttpDownloader
from gallery_dl.extractor.common import Extractor, Message
from gallery_dl.extractor.ytdl import YoutubeDLExtractor

PICTURES = {"jpg", "jpeg", "png", "webp", "gif"}
VIDEOS = {"mp4", "webm", "mov", "m4v"}
# Formats the library doesn't show. A page that offers one has the same picture in another format beside it.
OTHER = {"svg", "avif", "ico", "heic", "bmp", "jxl"}

FULL_SIZE = ("data-full", "data-full-src", "data-large", "data-large_image", "data-large-file", "data-orig-file",
             "data-original", "data-zoom-image", "data-zoom", "data-hires", "data-highres")
LAZY = ("data-src", "data-lazy-src", "data-lazy", "data-url", "data-image", "src")
LAZY_SETS = ("srcset", "data-srcset", "data-lazy-srcset")
SMALLEST = 200

FURNITURE = {"header", "footer", "nav", "aside"}
FURNITURE_NAME = re.compile(
    r"(?:^|[^a-z])(?:logo|icon|favicon|avatar|gravatar|sprite|emoji|badge|spacer|pixel|placeholder|loading)s?(?:[^a-z]|$)", re.I)

SIZE_IN_NAME = re.compile(r"[-_](\d{2,4})x\d{2,4}(?=\.\w+$)|-scaled(?=\.\w+$)|@\dx(?=\.\w+$)")
SIZE_IN_PATH = re.compile(r"^(?:[wh][_=-]?(\d{2,4})(?:,.*)?|(\d{2,4})x\d{2,4}|rs:\w+:(\d+):.*|q:\d+)$")
WIDTHS = {"160", "240", "320", "400", "480", "600", "640", "720", "750", "768", "800", "828", "960", "1024", "1080",
          "1200", "1280", "1440", "1536", "1600", "1920", "2048", "2560"}
SIZE_IN_QUERY = {"w", "h", "width", "height", "resize", "fit", "crop", "quality", "q", "auto", "format", "fm", "dpr"}

# A list of pages has a number or a place in its addresses. "The next post" has neither, and would lead through a whole site.
PAGE_QUERY = {"page", "p", "pg", "paged", "pagenum", "page_no", "offset", "start", "after", "cursor", "max_id"}
PAGE_NAME = re.compile(r"(?:^|[-_/])(?:(?:page|pg|p)[-_/]?)?(\d{1,4})(\.\w+)?/?$", re.I)
# A page that is about one video: its pictures are the video's poster, and those of others.
PLAYER_NAME = re.compile(r"(?:^|[-_\s])(?:video-?)?player(?:[-_\s]|$)", re.I)
VIDEO_DATA = re.compile(r"\"@type\"\s*:\s*\"VideoObject\"")
NEXT_WORD = re.compile(r"(?:^|[-_\s])next(?:[-_\s]|$)", re.I)
MAX_PAGES = 100

# One file the library can play. Without ffmpeg, video and sound can't be joined, so only a file that has both will do.
WITH_FFMPEG = "bv*[ext=mp4]+ba[ext=m4a]/bv*[ext=webm]+ba[ext=webm]/b[ext=mp4]/b"
WITHOUT_FFMPEG = "b[ext=mp4]/b"


def _count_the_start(name):
    """
    Since 5 December 2026 gallery-dl refuses a file with "No data received" when all of it came with the first piece, which
    is a small picture from a server that doesn't say how long it is. It leaves the piece it looked at out of its count.
    """
    receive = getattr(HttpDownloader, name, None)
    if receive and not hasattr(receive, "counts_the_start"):
        def counted(self, fp, content, size, start):
            return receive(self, fp, content, size, start) or start

        counted.counts_the_start = True
        setattr(HttpDownloader, name, counted)


_count_the_start("receive")
_count_the_start("_receive_rate")


def extension_of(url):
    name = urlsplit(url).path.rpartition("/")[2]
    return name.rpartition(".")[2].lower() if "." in name else ""


def number(value):
    match = re.match(r"\s*(\d+)", value or "")
    return int(match[1]) if match else 0


def place(url):
    """An address without its page number, and the number: (".../gallery", 3)."""
    parts = urlsplit(url)
    query = parse_qsl(parts.query)
    kept = sorted(pair for pair in query if pair[0].lower() not in PAGE_QUERY)
    asked = [value for key, value in query if key.lower() in PAGE_QUERY]
    path = parts.path.rstrip("/")
    match = PAGE_NAME.search(path)
    if not asked and match:
        return (parts.netloc, path[:match.start()] + (match[2] or ""), kept), number(match[1])
    return (parts.netloc, path, kept), (number(asked[0]) or None) if asked else None


class Picture:
    """One address of a picture. `key` is the same for every size of it."""

    def __init__(self, url, width=0, full=False):
        self.url = url
        parts = urlsplit(url)
        *folders, name = parts.path.split("/")
        sized = SIZE_IN_NAME.search(name)
        sizes = [sized[1]] if sized else []
        kept = []
        for folder in folders:
            match = SIZE_IN_PATH.match(folder)
            if match or folder in WIDTHS:
                sizes.append(next(filter(None, match.groups()), None) if match else folder)
            else:
                kept.append(folder)
        query = parse_qsl(parts.query)
        asked = [value for key, value in query if key.lower() in SIZE_IN_QUERY]
        sizes += [value for key, value in query if key.lower() in ("w", "width")]
        self.key = parts.netloc + "/".join([*kept, SIZE_IN_NAME.sub("", name)])
        if extension_of(url) not in PICTURES:
            # The address says which picture only in its query, as in image.php?id=12.
            self.key += "?" + urlencode(sorted(pair for pair in query if pair[0].lower() not in SIZE_IN_QUERY))
        self.width = width or max(map(number, filter(None, sizes)), default=0)
        self.original = not sizes and not asked and not sized
        self.full = full

    def better_than(self, other):
        return (self.full, self.original, self.width) > (other.full, other.original, other.width)


class Page(HTMLParser):
    """The pictures and videos a page names, in its own order."""

    def __init__(self, url):
        super().__init__(convert_charrefs=True)
        self.url = self.base = url
        self.pictures = {}
        self.videos = {}
        self.cover = None
        self.published = None
        self.title = ""
        self.scripts = []
        self.links = []
        self.player = False
        self._around = []
        self._link = False
        self._sources = []
        self._in = ""

    def read(self, html):
        self.feed(html)
        self.close()
        if not self.pictures:
            # A page drawn by its scripts still tends to carry its pictures' addresses in them.
            found = re.findall(r"https?:\\?/\\?/[^\"'<>\s()]+?\.(?:jpe?g|png|webp|gif)\b", " ".join(self.scripts), re.I)
            for url in found:
                self._add([self._picture(url.replace("\\/", "/").replace("\\u002F", "/"))])
        if not self.pictures and self.cover:
            self._add([self._picture(self.cover)])
        return self

    def after(self, first):
        """The address of the page after this one, in the list that starts at `first`."""
        lists = [(place(first)[0]), (urlsplit(first).netloc, urlsplit(first).path.rstrip("/"), place(first)[0][2])]
        here = place(self.url)[1] or 1
        for url, named in sorted(self.links, key=lambda link: not link[1]):
            where, page = place(url)
            if where in lists and url != self.url and (page == here + 1 or (named and urlsplit(url).query and page != here)):
                return url
        return None

    def _address(self, value):
        value = (value or "").strip()
        if not value or value.startswith(("data:", "blob:", "javascript:", "about:", "#")):
            return None
        try:
            url = urljoin(self.base, value)
            parts = urlsplit(url)
            if parts.scheme not in ("http", "https") or not self._reachable(parts.hostname):
                return None
        except ValueError:
            return None
        if parts.path.endswith("/_next/image"):
            return self._address(dict(parse_qsl(parts.query)).get("url"))
        if "/cdn-cgi/image/" in parts.path:
            return self._address(re.sub(r"^.*?/cdn-cgi/image/[^/]*/", "", url) if "://" in parts.path else
                                 re.sub(r"/cdn-cgi/image/[^/]*/", "/", url))
        return url

    def _reachable(self, host):
        """A page must not make this PC ask the router, or a program on the PC itself, for something."""
        if not host:
            return False
        name = host.strip().strip("[]").rstrip(".").lower()
        if not name:
            return False
        origin = (urlsplit(self.url).hostname or "").strip().strip("[]").rstrip(".").lower()
        if name == origin:
            return True
        try:
            addr = ipaddress.ip_address(name)
            if isinstance(addr, ipaddress.IPv6Address):
                if addr.ipv4_mapped is not None:
                    return addr.ipv4_mapped.is_global
                if addr.sixtofour is not None or addr.teredo is not None:
                    return False
            return addr.is_global
        except ValueError:
            if re.fullmatch(r"(?:0x[0-9a-f]+|\d+)(?:\.(?:0x[0-9a-f]+|\d+)){0,3}", name):
                return False
            return "." in name and not name.endswith((".local", ".localhost", ".internal", ".lan", ".home"))

    def _picture(self, value, width=0, full=False):
        url = self._address(value)
        if url is None or extension_of(url) in OTHER | VIDEOS:
            return None
        if not full and FURNITURE_NAME.search(unquote(urlsplit(url).path.rpartition("/")[2])):
            return None
        return Picture(url, width, full)

    def _set(self, value):
        """`a.jpg 320w, b.jpg 640w` or `a.jpg 1x, b.jpg 2x`. An address can hold commas, but not a space."""
        for url, size, unit in re.findall(r"([^\s,]\S*[^\s,])(?:\s+([\d.]+)([wx]))?\s*(?:,|$)", value or ""):
            yield self._picture(url, int(float(size) * (1 if unit == "w" else 1000)) if size else 0)

    def _add(self, candidates):
        """Keeps the best of one picture's addresses."""
        found = [picture for picture in candidates if picture]
        if not found:
            return
        best = max(found, key=lambda picture: (picture.full, picture.width))
        for picture in found:
            if picture.key == best.key and picture.better_than(best):
                best = picture
        known = self.pictures.get(best.key)
        if known is None or best.better_than(known):
            self.pictures[best.key] = best

    def _furniture(self):
        """In the page's own header or menus. An article's header holds its first picture."""
        around = self._around
        return "nav" in around or "aside" in around or (bool(around) and "article" not in around)

    def handle_starttag(self, tag, attributes):
        attrs = dict(attributes)
        self._in = tag
        self.player = self.player or any(PLAYER_NAME.search(attrs.get(name) or "") for name in ("id", "class"))
        if tag in FURNITURE or tag == "article":
            self._around.append(tag)
        elif tag == "base" and attrs.get("href"):
            self.base = urljoin(self.base, attrs["href"])
        elif tag == "meta":
            self._meta((attrs.get("property") or attrs.get("name") or "").lower(), attrs.get("content"))
        elif tag == "link" and "next" in (attrs.get("rel") or "").split():
            self._next(attrs.get("href"), True)
        elif tag == "a":
            self._link = self._follow(attrs.get("href"))
            words = " ".join(attrs.get(name) or "" for name in ("rel", "class", "aria-label", "title", "id"))
            self._next(attrs.get("href"), NEXT_WORD.search(words) is not None)
        elif tag == "picture":
            self._sources = []
        elif tag in ("source", "video"):
            self.player = self.player or tag == "video"
            video = self._address(attrs.get("src"))
            if video and extension_of(video) in VIDEOS:
                self.videos[video] = True
            self._sources += self._set(attrs.get("srcset") or attrs.get("data-srcset"))
        elif tag == "img":
            self._image(attrs)
        elif tag == "iframe":
            self.player = self.player or "allowfullscreen" in attrs or "fullscreen" in (attrs.get("allow") or "")
        if "url(" in (attrs.get("style") or "") and not self._furniture():
            for url in re.findall(r"url\(\s*[\"']?([^\"')]+)", attrs["style"]):
                self._add([self._picture(url)])

    def handle_endtag(self, tag):
        self._in = ""
        if tag == "a":
            self._link = False
        elif tag == "picture":
            self._sources = []
        elif tag in self._around:
            while self._around.pop() != tag:
                pass

    def handle_data(self, data):
        if self._in == "script":
            self.scripts.append(data)
            self.player = self.player or VIDEO_DATA.search(data) is not None
        elif self._in == "title" and not self.pictures:
            self.title += data

    def _meta(self, name, value):
        if name in ("og:image", "og:image:secure_url", "twitter:image"):
            self.cover = self.cover or value
        elif name in ("article:published_time", "og:published_time"):
            self.published = value
        elif name == "og:type":
            self.player = self.player or (value or "").lower().startswith("video")
        elif name in ("og:video", "og:video:url", "og:video:secure_url"):
            self.player = True
            video = self._address(value)
            if video and extension_of(video) in VIDEOS:
                self.videos[video] = True

    def _next(self, value, named):
        url = self._address(value)
        if url and urlsplit(url).netloc == urlsplit(self.url).netloc and (named or place(url)[1]):
            self.links.append((url.partition("#")[0], named))

    def _follow(self, value):
        """A link straight to a file: the full size of the small picture inside it."""
        url = self._address(value)
        kind = extension_of(url) if url else ""
        if kind in VIDEOS:
            self.videos[url] = True
        elif kind in PICTURES:
            self._add([self._picture(url, full=True)])
        return kind in PICTURES

    def _image(self, attrs):
        if self._link or self._furniture():
            return
        sets = [picture for name in LAZY_SETS for picture in self._set(attrs.get(name))]
        full = [self._picture(attrs.get(name), full=True) for name in FULL_SIZE]
        plain = [self._picture(attrs.get(name)) for name in LAZY]
        found = [picture for picture in [*full, *self._sources, *sets, *plain] if picture]
        shown = max(number(attrs.get("width")), number(attrs.get("height")))
        widest = max([shown, *(picture.width for picture in found)], default=0)
        if 0 < widest < SMALLEST and not any(picture.full or "/wp-content/uploads/" in picture.url for picture in found):
            return
        self._add(found)


class Quiet:
    """Keeps what yt-dlp complains about: a page it can't read is no error while there are pictures to take."""

    def __init__(self):
        self.problem = None

    def debug(self, *_):
        pass

    info = warning = traceback = debug

    def error(self, message, *args):
        self.problem = str(message) % args if args else str(message)


class PageExtractor(Extractor):
    category = "page"
    subcategory = "page"
    directory_fmt = ("{category}",)
    filename_fmt = "{filename}.{extension}"
    archive_fmt = "{archive_key}"
    pattern = r"page:(https?://.+)"
    example = "page:https://www.example.org/gallery"

    def items(self):
        address = self.groups[0]
        self._newest_cookies(address)
        saved = self._saved()
        found = False
        for source, page, post in [(address, address, None)] if saved is None else self._streams(saved):
            for message in self._from_ytdl(source, page, post):
                found = True
                yield message
        if found:
            return

        # "Stop when caught up" is for a list with the newest first. A page can have its new pictures anywhere, so an
        # update ends at a page that has nothing new instead.
        update = str(self.config("skip", True)).startswith(("abort", "terminate", "exit"))
        if update:
            # gallery-dl keeps an option from the command line at the top, over an extractor's own.
            config.set((), "skip", True)

        # "always" where a browser window looks at the page by itself; "first" where the person has to open it, which an
        # update in the background can't wait for.
        hold = saved is None and self.config("videos", True) and not self._problem and self.config("hold")
        hold = hold == "always" or (hold == "first" and not update)

        done = set()
        for page in self._pages(address, saved):
            if hold and page.player:
                raise self.exc.AbortExtraction("A browser has to start the player of this page first")
            hold = False
            files = [file for file in self._files(page) if file[1]["archive_key"] not in done]
            done.update(file["archive_key"] for _, file in files)
            nothing_new = update and self._has_all(files)
            if files:
                yield Message.Directory, "", dict(files[0][1])
            for url, file in files:
                yield Message.Url, url, file
            if nothing_new or not files:
                break
        if not done:
            raise self.exc.AbortExtraction(self._problem or "No photos or videos found on this page")

    def _newest_cookies(self, address):
        """The site's cookies from an open Firefox: its newest are in a file beside the database, which gallery-dl leaves out."""
        if not (profile := self.config("firefox")):
            return
        host = urlsplit(address).hostname or ""
        try:
            with tempfile.TemporaryDirectory(prefix="grabberx-") as folder:
                for name in ("cookies.sqlite", "cookies.sqlite-wal"):
                    if os.path.exists(source := os.path.join(profile, name)):
                        shutil.copyfile(source, os.path.join(folder, name))
                with closing(sqlite3.connect(os.path.join(folder, "cookies.sqlite"))) as database:
                    rows = database.execute(
                        "SELECT name, value, host, path FROM moz_cookies WHERE NOT INSTR(originAttributes, 'userContextId=')"
                        " ORDER BY creationTime").fetchall()
        except (OSError, sqlite3.Error) as exc:
            self.log.warning("Firefox's newest cookies couldn't be read (%s)", type(exc).__name__)
            return
        for name, value, domain, path in rows:
            if host == domain.lstrip(".") or (domain.startswith(".") and host.endswith(domain)):
                self.cookies.set(name, value, domain=domain, path=path)
                self._checked = self._checked or name == "cf_clearance"

    def _saved(self):
        """What the browser window read, with the name and cookies it had there: a check it passed counts for those."""
        if not (path := self.config("saved")):
            return None
        with open(path, encoding="utf-8") as file:
            saved = json.load(file)
        self.session.headers["User-Agent"] = saved["userAgent"]
        self._checked = True
        for cookie in saved["cookies"]:
            self.cookies.set(cookie["name"], cookie["value"], domain=cookie["domain"], path=cookie["path"])
        return saved["pages"]

    def _streams(self, saved):
        """What the players of these pages played: (address, the page or frame it is given to, the page)."""
        for page in saved:
            if look := page.get("look"):
                self.log.info("The browser window looked for a player: %s", look)
            for stream in page["streams"]:
                if isinstance(stream, str):
                    stream = {"url": stream}
                yield stream["url"], stream.get("referer") or page["url"], page

    def _pages(self, address, saved):
        if saved is not None:
            for page in saved:
                yield Page(page["url"]).read(page["seen"] + page["html"])
            return
        first, visited = address, set()
        while address and address not in visited:
            visited.add(address)
            # A page in the middle that fails must not undo what the ones before it gave.
            response = self.request(address, fatal=len(visited) == 1)
            if response.status_code >= 400:
                break
            if "charset" not in response.headers.get("content-type", "").lower():
                response.encoding = "utf-8"
            if len(visited) == 1:
                first = response.url
            page = Page(response.url).read(response.text)
            address = page.after(first)
            if address and len(visited) >= MAX_PAGES:
                self.log.warning("Stopped after %d pages", MAX_PAGES)
                address = None
            if len(visited) == 1 and page.pictures and (page.player or not address):
                # Nothing in a page says for sure that its scripts load more while it is scrolled.
                self.log.info("A browser may see more of this page")
            yield page

    def _files(self, page):
        data = {"post_url": page.url}
        if title := " ".join(page.title.split()):
            data["title"] = title
        if page.published and (date := self.parse_datetime_iso(page.published)):
            data["date"] = date
        data["_http_headers"] = {"Referer": page.url}
        for url in page.videos:
            key = urlsplit(url).netloc + urlsplit(url).path
            yield url, {**data, **self._named(url, key), "extension": extension_of(url)}
        for picture in page.pictures.values():
            # The type of an address without one is read from the file itself; "jpg" lets it past the filter until then.
            kind = extension_of(picture.url)
            url = picture.url
            file = {**data, **self._named(url, picture.key), "extension": kind if kind in PICTURES else "jpg"}
            if not picture.original and "/wp-content/uploads/" in url:
                # WordPress keeps the original beside the sizes it made of it.
                file["_fallback"] = (url,)
                url = SIZE_IN_NAME.sub("", url.partition("?")[0])
            yield url, file

    def _has_all(self, files):
        try:
            with closing(sqlite3.connect(self.config("archive"))) as archive:
                has = "SELECT 1 FROM archive WHERE entry = ?"
                return all(archive.execute(has, (self.category + file["archive_key"],)).fetchone() for _, file in files)
        except (sqlite3.Error, TypeError):
            return False

    _problem = None
    _checked = False

    @staticmethod
    def _named(url, key):
        name = SIZE_IN_NAME.sub("", unquote(urlsplit(url).path.rpartition("/")[2]))
        stem = name.rpartition(".")[0] or name or "file"
        # Pages of one site call their files 1.jpg, 2.jpg… too, so a name alone would hide a new one behind an old one.
        mark = hashlib.sha1(key.encode()).hexdigest()[:8]
        return {"filename": f"{clean(stem)}_{mark}", "archive_key": key}

    def _from_ytdl(self, address, page, post):
        if not self.config("videos", True):
            return
        ffmpeg = self.config("ffmpeg")
        for category in ("ytdl", "ytdl-generic"):
            config.setdefault(("extractor", category), "format", WITH_FFMPEG if ffmpeg else WITHOUT_FFMPEG)
            if ffmpeg:
                config.setdefault(("extractor", category), "raw-options", {"ffmpeg_location": ffmpeg})
        log = Quiet()
        named = False
        try:
            videos = YoutubeDLExtractor.from_url("ytdl:" + address)
            videos.log = log
            # It would load Firefox's cookies as gallery-dl does, without the newest, and go by a name of its own. A check
            # that was passed counts for neither.
            videos.initialize()
            for cookie in self.cookies:
                videos.cookies.set_cookie(cookie)
            if self._checked and not post:
                config.set(("extractor", videos.category), "raw-options", {
                    **(config.get(("extractor", videos.category), "raw-options") or {}),
                    "http_headers": {"User-Agent": self.session.headers["User-Agent"]}})
            if post:
                # A stream the browser window saw: it is given only to its own page, or to the frame that plays it.
                config.set(("extractor", "ytdl-generic"), "raw-options", {
                    **(config.get(("extractor", "ytdl-generic"), "raw-options") or {}),
                    "http_headers": {"Referer": page, "User-Agent": self.session.headers["User-Agent"]}})
            named = videos.ytdl_ie_key != "Generic"
            for kind, url, info in videos:
                if kind is not Message.Url:
                    continue
                extension = info.get("ext")
                if extension not in VIDEOS or info.get("vcodec") == "none":
                    continue
                if post and info.get("is_live"):
                    self.log.warning("A live stream is not saved")
                    continue
                site, video = info.get("extractor_key") or videos.ytdl_ie_key, info.get("id") or "video"
                file = {
                    "filename": f"{clean(info.get('title') or 'video')}-{clean(str(video))}",
                    "extension": extension,
                    # Without a site's own id, yt-dlp names a video after the page's address, which another page can share.
                    "archive_key": f"{site} {video}" if named else f"{urlsplit(address).netloc}{urlsplit(address).path} {video}",
                    "description": info.get("description") or info.get("title") or "",
                    "post_url": post["url"] if post else info.get("webpage_url") or address,
                    "_ytdl_info_dict": info["_ytdl_info_dict"],
                    "_ytdl_instance": info["_ytdl_instance"],
                }
                if post:
                    title = post.get("title") or ""
                    # yt-dlp knows only the stream's own name, which is "master" or "index" for every video of a site.
                    mark = hashlib.sha1(file["archive_key"].encode()).hexdigest()[:8]
                    file["filename"] = f"{clean(title or info.get('title') or 'video')}_{mark}"
                    file["description"] = title
                if info.get("timestamp"):
                    file["date"] = self.parse_timestamp(info["timestamp"])
                yield Message.Directory, "", file
                yield Message.Url, url, file
        except (ImportError, SyntaxError):
            self.log.warning("This gallery-dl has no yt-dlp, so only the page itself is read")
        except self.exc.AbortExtraction as exc:
            problem = log.problem or str(exc)
            if named:
                self._problem = problem
            elif post or "Unsupported URL" not in problem:
                self.log.info("No video could be read here: %s", problem)


def clean(name):
    # The library can't show a name with "%", and a title can be longer than a Windows path may be.
    return " ".join(re.sub(r"[%\\/:*?\"<>|#]+", " ", name).split())[:100].strip(" .") or "file"
