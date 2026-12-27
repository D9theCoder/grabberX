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

import itertools
import logging
import os
import sqlite3
import sys
import time
import zlib

from gallery_dl import util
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
# "tiktokmissed_<post>_<tries>_<when>_<signed in>": beside gallery-dl's own entries, so it goes wherever the account's archive
# goes. `missedPostEntry` in post-info.ts writes the same.
MISSED = "tiktokmissed_"
DAY = 86400
# How long a post is left alone after so many tries. The last one holds from then on.
WAITS = (0, 0, DAY, 3 * DAY, 7 * DAY)
MAX_TRIES = 10
# A TikTok that gives nothing now shouldn't be asked for every post it ever refused.
MAX_AGAIN = 10
MAX_IN_VAIN = 3
# No time in milliseconds is smaller, and no other kind of cursor is that big.
MILLISECONDS = 1_000_000_000_000


class Missed:
    """The posts of an account that couldn't be read or downloaded, in its archive."""

    def __init__(self, path):
        self.path = path

    def _open(self):
        return sqlite3.connect(self.path, timeout=60, isolation_level=None)

    def read(self):
        """Each post with how often it was tried, when last, and whether someone was signed in then."""
        posts = {}
        if not os.path.exists(self.path):
            return posts
        base = self._open()
        try:
            rows = base.execute("SELECT entry FROM archive WHERE entry >= ? AND entry < ?", (MISSED, MISSED[:-1] + "`")).fetchall()
        except sqlite3.OperationalError:
            return posts
        finally:
            base.close()
        for (entry,) in rows:
            parts = entry[len(MISSED):].split("_")
            if len(parts) != 4 or not all(part.isdigit() for part in parts):
                continue
            post, tries, when, signed = map(int, parts)
            # A phone and a PC can each have a word on one post: the later one.
            if post not in posts or (when, tries) > (posts[post][1], posts[post][0]):
                posts[post] = (tries, when, signed)
        return posts

    def write(self, posts):
        """What is known of these posts now. None: nothing is missing."""
        if not posts or not os.path.exists(self.path):
            return
        base = self._open()
        try:
            base.execute("CREATE TABLE IF NOT EXISTS archive (entry TEXT PRIMARY KEY) WITHOUT ROWID")
            base.execute("BEGIN IMMEDIATE")
            for post, state in posts.items():
                base.execute("DELETE FROM archive WHERE entry >= ? AND entry < ?", (f"{MISSED}{post}_", f"{MISSED}{post}`"))
                if state:
                    base.execute("INSERT OR IGNORE INTO archive (entry) VALUES (?)", (MISSED + "_".join(map(str, (post, *state))),))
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
        self.since = int(since) if since else None
        # Several processes at once take a share of the posts each, by the post's number, so what one of them sees of the
        # list changes nothing for the others.
        share, _, shares = str(self.config("gx-share") or "0/1").partition("/")
        self.share, self.shares = int(share), int(shares)
        self.archive = self.config("archive")
        self.signed = int(any(cookie.name in LOGIN_COOKIES for cookie in self.cookies))
        self.known = {}
        self.outcome = {}
        self.at = None
        self.failed = False
        self.errors = None
        self.newest = None

    def items(self):
        self.errors = Errors(self._note)
        for message in super().items():
            if message[0] == Message.Directory:
                message[-1][CHOSEN] = True
            yield message

    def _note(self):
        self.failed = True

    def posts(self):
        if self.archive and self.config("gx-notes", True):
            try:
                self.known = Missed(self.archive).read()
            except Exception as exc:
                self.log.warning("Couldn't read which posts are still missing (%s)", exc)
        name = self.groups[0]
        pages = self._pages(name)
        try:
            first = next(pages, None)
        except (AttributeError, TypeError) as exc:
            # A newer gallery-dl may list in another way. Its own is then the one that works.
            self.log.info("Listing the posts as gallery-dl does (%s)", exc)
            listed = super().posts()
            first, pages = [(url.rpartition("/")[2], (listed.get(url) if isinstance(listed, dict) else None) or {}, url) for url in listed], ()
        return self._chosen(name, itertools.chain([first] if first else (), pages))

    def _chosen(self, name, pages):
        tried = set()
        in_vain = 0
        again = self.config("gx-again", True)
        for post in self._due() if again else ():
            if in_vain >= MAX_IN_VAIN:
                break
            tried.add(post)
            retries, self._retries = self._retries, min(self._retries, 1)
            yield from self._hand_on(post, f"{self.root}/@{name}/video/{post}")
            self._retries = retries
            in_vain = in_vain + 1 if self.outcome.get(post) else 0
        for page in pages:
            for key, item, url in page:
                post = int(key)
                # What an update left out before has its own turn above.
                waits = self.since is not None and post in self.known and again
                if post not in tried and not waits and self._is_mine(post) and self._is_new(post, item):
                    yield from self._hand_on(post, url)

    def _hand_on(self, post, url):
        self.at, self.failed = post, False
        if post in self.known:
            # Until it is known to be whole. A download that ends in the middle of it has tried it.
            self.outcome[post] = self._after_a_try(post)
        yield url
        if self.failed:
            self.outcome[post] = self._after_a_try(post)
        elif post in self.known:
            self.outcome[post] = None
        self.at = None

    def _after_a_try(self, post):
        tries = self.known.get(post, (0,))[0] + 1
        # Refused for so long, it is gone or was never for this visitor.
        return (tries, int(time.time()), self.signed) if tries <= MAX_TRIES else None

    def _due(self):
        """The posts to try again now, the one tried longest ago first."""
        now = time.time()

        def is_due(tries, when, signed):
            # A clock that was ahead once must not hold a post back.
            return when > now or now - when >= WAITS[min(tries, len(WAITS)) - 1] or self.signed > signed

        due = [post for post, state in self.known.items() if self._is_mine(post) and is_due(*state)]
        return sorted(due, key=lambda post: self.known[post][1])[:MAX_AGAIN]

    def _is_mine(self, post):
        return zlib.crc32(str(post).encode()) % self.shares == self.share

    def _is_new(self, post, item):
        """
        Whether a post is newer than the point below which nothing is missing. A post that was planned ahead has the number
        of the day it was uploaded and is listed by the day it came out.
        """
        return self.since is None or post > self.since or int(item.get("createTime") or 0) > self.since >> 32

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
            if request.exit_early(self, profile):
                return
            if page == 1:
                self.newest = max(map(int, found), default=None)
            yield [(key, found[key], f"{self.root}/@{(found[key].get('author') or {}).get('uniqueId') or name}/video/{key}") for key in new]
            if cursor.next_page(data, final):
                return
            # Where the next page begins. What comes after it came out before.
            at = cursor.current_page()
            if self.since is not None and MILLISECONDS < at < (self.since >> 32) * 1000:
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
                    raise self.exc.ExtractionError(f"{profile}: page {page} of the posts couldn't be read ({exc.__class__.__name__}: {exc})")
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
        if not self.archive or not self.config("gx-notes", True):
            return
        try:
            Missed(self.archive).write(self.outcome)
        except Exception as exc:
            self.log.error("Couldn't note down which posts are still missing (%s)", exc)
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
