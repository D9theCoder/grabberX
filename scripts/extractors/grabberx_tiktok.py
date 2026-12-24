"""Reads TikTok's stories, and tells a story from a post when one link is downloaded (ADR-47).

gallery-dl loads this file with `-X` and uses it for `tt:<address>`. It asks TikTok for an account's stories in one way
only, and where the answer is an empty list it says so in a warning and ends as if all was well. Here the list is asked
for as TikTok's own pages do too, every answer is written to the log, and stories the profile speaks of but no list holds
are an error. The files themselves come from gallery-dl's own reader. The phone runs this file too.
"""

import time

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
