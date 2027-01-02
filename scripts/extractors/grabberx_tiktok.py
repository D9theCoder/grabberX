"""Lists an account's posts page by page, reads TikTok's stories, and tells a story from a post (ADR-47, ADR-51).

gallery-dl loads this file with `-X` and uses it for `tt:<address>`. It asks TikTok for an account's stories in one way
only, and where the answer is an empty list it says so in a warning and ends as if all was well. Here the list is asked
for as TikTok's own pages do too, every answer is written to the log, and stories the profile speaks of but no list holds
are an error.

An account's posts are asked for as gallery-dl asks for them, but the next page only once the posts of the one before are
done, and none that is older than what an update has to look at. gallery-dl reads the whole list before the first post,
and ends as if all was well when a page of it, or a post, couldn't be read. Here a list that breaks off is an error, and a
post that couldn't be read is noted down in the account's archive and tried again by later downloads.

The files themselves come from gallery-dl's own reader. The phone runs this file too.
"""

import contextlib
import itertools
import logging
import os
import sqlite3
import sys
import time
import zlib

from gallery_dl import config, util
from gallery_dl.extractor import tiktok
from gallery_dl.extractor.common import Message

# A story is up for a day. An older post is not looked for among them.
STORY_DAYS = 2
MAX_PAGES = 40
# The option that puts a story in the Stories folder goes by this name (command.ts).
MARK = "gx_story"
LOGIN_COOKIES = ("sessionid", "sessionid_ss", "sid_tt", "sid_guard", "uid_tt", "uid_tt_ss")


def pattern_of(extractor):
    pattern = extractor.pattern
    return "tt:" + (pattern if isinstance(pattern, str) else pattern.pattern)


class Cursor:
    def __init__(self, at):
        self.at = at

    def current_page(self):
        return self.at


class StoryLists:
    """The ways to ask for an account's stories."""

    def _user_page(self, name):
        """The account as its page has it, and what the page says about the visitor."""
        data = self._extract_rehydration_data(f"{self.root}/@{name}", has_keys=["webapp.user-detail"])
        detail = data["webapp.user-detail"]
        if not self._check_status_code(detail, f"{self.root}/@{name}", "profile"):
            raise self.exc.ExtractionError(f"@{name}: the profile can't be read")
        return detail["userInfo"]["user"], data.get("webapp.app-context") or {}

    def _stories_of(self, author, context):
        """Every story of an account by its id, and whether TikTok gave any list at all."""
        whole = {"authorId": author, "loadBackward": "false", "count": "5"}
        visitor = {key: str(value) for key, value in (
            ("region", context.get("region")), ("priority_region", context.get("region")),
            ("device_id", context.get("wid")), ("app_language", context.get("language"))) if value}
        ways = [
            ("list", "story/item_list", whole, False),
            ("batch", "story/batch/item_list", {"authorIds": author, "storyCallScene": "2", **visitor}, False),
            ("list as this visitor", "story/item_list", {**whole, **visitor}, False),
        ]
        if any(cookie.name in LOGIN_COOKIES for cookie in self.cookies):
            ways.append(("list without signing in", "story/item_list", whole, True))

        answered = False
        for way, endpoint, parameters, signed_out in ways:
            kept = [cookie for cookie in self.cookies if signed_out and cookie.name in LOGIN_COOKIES]
            for cookie in kept:
                self.cookies.clear(cookie.domain, cookie.path, cookie.name)
            try:
                items, said = self._ask(endpoint, parameters)
            finally:
                for cookie in kept:
                    self.cookies.set_cookie(cookie)
            self.log.info("Stories, %s: %s", way, said if items is None else f"{len(items)}, {said}")
            if items:
                return items, True
            answered = answered or items is not None
        return {}, answered

    def _ask(self, endpoint, parameters):
        """The posts of a list and what TikTok said, or None for the posts when it gave no list."""
        request = tiktok.TiktokPaginationRequest(endpoint)
        cursor = None if "authorIds" in parameters else Cursor(0)
        items = {}
        said = "no answer"
        for page in range(MAX_PAGES):
            data = None
            for _ in range(2):
                url, _parameters = request._build_api_request_url(cursor, parameters)
                try:
                    data = util.json_loads(self.request(url, headers=tiktok.generate_headers()).text)
                except self.exc.StopExtraction:
                    raise
                except Exception as exc:
                    # An empty body is how TikTok turns a request away.
                    said = f"no list ({exc.__class__.__name__})"
                    data = None
                if isinstance(data, dict):
                    break
                request._regenerate_device_id()
            if not isinstance(data, dict):
                return (items or None), said
            code = data.get("statusCode", data.get("status_code", 0))
            said = f"status {code}"
            if code and not items and not data.get("itemList"):
                return None, said
            lists = [data] if cursor else [entry for entry in data.get("batchStoryItemLists") or () if isinstance(entry, dict)]
            found = {str(item["id"]): item for entry in lists for item in entry.get("itemList") or () if item.get("id")}
            new = [key for key in found if key not in items]
            items.update(found)
            after = data.get("MaxCursor") or data.get("maxCursor") or data.get("cursor")
            if not cursor or not new or not data.get("HasMoreAfter") or not after or int(after) == cursor.at:
                break
            cursor.at = int(after)
        return items, said


def says_stories(user):
    """Whether the profile shows the ring of someone who has a story up."""
    for key, value in user.items():
        if key.lower().replace("_", "") == "userstorystatus":
            try:
                return int(value) > 0
            except (TypeError, ValueError):
                return False
    return False


class GrabberxStoriesExtractor(StoryLists, tiktok.TiktokStoriesExtractor):
    subcategory = "stories"
    pattern = pattern_of(tiktok.TiktokStoriesExtractor)
    example = "tt:https://www.tiktok.com/@USER/stories"

    def posts(self):
        name = self.groups[0]
        try:
            user, context = self._user_page(name)
            items, answered = self._stories_of(str(user["id"]), context)
        except (AttributeError, TypeError) as exc:
            # A newer gallery-dl may ask in another way. Its own is then the one that works.
            self.log.info("Asking for the stories as gallery-dl does (%s)", exc)
            return super().posts()
        if items:
            return {f"{self.root}/@{name}/video/{key}": item for key, item in items.items()}
        if not answered:
            self.log.error("@%s: TikTok didn't give the list of stories", name)
        elif says_stories(user):
            self.log.error("@%s: the profile shows stories, but TikTok listed none of them", name)
        else:
            self.log.info("@%s has no stories up right now", name)
        return {}


class GrabberxPostExtractor(StoryLists, tiktok.TiktokPostExtractor):
    subcategory = "post"
    pattern = pattern_of(tiktok.TiktokPostExtractor)
    example = "tt:https://www.tiktok.com/@USER/video/1234567890"

    def items(self):
        for message in super().items():
            if message[0] == Message.Directory:
                post = message[-1]
                try:
                    post[MARK] = "story_" if self._is_story(post) else ""
                except self.exc.StopExtraction:
                    raise
                except Exception as exc:
                    self.log.info("Couldn't tell whether this is a story (%s)", exc)
            yield message

    def _is_story(self, post):
        if any(post.get(key) for key in ("isStory", "is_story", "isTiktokStory", "is_tiktok_story")):
            return True
        if int(post["createTime"]) < time.time() - STORY_DAYS * 86400:
            return False
        author = post.get("author") or {}
        user, context = {"id": author.get("id")}, {}
        if not user["id"]:
            return False
        items, _ = self._stories_of(str(user["id"]), context)
        return str(post["id"]) in items


# On a post that `Listing` chose, so the download's own filter doesn't end the run at it (postFilterFlagsFor in twitter-id.ts).
CHOSEN = "gx_chosen"
# "tiktokmissed_<post>_<images or videos>_<tries>_<when>_<signed in>": beside gallery-dl's own entries, so it goes wherever
# the account's archive goes. `missedPostEntries` in post-info.ts writes the same. The photos and the videos of an account are often two downloads, and
# one that takes videos only can't say that a post's photos are here.
MISSED = "tiktokmissed_"
KINDS = ("images", "videos")
DAY = 86400
# How long a post is left alone after so many tries. The last one holds from then on, so none is ever given up.
WAITS = (0, 0, DAY, 3 * DAY, 7 * DAY, 7 * DAY, 7 * DAY, 7 * DAY, 7 * DAY, 30 * DAY)
# What one download tries again. One that leaves out more than that has to fail, so that the next reads the list again.
MAX_AGAIN = 10
# After so many posts in a row without an answer it is TikTok that gives nothing, not the posts.
MAX_IN_VAIN = 3
MAX_IN_A_ROW = 5
# Where a list ended that should have gone on (`Ends`). Some do end there, as the post an update stops at can be deleted and a
# profile counts posts that nobody is shown, and a download mustn't fail for that forever. So the end is believed after so
# many looks that far apart, with none that got further.
END = "tiktokend_"
LOOKS = 3
APART = 20 * 3600
# What a download asks for (`Ends`): everything, in one process. And how one of the newest few or of some dates ends.
ALL = "all.0.1"
SOME = ".some"
# No time in milliseconds is smaller, and no other kind of cursor is that big.
MILLISECONDS = 1_000_000_000_000


class Missed:
    """The posts of an account that couldn't be read or downloaded, in its archive."""

    def __init__(self, path, takes):
        self.path = path
        self.kinds = (takes,) if takes in KINDS else KINDS

    def _open(self):
        return sqlite3.connect(self.path, timeout=60, isolation_level=None)

    def read(self):
        """
        Each post with how often it was tried, when last, and whether someone was signed in then. And which of them are noted
        for every kind this download takes: one that only the photos' download noted may have a video nobody looked for.
        """
        posts, found = {}, set()
        if not os.path.exists(self.path):
            return posts, found
        base = self._open()
        try:
            rows = base.execute("SELECT entry FROM archive WHERE entry >= ? AND entry < ?", (MISSED, MISSED[:-1] + "`")).fetchall()
        except sqlite3.OperationalError as exc:
            if "no such table" not in str(exc):
                raise
            return posts, found
        finally:
            base.close()
        for (entry,) in rows:
            parts = entry[len(MISSED):].split("_")
            kind = parts.pop(1) if len(parts) == 5 else None
            if kind not in self.kinds or not all(part.isdigit() for part in parts):
                continue
            post, tries, when, signed = map(int, parts)
            # A phone and a PC can each have a word on one post: the later one.
            if post not in posts or (when, tries) > (posts[post][1], posts[post][0]):
                posts[post] = (tries, when, signed)
            found.add((post, kind))
        return posts, {post for post in posts if all((post, kind) in found for kind in self.kinds)}

    def write(self, posts):
        """What is known of these posts now. None: nothing is missing."""
        # Where nothing was ever saved there may be no archive yet.
        if not posts or (not os.path.exists(self.path) and not any(posts.values())):
            return
        base = self._open()
        try:
            base.execute("CREATE TABLE IF NOT EXISTS archive (entry TEXT PRIMARY KEY) WITHOUT ROWID")
            base.execute("BEGIN IMMEDIATE")
            for (post, state), kind in itertools.product(posts.items(), self.kinds):
                base.execute("DELETE FROM archive WHERE entry >= ? AND entry < ?", (f"{MISSED}{post}_{kind}_", f"{MISSED}{post}_{kind}`"))
                if state:
                    base.execute("INSERT OR IGNORE INTO archive (entry) VALUES (?)", (MISSED + "_".join(map(str, (post, kind, *state))),))
            base.execute("COMMIT")
        finally:
            base.close()


class Ends:
    """
    Which ends of an account's list aren't believed yet, in its archive, for each kind of download by itself: one that takes
    photos only knows nothing of the videos further down. `asks` is what this one takes.

      tiktokend_<asks>_<end>_<looks>_<when>   the list ended below a post of that time, or with 0 before any
      tiktokend_<asks>_seen_<low>_<newest>    every post from that time up to that post was seen to
      tiktokend_<asks>_moves_0_<when>         an end was believed before, and the list has another one now
      tiktokend_<asks>_sure_0_<when>          this kind has no doubts, where others have
    """

    def __init__(self, path, asks):
        self.path = path
        self.asks = asks
        # The one end that is looked at, as (its time, looks, when).
        self.own = None
        self.seen = None
        self.moves = self.sure = False
        # Of other kinds of download: the ends they don't believe, and those they do.
        self.others, self.settled = set(), set()
        # The newest posts that those saw to.
        self.others_seen = []
        self.found = False

    def read(self):
        if not os.path.exists(self.path):
            return
        base = sqlite3.connect(self.path, timeout=60, isolation_level=None)
        try:
            rows = base.execute("SELECT entry FROM archive WHERE entry >= ? AND entry < ?", (END, END[:-1] + "`")).fetchall()
        except sqlite3.OperationalError as exc:
            if "no such table" not in str(exc):
                raise
            return
        finally:
            base.close()
        for (entry,) in rows:
            asks, end, *numbers = entry[len(END):].split("_") + [""]
            if len(numbers) != 3 or not all(part.isdigit() for part in numbers[:2]) or not (end in ("seen", "moves", "sure") or end.isdigit()):
                continue
            first, second = map(int, numbers[:2])
            self.found = True
            if not end.isdigit():
                if end == "seen" and asks != self.asks:
                    self.others_seen.append(second)
                if asks == self.asks:
                    setattr(self, end, (first, second) if end == "seen" else True)
            elif asks == self.asks:
                self.own = max(self.own or (0, 0, 0), (int(end), first, second), key=lambda own: own[2])
            elif first >= LOOKS:
                self.settled.add(int(end))
            elif not asks.endswith(SOME):
                self.others.add(int(end))

    def open(self):
        """The ends that aren't believed. Where this kind of download has no word on any, those of the others."""
        if self.own:
            return {self.own[0]} if self.own[1] < LOOKS else set()
        return set() if self.sure else self.others

    def is_time(self):
        """Whether the last look is long enough ago."""
        return not self.own or not 0 <= time.time() - self.own[2] < APART

    def settle(self):
        """No doubt is left."""
        self.own, self.moves, self.sure = None, False, bool(self.others) and self.asks != ALL

    def look(self, end):
        """
        The list ended there. Tells whether that is believed: when it never got further down in so many looks. The end can
        move up meanwhile, in an account that deletes its oldest posts.
        """
        now = int(time.time())
        at, looks, when = self.own or (None, 0, 0)
        if end in self.settled or (looks >= LOOKS and end == at):
            self.own = end, LOOKS, now
        elif looks >= LOOKS:
            # Another end than the one that was believed is a new doubt. But such an account does that, so it is no failure.
            self.own, self.moves = (end, 1, now), True
        elif not looks or (end and (not at or end < at)):
            self.own = end, 1, now
        elif self.is_time():
            self.own = (at, looks + 1, now) if looks + 1 < LOOKS else (end, LOOKS, now)
        return self.own[1] >= LOOKS

    def write(self):
        rows = ["_".join(map(str, self.own))] if self.own else []
        rows += [f"seen_{self.seen[0]}_{self.seen[1]}"] if self.own and self.seen and self.seen[0] else []
        rows += [f"{mark}_0_{int(time.time())}" for mark in ("moves", "sure") if getattr(self, mark)]
        rows = [f"{END}{self.asks}_{row}" for row in rows]
        if not rows and not self.found:
            return
        base = sqlite3.connect(self.path, timeout=60, isolation_level=None)
        try:
            base.execute("CREATE TABLE IF NOT EXISTS archive (entry TEXT PRIMARY KEY) WITHOUT ROWID")
            base.execute("BEGIN IMMEDIATE")
            # When all there is was seen to its end, the others' doubts are settled too.
            whose = "" if self.asks == ALL and not self.own else f"{self.asks}_"
            base.execute("DELETE FROM archive WHERE entry >= ? AND entry < ?", (END + whose, (END + whose)[:-1] + "`"))
            base.executemany("INSERT OR IGNORE INTO archive (entry) VALUES (?)", [(row,) for row in rows])
            base.execute("COMMIT")
        finally:
            base.close()


class Errors(logging.Filter):
    """Tells the listing that something went wrong with the post that is being downloaded."""

    # What gallery-dl says of a post it can't read, and of a file no address worked for.
    LOGGERS = ("tiktok", "download")

    def __init__(self, noted):
        super().__init__()
        self.noted = noted
        for name in self.LOGGERS:
            logging.getLogger(name).addFilter(self)

    def filter(self, record):
        if record.levelno >= logging.ERROR:
            self.noted()
        return True

    def close(self):
        for name in self.LOGGERS:
            logging.getLogger(name).removeFilter(self)


class GrabberxPostsExtractor(tiktok.TiktokPostsExtractor):
    """An account's posts, newest first. The options are in `tiktokStep` (command.ts)."""
    subcategory = "posts"
    pattern = pattern_of(tiktok.TiktokPostsExtractor)
    example = "tt:https://www.tiktok.com/@USER/posts"

    def _init(self):
        super()._init()
        since = self.config("gx-since")
        # 0 comes from a download that wasn't sure of the list's end.
        self.given = self.since = int(since) if since and int(since) else None
        # Several processes at once take a share of the posts each, by the post's number, so what one of them sees of the
        # list changes nothing for the others.
        share, _, shares = str(self.config("gx-share") or "0/1").partition("/")
        self.share, self.shares = int(share), int(shares)
        self.archive = self.config("archive")
        self.missed = Missed(self.archive, self.config("gx-takes")) if self.archive and self.config("gx-notes", True) else None
        sizes = [str(config.interpolate(("downloader",), f"filesize-{side}") or "") for side in ("min", "max")]
        asks = "-".join([self.config("gx-takes") or "all", *(sizes if any(sizes) else [])]).replace("_", "")
        self.ends = Ends(self.archive, f"{asks}.{self.share}.{self.shares}" + ("" if self.config("gx-again", True) else SOME)) if self.archive else None
        # The ends that an earlier download wasn't sure of. This one goes down to them, through posts that are here.
        self.unsure = set()
        self.looks = self.through = False
        self.signed = int(any(cookie.name in LOGIN_COOKIES for cookie in self.cookies))
        self.known, self.wholly = {}, set()
        self.outcome = {}
        self.at = None
        self.failed = False
        self.errors = None
        self.newest = None
        # TikTok answered that it doesn't give the post, which asking again at once won't change.
        self.refused = False
        self.in_a_row = 0
        self.unanswered = 0
        self.ended = False
        # A post at or below the point to stop at was listed.
        self.stopped = False
        # The list came to its own end, and its last page had no posts.
        self.at_end = False
        self.empty = False
        self.listed = set()
        self.oldest = 0

    def request(self, url, *args, **kwargs):
        response = super().request(url, *args, **kwargs)
        if "/item_list" in url:
            self._check_list(response.text)
        return response

    def _check_list(self, answer):
        """gallery-dl takes a list that TikTok refuses in proper words for the end of it."""
        try:
            data = util.json_loads(answer)
        except ValueError:
            # An empty body, which gallery-dl notices itself.
            return
        data = data if isinstance(data, dict) else {}
        self.empty = not data.get("itemList")
        code = data.get("statusCode") or data.get("status_code") or 0
        if data.get("itemList") or (not code and any(key in data for key in ("itemList", "hasMorePrevious", "hasMore"))):
            return
        if self._count() != 0:
            raise ValueError(f"TikTok refused the list, status {code}")

    def _count(self):
        """How many posts the profile speaks of, or None."""
        try:
            return self._extract_video_count_from_user_detail(self.rehydration_data_cache[f"{self.root}/@{self.groups[0]}"])
        except Exception:
            return None

    def _check_status_code(self, detail, url, kind):
        given = super()._check_status_code(detail, url, kind)
        self.refused = self.refused or not given
        return given

    def items(self):
        self.errors = Errors(self._note)
        for message in super().items():
            if message[0] == Message.Directory:
                message[-1][CHOSEN] = True
            yield message

    def _note(self):
        self.failed = True

    def posts(self):
        if self.missed:
            # A download that can't see what is missing must not go on as if nothing was.
            self.known, self.wholly = self.missed.read()
        self._plan()
        name = self.groups[0]
        pages = self._pages(name)
        try:
            first = next(pages, None)
        except (AttributeError, TypeError) as exc:
            # A newer gallery-dl may list in another way. Its own is then the one that works.
            self.log.info("Listing the posts as gallery-dl does (%s)", exc)
            first, pages = None, self._listed_by_gallery_dl()
        return self._chosen(name, itertools.chain([first] if first else (), pages))

    def _listed_by_gallery_dl(self):
        """All posts as one page. gallery-dl says when it couldn't read some of the list, and gives what it has."""
        self.failed = False
        listed = tiktok.TiktokPostsExtractor.posts(self)
        listed = listed if isinstance(listed, dict) else dict.fromkeys(listed)
        broke, self.failed = self.failed, False
        page = [(url.rpartition("/")[2], item or {}, url) for url, item in listed.items()]
        self._vouch(key for key, _, _ in page)
        yield page
        if broke:
            raise self.exc.ExtractionError("The list of posts couldn't be read to its end")
        self.at_end = True

    def _vouch(self, found):
        """How far up a download that ends well can say nothing is missing. An empty list says nothing new."""
        self.newest = max(map(int, found), default=self.given or 0)

    def _chosen(self, name, pages):
        tried = set()
        # Where only some of the account is asked for, what is missing elsewhere isn't.
        again = self.config("gx-again", True)
        if again:
            yield from self._try_again(name, tried)
        for key, item, url in self._in_order(pages):
            post = int(key)
            if post in tried or not self._is_mine(post) or not self._is_wanted(post, item):
                continue
            # What was left out before had its own turn. Here it would keep the posts under it waiting.
            if again and post in self.wholly:
                continue
            tried.add(post)
            yield from self._hand_on(post, url)
            if self.in_a_row >= MAX_IN_A_ROW:
                raise self.exc.ExtractionError(f"{self.in_a_row} posts in a row gave no answer. The next download goes on from here")
        if self.unanswered > MAX_AGAIN:
            raise self.exc.ExtractionError(f"More than {MAX_AGAIN} posts gave no answer. The next download looks for them again")
        self.ended = self._is_whole()

    def _plan(self):
        """
        How far down an update looks where an earlier download wasn't sure that the list ended there. Such a look costs the
        whole list, so there is one a day. In between the update stops where nothing is missing above that end.
        """
        ends = self.ends
        if ends is None:
            return
        ends.read()
        ends_early = str(self.config("skip")).partition(":")[0] in ("abort", "terminate")
        # "Download" without either is a wish for all there is.
        if not self.config("gx-again", True) or (self.config("gx-since") is None and not ends_early):
            return
        self.unsure = {end for end in ends.open() if self.since is None or 0 < end < self.since >> 32}
        if not self.unsure:
            return
        # "Stop when caught up" would never get to that end.
        self.through = self.since is None
        if not self.config("download", True):
            # "Check for updates" keeps no notes, so a look would be made again at each one. It only has to say what is new.
            self.since = self.since or (ends.seen[1] if ends.seen else min(ends.others_seen, default=None))
        elif self.missed and ends.is_time():
            self.looks = True
        elif self.since is None and ends.seen:
            self.since = ends.seen[1]

    def _is_wanted(self, post, item):
        if not self.looks:
            return self._is_new(post, item)
        at = int(item.get("createTime") or 0)
        if self.ends.seen and at > self.ends.seen[0] and not self._is_new(post, item, self.ends.seen[1]):
            return False
        return self.since is None or at <= max(self.unsure) or self._is_new(post, item)

    def _is_whole(self):
        """
        Whether the list was seen as far as it had to be. TikTok can also break it off by saying, without any error, that
        there is nothing more, and gallery-dl believes that.
        """
        ends = self.ends
        if ends is None:
            return True
        newest = self.newest or 0
        # What was seen to before and now, if there is nothing between the two.
        joins = ends.seen and self.oldest and self.oldest <= max(ends.seen[1] >> 32, ends.seen[0])
        low = min(self.oldest, ends.seen[0]) if joins else self.oldest
        if self.stopped or not self.at_end:
            if joins:
                # Its last page can go further down than it looked.
                ends.seen = ends.seen[0], max(newest, ends.seen[1])
            if ends.own and ends.own[1] < LOOKS and self.since is not None and 0 < ends.own[0] <= self.since >> 32:
                # That end is further down than this one looked.
                self.newest = 0
            else:
                ends.settle()
            self._remember()
            return True
        count = self._count()
        # A profile that says it has no posts says nothing where there were some.
        enough = count is not None and len(self.listed) >= count and (count or self.given is None)
        if enough or (count is None and not self.empty and self.given is None):
            ends.settle()
            self._remember()
            return True
        told = f"The list ended after {len(self.listed)} posts" + (f" of {count}" if count else "")
        if ends.look(self.oldest):
            self.log.info("%s, as on the days before", told)
            self._remember()
            return True
        # Nobody may take it from here that nothing is missing.
        self.newest = 0 if self.looks or self.given is None else self.given
        fails = not ends.moves and (self.empty or (self.given and not self.looks))
        ends.seen = (low, max(newest, ends.seen[1] if joins else 0)) if self.looks or not fails else None
        self._remember()
        self.log.info("%s. Later downloads look for the rest", told)
        if fails and self.missed:
            # Without the numbers: a 403 or a 429 in an error is read as the site's answer (parse-line.ts).
            raise self.exc.ExtractionError("The list of posts may have ended too soon. Later downloads look for the rest")
        # A page with posts that says it is the last one: more likely the profile counts some that nobody is shown.
        return True

    def _remember(self):
        if self.missed:
            self.ends.write()

    def _try_again(self, name, tried):
        due = [post for post in self.known if self._is_mine(post) and self._is_due(post) and post not in tried]
        left = 0
        for post in sorted(due, key=lambda post: self.known[post][1]):
            tried.add(post)
            retries, self._retries = self._retries, min(self._retries, 1)
            yield from self._hand_on(post, f"{self.root}/@{name}/video/{post}")
            self._retries = retries
            left += self.failed
            if self.in_a_row >= MAX_IN_VAIN or left >= MAX_AGAIN:
                break
        self.in_a_row = 0

    def _in_order(self, pages):
        """
        The posts from the newest to the oldest. One that the user keeps on top comes before newer ones, and "stop when caught
        up", "the newest 10" and dates all end at the first old one: it waits until its day comes.
        """
        def day(entry):
            return int(entry[1].get("createTime") or 0)

        held = []
        for page in pages:
            newest_after, early = 0, set()
            for at in range(len(page) - 1, -1, -1):
                if 0 < day(page[at]) < newest_after:
                    early.add(at)
                newest_after = max(newest_after, day(page[at]))
            for at, (key, item, _) in enumerate(page):
                self.listed.add(key)
                if at in early or item.get("isPinnedItem"):
                    continue
                posted = day(page[at])
                # A post the list gives no day says nothing of how far down it went.
                if posted > 0:
                    self.oldest = min(self.oldest or posted, posted)
                self.stopped = self.stopped or not (self.looks or self._is_new(int(key), item))
            held = sorted(held + [page[at] for at in early], key=day, reverse=True)
            for at, entry in enumerate(page):
                if at in early:
                    continue
                while held and day(held[0]) >= day(entry) > 0:
                    yield held.pop(0)
                yield entry
        yield from held

    def _hand_on(self, post, url):
        self.at, self.failed, self.refused = post, False, False
        if post in self.known:
            # Until it is known to be whole. A download that ends in the middle of it has tried it.
            self.outcome[post] = self._after_a_try(post)
        # "Stop when caught up" counts files that are here one after another, and a post that is half here has some.
        with config.apply((((), "skip", True),)) if self.through or post in self.known else contextlib.nullcontext():
            yield url
        if self.failed:
            self.outcome[post] = self._after_a_try(post)
        elif post in self.known:
            self.outcome[post] = None
        unanswered = self.failed and not self.refused
        self.in_a_row = self.in_a_row + 1 if unanswered else 0
        self.unanswered += unanswered and post not in self.known
        self.at = None

    def _after_a_try(self, post):
        return self.known.get(post, (0,))[0] + 1, int(time.time()), self.signed

    def _is_due(self, post):
        tries, when, signed = self.known[post]
        now = time.time()
        # A clock that was ahead once must not hold a post back.
        return when > now or now - when >= WAITS[min(tries, len(WAITS)) - 1] or self.signed > signed

    def _is_mine(self, post):
        return zlib.crc32(str(post).encode()) % self.shares == self.share

    def _is_new(self, post, item, since=None):
        """
        Whether a post is newer than the point below which nothing is missing. A post that was planned ahead has the number
        of the day it was uploaded and is listed by the day it came out.
        """
        since = since or self.since
        return since is None or post > since or int(item.get("createTime") or 0) > since >> 32

    def _pages(self, name):
        """The posts of each page as (number, what the list says of it, address), until the rest is too old to matter."""
        profile = f"{self.root}/@{name}"
        parameters = {"secUid": self._extract_sec_uid(profile, name), "type": "1", "count": "15"}
        request = tiktok.TiktokCreatorItemListRequest(None)
        request.validate_query_parameters(parameters)
        cursor = request.cursor_type(parameters)()
        for page in itertools.count(1):
            self.log.info("%s: retrieving page %d of the posts (%d so far)", profile, page, len(request.items))
            data, final, found = self._page(request, cursor, parameters, profile, page)
            new = [key for key in found if key not in request.items]
            request.items.update(found)
            if page == 1:
                self._vouch(found)
            if request.exit_early(self, profile):
                self.at_end = True
                return
            yield [(key, found[key], f"{self.root}/@{(found[key].get('author') or {}).get('uniqueId') or name}/video/{key}") for key in new]
            if cursor.next_page(data, final):
                self.at_end = True
                return
            # Where the next page begins. What comes after it came out before.
            at = cursor.current_page()
            if self.stopped and MILLISECONDS < at < (self.since >> 32) * 1000:
                return

    def _page(self, request, cursor, parameters, profile, page):
        for tries in itertools.count():
            try:
                data, final = request._request_data(self, cursor, parameters)
                found = request.extract_items(data)
                request._detect_duplicate_pages(self, profile, set(request.items), set(found))
                return data, final, found
            except Exception as exc:
                if page == 1 and isinstance(exc, (AttributeError, TypeError)):
                    raise
                self.log.traceback(exc)
                if tries >= self._retries:
                    # The run has to fail: the posts after this one are still missing.
                    raise self.exc.ExtractionError(f"{profile}: a page of the posts couldn't be read ({exc.__class__.__name__}: {exc})")
                self.log.warning("%s: page %d of the posts couldn't be read, trying again", profile, page)
                self.sleep(self._timeout, "retry")

    def finalize(self, status=0):
        if self.errors:
            self.errors.close()
        if self.newest is not None:
            # A download that ends well has seen to every post up to this one (`newestListedIn` in post-info.ts).
            print(f"[grabberX][info] The newest post is {self.newest}", file=sys.stderr, flush=True)
        if self.at is not None and self.failed:
            self.outcome[self.at] = self._after_a_try(self.at)
        try:
            if self.missed:
                self.missed.write(self.outcome)
        except Exception as exc:
            # The download has to fail, or the updates after it would stop above those posts.
            raise self.exc.ExtractionError(f"Couldn't note down which posts are still missing ({exc.__class__.__name__}: {exc})")
        if self.ended and self.stopped:
            # Not where an end was believed. The phone reads this (grabberx_walk.py).
            print("[grabberX][info] The list reached its stop", file=sys.stderr, flush=True)
        if not self.missed:
            return
        if self.ended:
            # So a download that failed at some files only has seen the whole account all the same (`isListEnd` in post-info.ts).
            print("[grabberX][info] Every post was looked at", file=sys.stderr, flush=True)
        missing = [str(post) for post, state in self.outcome.items() if state]
        if missing:
            # The PC reads it from what a phone's download said (phone-sync.ts).
            print(f"[grabberX][info] Posts to try again: {' '.join(missing)}", file=sys.stderr, flush=True)


class GrabberxUserExtractor(tiktok.TiktokUserExtractor):
    pattern = pattern_of(tiktok.TiktokUserExtractor)
    example = "tt:https://www.tiktok.com/@USER"

    def items(self):
        base = f"{self.root}/@{self.groups[0]}/"
        first = str(self.config("gx-share") or "0/1").startswith("0/")
        return self._dispatch_extractors((
            (tiktok.TiktokAvatarExtractor, base + "avatar"),
            (GrabberxPostsExtractor, f"tt:{base}posts"),
        ), ("avatar", "posts") if first else ("posts",))
