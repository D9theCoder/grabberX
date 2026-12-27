"""Watches how far gallery-dl gets down an account's list, so the next update can stop, or go on, at the right post (ADR-52).

A walk is asked for with `--grabberx <json>` in front of gallery-dl's own arguments. What it finds out goes to the app as
one "walk" event with everything known so far: after each page of the list, after a file that couldn't be downloaded, and
at the end. The app only keeps it. What it means for the next update is worked out in phone-walk.ts.

  top, low      the newest and the oldest post that was listed
  cursor, seen  a place in the list to go on from, and the last post before it that was dealt with
  missed        posts with a file that couldn't be downloaded
  ended         the list was read to its end, or to the post it was to stop at
  gone          the one post asked for isn't there any more, or the site doesn't have its files
  day           when it was asked for, in days since 1970
"""

import json
import logging
import re
import time

MARK = "--grabberx"
# As many files in a row that fail say something of the connection or the site, and nothing of the posts.
ALL_FAIL = 20
MOST_MISSED = 1000
# The sites whose list gallery-dl can begin in the middle, and what it calls them.
CONTINUES = {"x": "twitter", "instagram": "instagram"}
CATEGORY = {"x": "twitter"}


class Lost(BaseException):
    """The place in the list isn't where the last walk was. Not an Exception: gallery-dl would take it for a failed post."""


def take(argv):
    """The order in front of the arguments, or None, and the arguments without it."""
    if argv[:1] != [MARK]:
        return None, argv
    return json.loads(argv[1]), argv[2:]


def _inside(value, key):
    return value.get(key) if isinstance(value, dict) else None


def is_apart(post):
    """Listed out of turn: pinned to the top, or the account's own picture."""
    return bool(post.get("pinned") or post.get("isPinnedItem") or post.get("stickied") or post.get("type") == "avatar")


def point_of(site, post):
    """Where a post stands in the list: the very number `postFilterFlagsFor` in twitter-id.ts compares."""
    if site == "x":
        return int(post.get("retweet_id") or post["tweet_id"])
    if site == "instagram":
        return int(post.get("post_id") or post["media_id"])
    if site in ("bluesky", "reddit"):
        date = post["date"]
        # gallery-dl's dates are in UTC and don't say so.
        return int((date - type(date)(1970, 1, 1)).total_seconds())
    return int(post["id"])


def address_of(site, post):
    """The address of one post, to ask for it again."""
    if site == "x":
        return f"https://x.com/i/status/{post['tweet_id']}"
    if site == "instagram":
        return post["post_url"]
    if site == "tiktok":
        name = _inside(post.get("author"), "uniqueId") or post["user"]
        return f"https://www.tiktok.com/@{name}/video/{post['id']}"
    if site == "bluesky":
        return f"https://bsky.app/profile/{post['author']['did']}/post/{post['post_id']}"
    if site == "reddit":
        return f"https://www.reddit.com/comments/{post['id']}"
    if site == "fapello":
        return f"https://fapello.com/{post['model']}/{post['id']}/"
    if site == "pixiv":
        return f"https://www.pixiv.net/artworks/{post['id']}"
    return None


class Walk:
    def __init__(self, order, before, tell):
        self.site = order["site"]
        self.role = order["role"]
        self.url = order.get("url")
        self.at = order.get("at")
        self.over = set(order.get("over", ()))
        self.tell = tell
        self.facts = dict(before or {})
        self.facts.pop("ended", None)
        self.facts.setdefault("missed", [])
        # A run that goes on knows a later place than the one it was given.
        place = self.facts if self.facts.get("cursor") else order
        self.cursor = place.get("cursor") if self.site in CONTINUES else None
        self.seen = int(place["seen"]) if self.cursor else None
        # What an earlier walk said, kept while one from the top knows less than it.
        self.old = None
        self.met = set()
        self.begin()

    def begin(self):
        # The cursor of the page that is being read; None for the first.
        self.page = self.cursor
        self.listed = False
        self.on_page = False
        # The oldest post this walk itself has met.
        self.lowest = None
        self.broken = False
        self.ended_early = False
        self.gone = False
        # Failed files that the site says it doesn't have.
        self.lost = 0
        self.excused = 0
        self.failures = 0
        self.streak = 0
        self.before_streak = None
        self.frozen = False
        # Whoever lists the posts notes down itself which of them it still has to get.
        self.noted = False
        self.owner = None
        self.post = None
        # The address of the post that is being dealt with, until one of its files fails.
        self.trying = None

    def from_top(self):
        self.cursor = self.seen = None
        if self.facts.get("cursor"):
            self.old, self.facts = self.facts, {"missed": []}
        self.begin()

    def options(self):
        """What makes gallery-dl begin at the place, in front of its other arguments."""
        return ["-o", f"extractor.{CONTINUES[self.site]}.cursor={json.dumps(self.cursor)}"] if self.cursor else []

    def _say(self):
        if self.old is not None:
            if not (self.facts.get("cursor") or self.facts.get("ended")):
                return
            met = self.met.union(entry["url"] for entry in self.facts["missed"])
            self.facts["missed"] += [entry for entry in self.old["missed"] if entry["url"] not in met]
            self.old = None
        self.tell(json.loads(json.dumps(self.facts)))

    # What gallery-dl does, as `watch` below notices it

    def saw(self, job, post):
        if post.get("category") != CATEGORY.get(self.site, self.site):
            return
        self.owner = job
        self.post = {key: post.get(key) for key in (
            "tweet_id", "retweet_id", "post_id", "media_id", "post_url", "id", "date", "author", "user", "model",
            "type", "pinned", "isPinnedItem", "stickied") if key in post}
        self.settle()
        if self.facts["missed"] or self.old:
            try:
                self.trying = address_of(self.site, self.post)
            except (KeyError, TypeError):
                pass
        if is_apart(self.post):
            return
        try:
            at = point_of(self.site, self.post)
        except (KeyError, TypeError, ValueError):
            # Not known where it stands, so nothing may be said of those around it. It is downloaded all the same.
            self.broken = True
            return
        if self.cursor and not self.listed and at < self.seen:
            raise Lost()
        self.listed = self.on_page = True
        self.lowest = at if self.lowest is None else min(at, self.lowest)
        if self.frozen:
            return
        if self.cursor is None or "top" not in self.facts:
            # Going on in the middle, a post newer than the first there was is for the next update.
            self.facts["top"] = str(max(at, int(self.facts.get("top", at))))
        self.facts["low"] = str(min(at, int(self.facts.get("low", at))))

    def settle(self):
        """The post before is done with. When it was missing something, it has everything now."""
        if self.trying and not self.frozen:
            self.met.add(self.trying)
            self.facts["missed"] = [entry for entry in self.facts["missed"] if entry["url"] != self.trying]
        self.trying = None

    def turned(self, cursor):
        """A page is done with, down to its last file, and `cursor` leads to the next."""
        self.settle()
        if cursor and self.page and self.on_page and not (self.frozen or self.broken):
            # The page before the next one: going on there meets posts that were seen, and that shows it is the right place.
            self.facts["cursor"], self.facts["seen"] = self.page, str(self.lowest)
            self._say()
        self.page = cursor
        self.on_page = False

    def got(self):
        self.streak = 0
        self.before_streak = None

    def failed(self, address=None, at=None, lost=False):
        self.failures += 1
        self.lost += lost
        self.trying = None
        if self.frozen or self.noted or self.role == "post":
            return
        if address is None:
            if self.post is None or self.post.get("type") == "avatar":
                return
            try:
                at, address = point_of(self.site, self.post), address_of(self.site, self.post)
            except (KeyError, TypeError, ValueError):
                address = None
            if address is None:
                # It couldn't be asked for again, so nobody may believe that it was dealt with.
                self.broken = True
                return
        if self.streak == 0:
            self.before_streak = json.loads(json.dumps(self.facts))
        self.streak += 1
        missed = self.facts["missed"]
        if self.streak > ALL_FAIL or len(missed) >= MOST_MISSED:
            self.facts = self.before_streak
            self.frozen = True
        elif address not in self.over and all(entry["url"] != address for entry in missed):
            missed.append({"at": str(at), "url": address})
        else:
            return
        self._say()

    def end(self, code):
        """Gives the exit code for the app: FILES when the walk got to its end and only files are missing."""
        other = code & ~(self.excused | 4)
        broken = self.broken or self.frozen or other != 0 or (code & 4 != 0 and self.failures == 0)
        if self.role == "post":
            gone = self.gone or (not broken and not self.listed) or 0 < self.lost == self.failures
            bad = broken or self.failures > 0 or gone
            self.facts = {"missed": [{"at": self.at, "url": self.url}] if bad else [], "ended": True, "day": int(time.time() // 86400)}
            if gone:
                self.facts["gone"] = True
            self._say()
            return FILES if bad else 0
        if not broken:
            self.settle()
            self.facts["ended"] = True
        self._say()
        if broken:
            return code or int(self.ended_early)
        return FILES if code else 0


# The exit code for "everything was looked at, but not every file could be downloaded".
FILES = -4


class Heard(logging.Filter):
    """Hears what gallery-dl only tells the log."""

    def __init__(self, names, hear):
        super().__init__()
        self.hear = hear
        for name in names:
            logger = logging.getLogger(name)
            # Loggers outlast a run.
            for old in [entry for entry in logger.filters if isinstance(entry, Heard)]:
                logger.removeFilter(old)
            logger.addFilter(self)

    def filter(self, record):
        if record.levelno >= logging.WARNING:
            self.hear(record)
        return True


def is_lost(answers):
    """Whether the site said that it doesn't have a file, whichever of its addresses it was asked for."""
    return bool(answers) and all(re.match("'(404|410) ", line) for line in answers)


def watch(walk):
    """Has gallery-dl's own code tell the walk what it does. For freshly imported modules (grabberx_engine.py)."""
    from gallery_dl import exception, job
    from gallery_dl.extractor import tiktok, twitter

    ends = (exception.StopExtraction, exception.TerminateExtraction, exception.RestartExtraction)
    # Children of a post, as a picture's page elsewhere that a Reddit post links to.
    inside = [0]
    # What was said while the last file was asked for.
    answers = []
    Heard(("downloader.http", "downloader.https"), lambda record: answers.append(record.getMessage()))

    _init = job.Job._init

    def noted_init(self):
        result = _init(self)
        wanted = self.pred_post

        def noted_post(url, post):
            if not inside[0]:
                walk.saw(self, post)
            try:
                return wanted(url, post)
            except BaseException:
                # The post to stop at: it isn't dealt with.
                walk.trying = None
                raise

        self.pred_post = noted_post
        extractor = self.extractor
        # grabberX's own reader of TikTok's list (`Missed` in grabberx_tiktok.py).
        walk.noted = walk.noted or hasattr(extractor, "_hand_on")
        if walk.site in CONTINUES and extractor.category == CONTINUES[walk.site] and hasattr(extractor, "_update_cursor"):
            update = extractor._update_cursor

            def noted_cursor(cursor):
                answer = update(cursor)
                # Not the answer: a timeline's own cursor says more than the site's.
                walk.turned(extractor._cursor)
                return answer

            extractor._update_cursor = noted_cursor
        return result

    job.Job._init = noted_init

    dispatch = job.Job.dispatch

    def noted_dispatch(self, messages):
        try:
            return dispatch(self, messages)
        except ends:
            raise
        except Exception as error:
            if not inside[0]:
                if isinstance(error, exception.NotFoundError) and walk.role == "post":
                    walk.gone = True
                else:
                    walk.broken = True
            raise

    job.Job.dispatch = noted_dispatch

    handle_url = job.DownloadJob.handle_url

    def noted_url(self, url, kwdict):
        before, self.status = self.status, 0
        answers.clear()
        try:
            handle_url(self, url, kwdict)
        finally:
            failed, self.status = self.status, self.status | before
        if inside[0]:
            return
        if failed:
            walk.failed(lost=is_lost(answers))
        else:
            walk.got()

    job.DownloadJob.handle_url = noted_url

    handle_queue = job.DownloadJob.handle_queue

    def noted_queue(self, url, kwdict):
        # A list that only names its posts makes a job of each, and those are the walk itself.
        if inside[0] or walk.owner is not self:
            return handle_queue(self, url, kwdict)
        before, self.status = self.status, 0
        inside[0] += 1
        try:
            handle_queue(self, url, kwdict)
        finally:
            inside[0] -= 1
            failed, self.status = self.status, self.status | before
        if failed:
            walk.excused |= failed
            walk.failed()
        else:
            walk.got()

    job.DownloadJob.handle_queue = noted_queue

    if walk.site == "x" and walk.role != "post":
        # `/media` was all photos and then all videos in gallery-dl's versions of November 2026
        # (docs/postmortems/2026-12-27-updates-never-reached-the-videos.md). An update stops among the photos then, and what
        # it saw says nothing of the videos. The phone takes whatever gallery-dl is the newest, so this can come back.
        def apart(ask):
            def noted_ask(self, *args, **kwargs):
                if not walk.ended_early:
                    self.log.warning("This gallery-dl lists photos and videos apart, so the next update looks for what is missing.")
                walk.broken = walk.ended_early = True
                return ask(self, *args, **kwargs)

            return noted_ask

        for name in ("user_media_photos", "user_media_videos"):
            if hasattr(twitter.TwitterAPI, name):
                setattr(twitter.TwitterAPI, name, apart(getattr(twitter.TwitterAPI, name)))

    # Listed, and its page can't be read: gallery-dl passes a TikTok post over then, and ends as if all was well.
    def passed_over(url):
        at = url.rstrip("/").rpartition("/")[2]
        if at.isdigit():
            walk.failed(url, int(at))
        else:
            walk.broken = True

    check = tiktok.TiktokExtractor._check_status_code

    def noted_check(self, detail, url, type_of_url):
        answer = check(self, detail, url, type_of_url)
        if not answer and type_of_url == "post":
            passed_over(url)
        return answer

    tiktok.TiktokExtractor._check_status_code = noted_check

    def heard(record):
        if record.levelno < logging.ERROR:
            return
        if record.args and str(record.msg).startswith("%s: Failed to extract post"):
            passed_over(str(record.args[0]))
        else:
            # A page of the list that couldn't be read, which ends it just as quietly.
            walk.broken = walk.ended_early = True

    Heard(("tiktok",), heard)
