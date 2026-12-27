"""Pretend sites for the phone's own downloader, so its updates can be tried without a phone and without the internet.

apps/mobile/phone-walk.test.mjs starts this file and plays made-up histories of accounts through it: it says what an
account has, which files can't be had, and when the app is closed or the connection goes. What runs here is the phone's own
code, grabberx_engine.py and grabberx_walk.py, on the real gallery-dl:

    python3 -m pip install --target build/phone-gallery-dl gallery-dl
    npx vitest run phone-walk.test.mjs                    # in apps/mobile, 20 s; without gallery-dl it is skipped
    PROPERTY_RUNS=20 PHONE_SITE=x npx vitest run phone-walk.test.mjs     # more histories, of one site

The argument is gallery-dl's folder. One request a line on stdin, and for each a line with what happened on stdout.
"""

import io
import itertools
import json
import os
import re
import shutil
import sqlite3
import sys
import tempfile
import time
from email.utils import formatdate

# Each run imports gallery-dl anew, which takes ten times as long from its source.
sys.pycache_prefix = os.path.join(tempfile.gettempdir(), "phone-walk-pycache")
HERE = os.path.dirname(os.path.abspath(__file__))
PHONE = os.path.join(HERE, "../../apps/mobile/modules/phone-downloads/android/src/main/python")
# In place of this folder, whose queue.py would pass for Python's own.
sys.path[0] = PHONE
sys.path.insert(1, os.path.join(HERE, "../extractors"))

ALICE = 7


class Connection(Exception):
    """The connection is gone, or the site gives nothing any more."""


class Refused(Exception):
    """The site answers, and gives something else than the page of the list it was asked for."""


class Answer:
    """As much of an answer as gallery-dl looks at."""

    status_code, reason, url = 200, "OK", ""
    now = 0

    def __init__(self, data):
        self.text = data if isinstance(data, str) else json.dumps(data)
        self.headers, self.cookies, self.history = {"Date": formatdate(self.now, usegmt=True)}, {}, ()

    def json(self):
        return json.loads(self.text)


class Site:
    """An account as `phone-world.ts` describes it, and what the site lets a download have of it."""

    def __init__(self, engine, ask):
        self.engine = engine
        self.name = ask["site"]
        self.pinned = ask.get("pinned")
        self.posts = sorted(ask["posts"], key=lambda post: post["id"] != self.pinned)
        self.size = ask["page"]
        self.broken = set(ask["broken"])
        self.gone = set(ask["gone"])
        self.places = ask["places"]
        self.left = ask["left"]
        self.is_stop = ask["isStop"]
        # What grabberX's own reader of TikTok says at the end, "" for nothing; None when gallery-dl reads the list.
        self.says = ask.get("says")
        self.photos_first = ask.get("photosFirst")
        self.pages = 0
        # A page of the list that the site answers wrongly: which, and `how` in phone-walker.ts.
        self.fault = ask.get("fault")
        self.cursors = []
        self.asked = 0
        self.entries = {}
        for post in self.posts:
            for number, file in enumerate(post["files"]):
                self.entries[f"{post['point']}-{number}"] = file["entry"]

    def spend(self):
        """One more file or page, unless the download was to be cut off by now."""
        if self.left is None:
            return True
        self.left -= 1
        if self.left >= 0:
            return True
        if self.is_stop:
            self.engine.stop()
            # It is told of it between two steps of whatever it does.
            while True:
                pass
        return False

    def page(self, cursor, kind=None):
        """The posts of a page, and the cursor of the next."""
        if not self.spend():
            raise Connection("connection reset")
        self.pages += 1
        if cursor not in self.cursors:
            self.cursors.append(cursor)
        self.partial = None
        if self.fault and self.cursors.index(cursor) == self.fault["at"]:
            self.asked += 1
            how = self.fault["how"]
            if how in ("partial", "gone"):
                self.partial = how
            elif how == "failed first":
                raise Refused("refused" if self.asked == 1 else "empty")
            elif how != "empty twice" or self.asked <= 2:
                raise Refused("empty" if how == "empty twice" else how)
        if kind:
            return [post for post in self.posts if any(file["kind"] == kind for file in post["files"])], None
        first = 0
        if cursor:
            # A post that begins a page can be gone by now; the site goes on with the one after it.
            first = next((at for at, post in enumerate(self.posts) if post["id"] != self.pinned and int(post.get("place", post["point"])) <= int(cursor)), None)
            # Only a place from an earlier run can be forgotten.
            is_old = self.pages == 1 and self.name != "tiktok"
            if first is None or (is_old and self.places == "nothing"):
                return [], None
            if is_old:
                first = 0 if self.places == "top" else first + 2 * self.size if self.places == "below" else first
        after = first + self.size
        return self.posts[first:after], self.posts[after].get("place", self.posts[after]["point"]) if after < len(self.posts) else None

    def post(self, key, value):
        """One post, asked for by itself."""
        if not self.spend():
            raise Connection("connection reset")
        return next((post for post in self.posts if post[key] == value), None)

    def file(self, url):
        """None when the file comes in, or what gallery-dl's log says of it."""
        if url.endswith("/face.jpg"):
            return None
        entry = self.entries[re.search(r"\d+-\d+", url)[0]]
        if not self.spend():
            return "Connection reset by peer"
        if entry in self.broken:
            return f"'403 Forbidden' for '{url}'"
        return f"'404 Not Found' for '{url}'" if entry in self.gone else None

    def url(self, post, number):
        return f"https://files.example/{post['point']}-{number}.{'mp4' if post['files'][number]['kind'] == 'video' else 'jpg'}"


# The real gallery-dl's extractors, answered at the place where each asks its site

def on_x(site):
    from gallery_dl.extractor import common, twitter

    user = {"rest_id": str(ALICE), "screen_name": "alice", "name": "Alice", "created_at": "Fri Jan 01 00:00:00 +0000 2010"}

    def tweet(post):
        media = []
        for number, file in enumerate(post["files"]):
            size = {"original_info": {"width": 1, "height": 1}}
            url = site.url(post, number)
            media.append({"type": "video", "video_info": {"variants": [{"url": url, "bitrate": 1}]}, **size} if file["kind"] == "video" else {"type": "photo", "media_url_https": url, **size})
        legacy = {"id_str": post["point"], "user_id_str": str(ALICE), "lang": "en", "full_text": "", "entities": {}, "extended_entities": {"media": media}}
        return {"rest_id": post["point"], "core": {"user_results": {"result": dict(user)}}, "legacy": legacy}

    def entry(post):
        return {"entryId": f"tweet-{post['point']}", "content": {"itemContent": {"tweet_results": {"result": tweet(post)}}}}

    def timeline(instructions):
        return {"data": {"user": {"result": {"timeline": {"timeline": {"instructions": instructions}}}}}}

    cursors = [{"entryId": "cursor-top-1", "content": {"value": "0"}}, {"entryId": "cursor-bottom-1", "content": {"value": "1"}}]
    says = {"errors": [{"message": "Dependency: Internal error.", "code": 131}]}
    refusals = {
        "refused": {**says, **timeline([])},
        "errors": says,
        "bare": timeline([]),
        "empty": timeline([{"type": "TimelineAddEntries", "entries": cursors}]),
    }

    def ask(self, url, params=None, **_named):
        variables = json.loads(params["variables"])
        name = url.rpartition("/")[2]
        if name == "UserByScreenName":
            return Answer({"data": {"user": {"result": dict(user)}}})
        if name == "TweetDetail":
            post = site.post("point", variables["focalTweetId"])
            entries = [entry(post)] if post else []
            return Answer({"data": {"threaded_conversation_with_injections_v2": {"instructions": [{"type": "TimelineAddEntries", "entries": entries}]}}})
        try:
            posts, after = site.page(variables.get("cursor"), {"UserMedia": None, "UserPhotoTimeline": "image", "UserVideoTimeline": "video"}[name])
        except Refused as refused:
            return Answer(refusals[str(refused)])
        entries = [entry(post) for post in posts]
        if site.partial:
            for found in entries[1::2] if site.partial == "partial" else entries:
                found["content"]["itemContent"]["tweet_results"] = {}
        # X gives a cursor on the last page too, and then a page of nothing else.
        if name == "UserMedia":
            entries += [cursors[0], {"entryId": "cursor-bottom-1", "content": {"value": after or "1"}}]
        return Answer({**timeline([{"type": "TimelineAddEntries", "entries": entries}]), **(says if site.partial == "partial" else {})})

    twitter.TwitterAPI._transaction_id = lambda self, *_: None
    common.Extractor.request = ask
    if site.photos_first:
        twitter.TwitterAPI.user_media = lambda self, handle: itertools.chain(self.user_media_photos(handle), self.user_media_videos(handle))


def on_instagram(site):
    from gallery_dl.extractor import common, instagram

    user = {"id": str(ALICE), "pk": str(ALICE), "username": "alice", "full_name": "Alice"}

    def node(post):
        items = []
        for number, file in enumerate(post["files"]):
            url = site.url(post, number)
            item = {"pk": str(int(post["point"]) + number), "code": f"{post['id']}x{number}", "taken_at": 1, "image_versions2": {"candidates": [{"url": url.replace(".mp4", ".jpg"), "width": 1, "height": 1}]}}
            if file["kind"] == "video":
                item["video_versions"] = [{"url": url, "width": 1, "height": 1}]
            items.append(item)
        return {"pk": post["point"], "code": post["id"], "caption": None, "taken_at": 1, "user": user, "carousel_media": items, "timeline_pinned_user_ids": [ALICE] if post["id"] == site.pinned else []}

    def ask(self, _url, data=None, **_named):
        field = data["field"]
        try:
            posts, after = site.page(json.loads(data["variables"]).get("after"))
        except Refused as refused:
            nothing = {"edges": [], "page_info": {"has_next_page": False, "end_cursor": None}}
            return Answer({
                "refused": {"data": {field: nothing}, "errors": [{"message": "execution error"}], "status": "ok"},
                "errors": {"message": "Please wait a few minutes before you try again.", "status": "fail"},
                "bare": {"data": {field: {}}, "status": "ok"},
                "empty": {"data": {field: nothing}, "status": "ok"},
            }[str(refused)])
        found = {"edges": [{"node": node(post)} for post in posts], "page_info": {"has_next_page": bool(after), "end_cursor": after}}
        return Answer({"data": {field: found}, "status": "ok"})

    def call(self, _name, variables, **_named):
        post = site.post("id", variables["shortcode"])
        return {"xdt_api__v1__media__shortcode__web_info": {"items": [node(post)] if post else []}}

    api = instagram.InstagramAPI
    api.user = lambda self, *_: self.extractor._assign_user(dict(user))
    api._prepare_graphql = lambda self, _name, variables, field=None, path="": ({}, {"doc_id": "1", "field": field, "variables": json.dumps(variables)})
    api._call_graphql = call
    common.Extractor.request = ask


def on_bluesky(site):
    from gallery_dl.extractor import bluesky, common

    author = {"did": "did:plc:alice", "handle": "alice.example"}

    def thread(post):
        def blob(number, kind):
            return {"ref": {"$link": f"{post['point']}-{number}"}, "mimeType": kind}

        files = post["files"]
        embed = {"video": blob(0, "video/mp4")} if files[0]["kind"] == "video" else {"images": [{"image": blob(number, "image/jpeg")} for number in range(len(files))]}
        made = time.strftime("%Y-%m-%dT%H:%M:%S.000Z", time.gmtime(int(post["point"])))
        return {"post": {"uri": f"at://did:plc:alice/app.bsky.feed.post/{post['id']}", "author": dict(author), "embed": embed, "record": {"createdAt": made, "text": "", "embed": embed}}}

    def ask(self, url, params=None, **_named):
        endpoint = url.rpartition("/")[2]
        if endpoint.endswith("resolveHandle"):
            return Answer({"did": author["did"]})
        if endpoint.endswith("getProfile"):
            return Answer(author)
        if endpoint.endswith("getPostThread"):
            post = site.post("id", params["uri"].rpartition("/")[2])
            if not post:
                missing = Answer({"error": "NotFound", "message": "Post not found"})
                missing.status_code = 400
                return missing
            return Answer({"thread": thread(post)})
        try:
            posts, after = site.page(params.get("cursor"))
        except Refused as refused:
            says = {"error": "UpstreamFailure", "message": "Upstream Failure"}
            return Answer({"refused": {**says, "feed": []}, "errors": says, "bare": {}, "empty": {"feed": []}}[str(refused)])
        # The last page has a cursor too, and what comes after it is empty.
        return Answer({"feed": [thread(post) for post in posts], **({"cursor": after or "1"} if posts else {})})

    common.Extractor.request = ask
    bluesky.BlueskyAPI.authenticate = lambda self: None
    bluesky.BlueskyAPI.service_endpoint = lambda self, did: "https://files.example"


def on_reddit(site):
    from gallery_dl.extractor import common, reddit

    def child(post):
        files = post["files"]
        is_video = files[0]["kind"] == "video"
        base = {"id": post["id"], "title": "", "subreddit": "cats", "created_utc": int(post["point"]), "num_comments": 0, "author_fullname": f"t2_{ALICE}", "is_self": False, "is_video": is_video, "selftext_html": None}
        if is_video:
            return {**base, "url": f"https://v.redd.it/{post['point']}-0"}
        media = {f"m{number}": {"id": f"m{number}", "status": "valid", "s": {"u": f"https://preview.redd.it/{post['point']}-{number}.jpg?x=1"}} for number in range(len(files))}
        return {**base, "url": f"https://www.reddit.com/gallery/{post['id']}", "gallery_data": {"items": [{"media_id": key} for key in media]}, "media_metadata": media}

    def ask(self, url, params=None, **_named):
        endpoint = url.partition("reddit.com")[2]
        if endpoint.endswith("/about.json"):
            return Answer({"data": {"id": str(ALICE), "name": "alice"}})
        if endpoint.startswith("/comments/"):
            post = site.post("id", endpoint.split("/")[2])
            if not post:
                return Answer({"message": "Not Found", "error": 404})
            return Answer([{"data": {"children": [{"kind": "t3", "data": child(post)}]}}, {"data": {"children": []}}])
        try:
            posts, after = site.page(params.get("after"))
        except Refused as refused:
            nothing = {"data": {"children": [], "after": None}}
            return Answer({"refused": {**nothing, "message": "Try again later"}, "errors": {"message": "Too Many Requests", "error": 429}, "bare": {"data": {}}, "empty": nothing}[str(refused)])
        return Answer({"data": {"children": [{"kind": "t3", "data": child(post)} for post in posts], "after": after}})

    common.Extractor.request = ask
    reddit.RedditAPI.authenticate = lambda self: None


def on_tiktok(site):
    from gallery_dl.extractor import common, tiktok

    author = {"id": "6800000000000000001", "uniqueId": "alice", "secUid": "MS4wLjABAAAA" + "a" * 40, **{f"avatar{size}": "https://files.example/face.jpg" for size in ("Larger", "Medium", "Thumb")}}

    def item(post):
        found = {"id": post["point"], "createTime": str(int(post["point"]) >> 32), "desc": "", "author": author}
        if post["files"][0]["kind"] == "video":
            return {**found, "video": {"playAddr": site.url(post, 0), "format": "mp4"}}
        images = [{"imageURL": {"urlList": [site.url(post, number)]}, "imageWidth": 1, "imageHeight": 1} for number in range(len(post["files"]))]
        return {**found, "imagePost": {"images": images}}

    def page(data):
        return Answer(f'<script id="__UNIVERSAL_DATA_FOR_REHYDRATION__" type="application/json">{json.dumps({"__DEFAULT_SCOPE__": data})}</script>')

    def ask(self, url, **_named):
        if "/api/creator/item_list/" in url:
            if site.says:
                print(site.says, file=sys.stderr, flush=True)
            before = int(re.search(r"cursor=(\d+)", url)[1])
            first = next((post["point"] for post in site.posts if (int(post["point"]) >> 32) * 1000 < before), "0")
            try:
                posts, after = site.page(first)
            except Refused as refused:
                return Answer({
                    "refused": {"statusCode": 10101, "statusMsg": "", "itemList": [], "hasMorePrevious": False},
                    "errors": {"statusCode": 10101, "statusMsg": ""},
                    "bare": {"statusCode": 0},
                    "empty": {"statusCode": 0, "itemList": [], "hasMorePrevious": False},
                }[str(refused)])
            return Answer({"statusCode": 0, "itemList": [item(post) for post in posts], "hasMorePrevious": bool(after)})
        if "/video/" in url:
            post = site.post("point", url.rpartition("/")[2])
            if not post:
                return page({"webapp.video-detail": {"statusCode": 10204}})
            # What keeps a video from coming is as often its page as its file.
            if int(post["id"]) % 2 and post["files"][-1]["entry"] in site.broken:
                return Answer("<p>Try again</p>") if int(post["id"]) % 4 == 1 else page({"webapp.video-detail": {"statusCode": 10101}})
            return page({"webapp.video-detail": {"itemInfo": {"itemStruct": item(post)}}})
        return page({"webapp.user-detail": {"userInfo": {"user": author}}, "webapp.app-context": {}})

    common.Extractor.request = ask
    if site.says is not None:
        # What the walk knows grabberX's own reader by.
        tiktok.TiktokExtractor._hand_on = None


def on_fapello(site):
    from gallery_dl.extractor import common, fapello

    def ask(self, url, **_named):
        page = re.search(r"/ajax/model/alice/page-(\d+)/", url)
        if page:
            first = (int(page[1]) - 1) * site.size
            try:
                posts, _after = site.page(site.posts[first]["point"] if 0 < first < len(site.posts) else "0" if first else None)
            except Refused as refused:
                return Answer({"refused": "<!DOCTYPE html><html><body>Too many requests</body></html>", "errors": "<html></html>", "bare": "<html></html>", "empty": ""}[str(refused)])
            return Answer("".join(f'<div><a href="https://fapello.com/alice/{post["point"]}/"><img></a></div>' for post in posts))
        number = re.search(r"/alice/(\d+)/$", url)
        if not number:
            return Answer("<h2>Alice</h2>")
        post = site.post("point", number[1])
        if not post:
            return Answer("<h1>Not found</h1>")
        kind = 'source type="video/mp4"' if post["files"][0]["kind"] == "video" else "img"
        return Answer(f'<div class="uk-align-center"><{kind} src="{site.url(post, 0)}"></div>')

    common.Extractor.request = ask


def answer_for(site):
    from gallery_dl import job

    {"x": on_x, "instagram": on_instagram, "bluesky": on_bluesky, "reddit": on_reddit, "tiktok": on_tiktok, "fapello": on_fapello}[site.name](site)

    def download(self, url):
        said = site.file(url)
        if said:
            job.logging.getLogger("downloader.http").warning(said)
            return False
        self.pathfmt.fix_extension()
        os.makedirs(self.pathfmt.realdirectory, exist_ok=True)
        with open(self.pathfmt.temppath, "wb") as file:
            file.write(b"x")
        return True

    job.DownloadJob.download = download


COOKIES = {"x": {"twitter": {"auth_token": "a", "ct0": "b"}}, "instagram": {"instagram": {"sessionid": "a"}}}


def main():
    import grabberx_engine as engine

    folder = os.path.abspath(sys.argv[1])
    real_time = time.time
    # gallery-dl changes the program's own streams.
    asked, say = sys.stdin, sys.stdout
    sys.stdin = io.StringIO()
    watch = engine._watch
    site = None

    def watch_too(run, walk=None):
        answer_for(site)
        watch(run, walk)

    def no_sleep(_seconds):
        if engine._run is not None and engine._run.stopped.is_set():
            raise KeyboardInterrupt

    engine._watch = watch_too
    engine._sleep = no_sleep

    for line in asked:
        ask = json.loads(line)
        site = Site(engine, ask)
        home = tempfile.mkdtemp(prefix="phone-walk-")
        lines, events, saved = [], [], []

        class Sink:
            def onLine(self, kind, text):
                if kind != "event":
                    lines.append(text)
                    return
                event = json.loads(text)
                if event["t"] == "entry":
                    saved.append(event["key"])
                    events.append({"saved": event["key"]})
                elif event["t"] == "walk":
                    events.append({"facts": event["facts"]})

        try:
            for name in ("m", "a", "p"):
                os.mkdir(os.path.join(home, name))
            argv = [re.sub(r"^/([ma])(?=/|$)", lambda found: f"{home}/{found[1]}", part).replace('part-directory="/p"', f'part-directory="{home}/p"') for part in ask["argv"]]
            archive = argv[argv.index("--download-archive") + 1]
            base = sqlite3.connect(archive)
            base.execute("CREATE TABLE archive (entry TEXT PRIMARY KEY) WITHOUT ROWID")
            base.executemany("INSERT INTO archive VALUES (?)", [(entry,) for entry in ask["archive"]])
            base.commit()
            base.close()
            time.time = lambda: ask["now"] / 1000
            Answer.now = ask["siteNow"] / 1000
            code = engine.run(json.dumps(argv), json.dumps(COOKIES.get(ask["site"], {})), folder, os.path.join(home, "cache.sqlite3"), Sink(), "", json.dumps(ask["before"]) if ask["before"] else "")
            base = sqlite3.connect(archive)
            held = [entry for (entry,) in base.execute("SELECT entry FROM archive")]
            base.close()
        finally:
            time.time = real_time
            shutil.rmtree(home, ignore_errors=True)
        print(json.dumps({"code": code, "events": events, "archive": held, "pages": site.pages, "left": site.left, "lines": lines[-40:]}), file=say, flush=True)


if __name__ == "__main__":
    main()
