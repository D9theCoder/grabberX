"""Watches how far gallery-dl gets down an account's list, so the next update can stop, or go on, at the right post (ADR-52).

A walk is asked for with `--grabberx <json>` in front of gallery-dl's own arguments. What it finds out goes to the app as
one "walk" event with everything known so far: after each page of the list, after a file that couldn't be downloaded, and
at the end. The app only keeps it. What it means for the next update is worked out in phone-walk.ts.

  top, low      the newest and the oldest post that was listed
  cursor, seen  a place in the list to go on from, and the last post before it that was dealt with
  missed        posts with a file that couldn't be downloaded
  ended         the list was read to its end, or to the post it was to stop at
  ends          it seems to end at a post, but that may be the site giving up: {at, hour, looks}, see `doubt`
  gone          the one post asked for isn't there any more, or the site doesn't have its files
  day           when it was asked for, in days since 1970
"""

import json
import logging
import re
import time
from email.utils import parsedate_to_datetime

MARK = "--grabberx"
# As many files in a row that fail say something of the connection or the site, and nothing of the posts.
ALL_FAIL = 20
MOST_MISSED = 1000
# Seconds a phone's clock may be off before anyone goes by it, and by which it has to move to be told of again.
CLOCK_OFF = 3600
CLOCK_MOVED = 60
# Seconds before a page that came without posts is asked for once more, and then again.
ASK_AGAIN = (2, 10)
# In so many looks, each so many hours after the last, the list has to end at the same post before that is believed. As
# grabberX's own reader of TikTok's list has it (grabberx_tiktok.py).
SURE_AFTER = 3
HOURS_APART = 20
# What that reader says when it came to the post to stop at, or to an end it believes. Else the list isn't finished.
FINISHED = ("[grabberX][info] The list reached its stop", "[grabberX][info] Every post was looked at")
# The sites whose list can begin in the middle, and what gallery-dl calls those where it can do so by itself.
CONTINUES = ("x", "instagram", "bluesky", "reddit", "fapello")
CURSORS = {"x": "twitter", "instagram": "instagram"}
CATEGORY = {"x": "twitter"}
# Their posts go by a time, which on Bluesky the poster's own device says.
BY_DATE = ("bluesky", "reddit")
# TikTok's word for a post that was removed. Others are for posts behind a sign-in, a country or a check.
NOT_THERE = 10204


# What a site answered in place of a page of its list, for `Walk.ask`: how many posts are on it, or True when it says that
# more follow or isn't a page at all. 0 is the end of the list, if it is to be believed, and None says nothing of the list.

def _x_items(instructions):
    """What an answer of X lists, as (post's number, what it says of the post)."""
    for instruction in instructions:
        for entry in instruction.get("entries") or instruction.get("moduleItems") or ():
            if entry["entryId"].startswith("cursor-"):
                continue
            for item in _inside(entry.get("content"), "items") or (entry,):
                content = _inside(item.get("content") or item.get("item"), "itemContent")
                if isinstance(content, dict) and "tweet_results" in content and "promotedMetadata" not in content:
                    yield (item.get("entryId") or entry["entryId"]).rpartition("-")[2], _inside(content["tweet_results"], "result")


def _x_page(data):
    """The posts X shows, and the numbers of those it only names."""
    timeline = data
    for key in ("data", "user", "result", "timeline", "timeline"):
        timeline = _inside(timeline, key)
    instructions = _inside(timeline, "instructions")
    if instructions is None:
        return True, []
    shown, named = 0, []
    for number, post in _x_items(instructions):
        if _inside(post, "legacy") or _inside(post, "tweet"):
            shown += 1
        else:
            named.append(number)
    if shown:
        # Without an error those are deleted.
        return shown, [number for number in named if data.get("errors") and number.isdigit()]
    # Its last page has nothing but places to go on from, or posts that are gone. gallery-dl ends the list at either.
    return (None if not instructions or data.get("errors") else 0), []


def _instagram_page(text):
    try:
        answer = json.loads(text[max(text.find("{"), 0):])
    except ValueError:
        return True
    if not isinstance(_inside(answer, "data"), dict):
        return True
    for value in answer["data"].values():
        if _inside(value, "user_reposts_timeline") is not None:
            return True
        for found in (value, *(value.values() if isinstance(value, dict) else ())):
            if isinstance(_inside(found, "edges"), list):
                if found["edges"] or _inside(found.get("page_info"), "has_next_page"):
                    return len(found["edges"]) or True
                return None if answer.get("errors") or answer.get("status") == "fail" else 0
    return None


def _bluesky_page(data):
    if not isinstance(_inside(data, "feed"), list):
        return None
    return len(data["feed"]) or (True if data.get("cursor") else None if data.get("error") else 0)


def _reddit_page(data):
    page = _inside(data, "data")
    if not isinstance(_inside(page, "children"), list):
        return True
    return len(page["children"]) or (True if page.get("after") else None if data.get("message") or data.get("reason") else 0)


def _tiktok_page(data):
    if not isinstance(data, dict):
        return None
    if data.get("itemList"):
        return len(data["itemList"])
    if data.get("statusCode") or data.get("status_code") or not ("itemList" in data or "hasMorePrevious" in data):
        return None
    return True if data.get("hasMorePrevious") else 0


def _fapello_page(text):
    # A page is a piece of HTML. A whole document is something else, such as a wall.
    return None if re.search(r"<html|<!doctype", text, re.I) else text.count('<a href="')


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


class Clock:
    """The time by the site's own clock, as the `Date` of its answers has it: a phone's can be days off."""

    # What a log was last told, as long as the app is open.
    told = None

    def __init__(self, say, begins):
        # Writes a line into the log.
        self.say = say
        # Whether a download begins here. The first line in its log is of when it began and the last of when it ended, however
        # often it was cut off in between and the clock set right (`phoneClocksIn` in phone-sync.ts).
        self.begins = begins
        self.behind = 0
        self.has_heard = False

    def now(self):
        return time.time() + self.behind

    def heard(self, date):
        try:
            self.behind = parsedate_to_datetime(date).timestamp() - time.time()
        except (TypeError, ValueError):
            return
        ahead = -int(self.behind) if abs(self.behind) > CLOCK_OFF else 0
        # Said at once, as a download can be stopped.
        is_first = self.begins and not self.has_heard
        self.has_heard = True
        if is_first or Clock.told is None or abs(ahead - Clock.told) > CLOCK_MOVED:
            Clock.told = ahead
            self.tell()

    def tell(self):
        self.say(f"[grabberX][info] This phone's clock is {Clock.told} seconds ahead")

    def end(self):
        """Once more, also after a stop: the PC is sent only the end of a long log."""
        if self.has_heard and Clock.told:
            self.tell()


class Walk:
    def __init__(self, order, before, tell, clock):
        self.site = order["site"]
        self.role = order["role"]
        self.url = order.get("url")
        self.at = order.get("at")
        self.over = set(order.get("over", ()))
        stop = order.get("stop", order.get("to"))
        # Down to here there has to be something, as an earlier download saw it.
        self.limit = None if stop is None else max(int(stop) + order.get("slack", 0), int(order.get("floor", 0)))
        self.ends = order.get("ends")
        self.now = clock.now
        self.say = clock.say
        self.tell = tell
        self.facts = dict(before or {})
        self.facts.pop("ended", None)
        self.facts.pop("ends", None)
        self.facts.pop("failed", None)
        self.facts.setdefault("missed", [])
        # A run that goes on knows a later place than the one it was given.
        place = self.facts if self.facts.get("cursor") else order
        self.cursor = place.get("cursor") if self.site in CONTINUES else None
        self.seen = int(place["seen"]) if self.cursor else None
        # What an earlier walk said, kept while one from the top knows less than it.
        self.old = None
        self.met = set()
        # An earlier download saw posts, so a list without any isn't an account without any.
        self.had = self.role == "rest" or order.get("had", False) or "low" in self.facts
        if not self.facts.get("cursor"):
            # It begins at the top again, and between there and where it was nothing is known.
            self.facts.pop("low", None)
        self.begin()

    def begin(self):
        # The cursor of the page that is being read; None for the first.
        self.page = self.cursor
        self.placed = False
        self.listed = False
        # Not one post, pinned ones included.
        self.is_empty = True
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
        # The page that is asked for didn't come at first.
        self.refused = False
        # The list ended with a page that has no posts, and nothing else says that it was the end.
        self.unsure = False
        # Whoever lists the posts says that nothing is left to look at.
        self.finished = False
        # Whoever lists the posts notes down itself which of them it still has to get.
        self.noted = False
        # The newest post on the first page of its list. It passes over posts it knows to be here without a word.
        self.newest = None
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
        return ["-o", f"extractor.{CURSORS[self.site]}.cursor={json.dumps(self.cursor)}"] if self.cursor and self.site in CURSORS else []

    def place(self, params, key):
        """For the sites where gallery-dl can't: has the first page asked for be that of the place, and notes the others."""
        if self.cursor and not self.placed:
            params[key] = self.cursor
        elif params.get(key):
            self.turned(params[key])
        self.placed = True

    def _say(self):
        if self.old is not None:
            if not any(self.facts.get(key) for key in ("cursor", "ended", "ends")):
                return
            met = self.met.union(entry["url"] for entry in self.facts["missed"])
            self.facts["missed"] += [entry for entry in self.old["missed"] if entry["url"] not in met]
            self.old = None
        self.tell(json.loads(json.dumps(self.facts)))

    def ask(self, get, count, refuse, waits=ASK_AGAIN):
        """
        A page of the list. gallery-dl takes any without posts for the end, also one a site gives when it has enough of being
        asked. So such a page is asked for again, and `refuse` ends the run if the site ever gave no page at all.
        """
        for wait in (*waits, None):
            try:
                answer = get()
            except Exception:
                self.refused = True
                raise
            found = count(answer)
            self.unsure = found == 0
            if found:
                self.refused = False
                return answer
            self.refused = self.refused or found is None
            # A place the site forgot has nothing after it either.
            if wait is None or (self.cursor and not self.listed and not self.refused):
                break
            time.sleep(wait)
        if self.refused:
            refuse("The site gave no posts for a page of its list, so older ones may be missing. The next update tries again.")
        return answer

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
        if self.post.get("type") != "avatar":
            self.is_empty = False
        if is_apart(self.post) or self.is_ahead():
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
        if not self.had:
            # A list that is empty when this goes on later isn't the account's.
            self.had = True
            self._say()

    def is_ahead(self):
        """Dated later than now, and so not where the list has it. An update that went by it would stop above all until then."""
        return self.site in BY_DATE and point_of(self.site, self.post) > self.now()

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
                # It is told by where it stands, as a date can be later than those of the posts above it. Taken for newer than
                # it is, the next update would count on meeting it.
                if self.lowest is not None:
                    at = min(at, self.lowest)
                elif self.is_ahead():
                    at = int(self.now())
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
            # Only what the site says is gone: a post that can't be read now, or that asks for a sign-in, isn't.
            gone = self.gone or not (broken or self.listed or self.failures or self.refused) or 0 < self.lost == self.failures
            bad = broken or self.failures > 0 or gone
            self.facts = {"missed": [{"at": self.at, "url": self.url}] if bad else [], "ended": True, "day": int(self.now() // 86400)}
            if gone:
                self.facts["gone"] = True
            self._say()
            return FILES if bad else 0
        is_short = False
        if self.noted and self.finished:
            if code != 0:
                self.facts["failed"] = True
            if self.newest is not None:
                self.facts["top"] = str(max(self.newest, int(self.facts.get("top", 0))))
                self.facts.setdefault("low", self.facts["top"])
        if not broken:
            self.settle()
            if self.limit is not None:
                is_short = not self.finished and int(self.facts.get("low", self.limit + 1)) > self.limit
            else:
                is_short = not self.finished and self.had and self.is_empty and "low" not in self.facts
            if self.old is not None and "low" not in self.facts:
                # Nothing was learned, so what was known goes on being so.
                self.facts, self.old = self.old, None
            is_unsure = self.limit is None and not self.finished and (self.unsure or self.noted)
            is_doubted = (is_short or is_unsure) and self.doubt()
            if not is_doubted:
                self.facts["ended"] = True
            is_short = is_short and is_doubted
        self._say()
        if broken:
            return code or int(self.ended_early or self.frozen)
        if is_short:
            self.say("[grabberX][error] The site's list ended before the posts that are here already, so some may be missing. The next update looks again.")
            return 1
        return FILES if code else 0

    def doubt(self):
        """
        Notes down where the list ended, and says whether that is to be doubted: a site that gives no more for a while looks
        just like it. Several looks soon after each other can all be in that while. An end that is further up than before counts
        as the same, as an account may let go of its oldest posts all the time. One further down shows that the last wasn't it.
        """
        at, hour = self.facts.get("low", "0"), int(self.now() // 3600)
        # Nothing at all ends above everything.
        ends = self.ends if self.ends and (at == "0" or int(at) >= int(self.ends["at"]) > 0) else None
        # A clock that was ahead once must not hold it back.
        if not ends or not 0 <= hour - ends["hour"] < HOURS_APART:
            ends = {"hour": hour, "looks": (ends["looks"] if ends else 0) + 1}
        ends = self.facts["ends"] = {"at": at, "hour": ends["hour"], "looks": ends["looks"]}
        return ends["looks"] < SURE_AFTER

    def hear(self, line):
        """A line of the run's own output."""
        if line.startswith(FINISHED):
            self.finished = True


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
    from gallery_dl.extractor import bluesky, fapello, instagram, reddit, tiktok, twitter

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
        if extractor.category == CURSORS.get(walk.site) and hasattr(extractor, "_update_cursor"):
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
                if walk.site == "fapello" and walk.role != "post" and self.extractor.subcategory == "post":
                    # The page of one post, which ends nothing but the job for it.
                    walk.excused |= getattr(error, "code", 0)
                    passed_over(self.extractor.url, isinstance(error, exception.NotFoundError))
                elif isinstance(error, exception.NotFoundError) and walk.role == "post":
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
    def passed_over(url, lost=False):
        at = url.rstrip("/").rpartition("/")[2]
        if at.isdigit():
            walk.failed(url, int(at), lost)
        else:
            walk.broken = True

    check = tiktok.TiktokExtractor._check_status_code
    # The post whose page says why it can't be had, which gallery-dl logs as an error.
    checked = []

    def noted_check(self, detail, url, type_of_url):
        if type_of_url != "post":
            return check(self, detail, url, type_of_url)
        checked.append(url)
        try:
            answer = check(self, detail, url, type_of_url)
        finally:
            checked.pop()
        if not answer:
            passed_over(url, detail.get("statusCode") == NOT_THERE)
        return answer

    tiktok.TiktokExtractor._check_status_code = noted_check

    def heard(record):
        if record.levelno < logging.ERROR or checked:
            return
        if record.args and str(record.msg).startswith("%s: Failed to extract post"):
            passed_over(str(record.args[0]))
        else:
            # A page of the list that couldn't be read, which ends it just as quietly.
            walk.broken = walk.ended_early = True

    Heard(("tiktok",), heard)

    if walk.role != "post":
        _watch_pages(walk, bluesky, fapello, instagram, reddit, tiktok, twitter)
        return

    call = twitter.TwitterAPI._call

    def noted_call(self, *args, **named):
        data = call(self, *args, **named)
        # X can answer with an error and no post, which says nothing of whether the post is there.
        walk.refused = walk.refused or bool(_inside(data, "errors"))
        return data

    twitter.TwitterAPI._call = noted_call


def _watch_pages(walk, bluesky, fapello, instagram, reddit, tiktok, twitter):
    """Has each page of the list go through `Walk.ask`."""

    def refusal(extractor):
        def refuse(message):
            raise extractor.exc.AbortExtraction(message)

        return refuse

    x_call = twitter.TwitterAPI._call

    def x_page(self, *args, **named):
        answer = walk.ask(lambda: x_call(self, *args, **named), lambda data: _x_page(data)[0], refusal(self.extractor))
        for number in _x_page(answer)[1]:
            walk.failed(f"https://x.com/i/status/{number}", number)
        return answer

    twitter.TwitterAPI._call = x_page

    instagram_request = instagram.InstagramExtractor.request

    def instagram_page(self, url, *args, **named):
        def get():
            return instagram_request(self, url, *args, **named)

        # Where only lists are asked for.
        return walk.ask(get, lambda answer: _instagram_page(answer.text), refusal(self)) if url.endswith("/graphql/query") else get()

    instagram.InstagramExtractor.request = instagram_page

    bluesky_call = bluesky.BlueskyAPI._call

    def bluesky_page(self, endpoint, params, *args, **named):
        if endpoint != "app.bsky.feed.getAuthorFeed":
            return bluesky_call(self, endpoint, params, *args, **named)
        walk.place(params, "cursor")
        return walk.ask(lambda: bluesky_call(self, endpoint, params, *args, **named), _bluesky_page, refusal(self.extractor))

    bluesky.BlueskyAPI._call = bluesky_page

    reddit_call = reddit.RedditAPI._call

    def reddit_page(self, endpoint, params):
        if endpoint.startswith("/comments/") or endpoint.endswith(("/about.json", "/morechildren")):
            return reddit_call(self, endpoint, params)
        walk.place(params, "after")
        return walk.ask(lambda: reddit_call(self, endpoint, params), _reddit_page, refusal(self.extractor))

    reddit.RedditAPI._call = reddit_page

    tiktok_request = tiktok.TiktokItemListRequest._request_data

    def tiktok_page(self, extractor, *args, **named):
        # Its reader asks again itself when it is told of an error, so only an empty list is asked for again here.
        def get():
            found = tiktok_request(self, extractor, *args, **named)
            if _tiktok_page(found[0]) is None:
                raise extractor.exc.ExtractionError("TikTok gave no list of posts")
            return found

        found = walk.ask(get, lambda found: _tiktok_page(found[0]), refusal(extractor))
        if walk.newest is None:
            walk.newest = max((int(post["id"]) for post in found[0].get("itemList") or ()), default=None)
        return found

    tiktok.TiktokItemListRequest._request_data = tiktok_page

    # TikTok lists what is older than the time it is given, and gallery-dl gives it the phone's: with a clock that is behind,
    # the newest posts would never be listed. The account's page was read by then, so the site's time is known.
    begin = tiktok.TiktokLegacyTimeCursor.__init__

    def from_now(self):
        begin(self)
        self.cursor = max(self.cursor, int(walk.now()) * 1000)

    tiktok.TiktokLegacyTimeCursor.__init__ = from_now

    fapello_request = fapello.FapelloModelExtractor.request

    # Its places are the numbers of the pages, which gallery-dl always counts from 1.
    ahead = int(walk.cursor or 1) - 1 if walk.site == "fapello" else 0

    def fapello_page(self, url, *args, **named):
        base, mark, number = url.rstrip("/").rpartition("/page-")
        if not mark:
            return fapello_request(self, url, *args, **named)
        page = str(int(number) + ahead)
        walk.place({"page": None if number == "1" else page}, "page")
        return walk.ask(lambda: fapello_request(self, f"{base}{mark}{page}/", *args, **named), lambda answer: _fapello_page(answer.text), refusal(self))

    fapello.FapelloModelExtractor.request = fapello_page
