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
        self.photos_first = ask.get("photosFirst")
        self.pages = 0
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
        if kind:
            return [post for post in self.posts if any(file["kind"] == kind for file in post["files"])], None
        first = 0
        if cursor:
            # A post that begins a page can be gone by now; the site goes on with the one after it.
            first = next((at for at, post in enumerate(self.posts) if post["id"] != self.pinned and int(post["point"]) <= int(cursor)), None)
            # Only a place from an earlier run can be forgotten.
            is_old = self.pages == 1 and self.name in ("x", "instagram")
            if first is None or (is_old and self.places == "nothing"):
                return [], None
            if is_old:
                first = 0 if self.places == "top" else first + 2 * self.size if self.places == "below" else first
        after = first + self.size
        return self.posts[first:after], self.posts[after]["point"] if after < len(self.posts) else None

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
    from gallery_dl.extractor import twitter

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

    def call(self, endpoint, params, *_args, **_named):
        variables = json.loads(params["variables"])
        if endpoint.endswith("/UserByScreenName"):
            return {"data": {"user": {"result": dict(user)}}}
        if endpoint.endswith("/TweetDetail"):
            post = site.post("point", variables["focalTweetId"])
            entries = [entry(post)] if post else []
            return {"data": {"threaded_conversation_with_injections_v2": {"instructions": [{"type": "TimelineAddEntries", "entries": entries}]}}}
        name = endpoint.rpartition("/")[2]
        posts, after = site.page(variables.get("cursor"), {"UserMedia": None, "UserPhotoTimeline": "image", "UserVideoTimeline": "video"}[name])
        entries = [entry(post) for post in posts]
        # X gives a cursor on the last page too, and then an empty one.
        if posts and name == "UserMedia":
            entries.append({"entryId": "cursor-bottom-1", "content": {"value": after or "1"}})
        return {"data": {"user": {"result": {"timeline": {"timeline": {"instructions": [{"type": "TimelineAddEntries", "entries": entries}]}}}}}}

    twitter.TwitterAPI._call = call
    if site.photos_first:
        twitter.TwitterAPI.user_media = lambda self, handle: itertools.chain(self.user_media_photos(handle), self.user_media_videos(handle))


def on_instagram(site):
    from gallery_dl.extractor import instagram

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
        posts, after = site.page(json.loads(data["variables"]).get("after"))
        found = {"edges": [{"node": node(post)} for post in posts], "page_info": {"has_next_page": bool(after), "end_cursor": after}}
        return type("Answer", (), {"text": json.dumps({"data": {data["field"]: found}})})

    def call(self, _name, variables, **_named):
        post = site.post("id", variables["shortcode"])
        return {"xdt_api__v1__media__shortcode__web_info": {"items": [node(post)] if post else []}}

    api = instagram.InstagramAPI
    api.user = lambda self, *_: self.extractor._assign_user(dict(user))
    api._prepare_graphql = lambda self, _name, variables, field=None, path="": ({}, {"doc_id": "1", "field": field, "variables": json.dumps(variables)})
    api._call_graphql = call
    instagram.InstagramExtractor.request = ask


def on_bluesky(site):
    from gallery_dl.extractor import bluesky

    author = {"did": "did:plc:alice", "handle": "alice.example"}

    def thread(post):
        def blob(number, kind):
            return {"ref": {"$link": f"{post['point']}-{number}"}, "mimeType": kind}

        files = post["files"]
        embed = {"video": blob(0, "video/mp4")} if files[0]["kind"] == "video" else {"images": [{"image": blob(number, "image/jpeg")} for number in range(len(files))]}
        made = time.strftime("%Y-%m-%dT%H:%M:%S.000Z", time.gmtime(int(post["point"])))
        return {"post": {"uri": f"at://did:plc:alice/app.bsky.feed.post/{post['id']}", "author": dict(author), "embed": embed, "record": {"createdAt": made, "text": "", "embed": embed}}}

    def call(self, endpoint, params, _root=None):
        if endpoint.endswith("resolveHandle"):
            return {"did": author["did"]}
        if endpoint.endswith("getProfile"):
            return dict(author)
        if endpoint.endswith("getPostThread"):
            post = site.post("id", params["uri"].rpartition("/")[2])
            if not post:
                raise self.extractor.exc.AbortExtraction("API request failed ('NotFound: Post not found')")
            return {"thread": thread(post)}
        posts, after = site.page(params.get("cursor"))
        return {"feed": [thread(post) for post in posts], **({"cursor": after} if after else {})}

    bluesky.BlueskyAPI._call = call
    bluesky.BlueskyAPI.service_endpoint = lambda self, did: "https://files.example"


def on_reddit(site):
    from gallery_dl.extractor import reddit

    def child(post):
        files = post["files"]
        is_video = files[0]["kind"] == "video"
        base = {"id": post["id"], "title": "", "subreddit": "cats", "created_utc": int(post["point"]), "num_comments": 0, "author_fullname": f"t2_{ALICE}", "is_self": False, "is_video": is_video, "selftext_html": None}
        if is_video:
            return {**base, "url": f"https://v.redd.it/{post['point']}-0"}
        media = {f"m{number}": {"id": f"m{number}", "status": "valid", "s": {"u": f"https://preview.redd.it/{post['point']}-{number}.jpg?x=1"}} for number in range(len(files))}
        return {**base, "url": f"https://www.reddit.com/gallery/{post['id']}", "gallery_data": {"items": [{"media_id": key} for key in media]}, "media_metadata": media}

    def call(self, endpoint, params):
        if endpoint.endswith("/about.json"):
            return {"data": {"id": str(ALICE), "name": "alice"}}
        if endpoint.startswith("/comments/"):
            post = site.post("id", endpoint.split("/")[2])
            if not post:
                raise self.extractor.exc.NotFoundError("submission")
            return {"data": {"children": [{"kind": "t3", "data": child(post)}]}}, {"data": {"children": []}}
        posts, after = site.page(params.get("after"))
        return {"data": {"children": [{"kind": "t3", "data": child(post)} for post in posts], "after": after}}

    reddit.RedditAPI._call = call


def on_tiktok(site):
    from gallery_dl.extractor import tiktok

    author = {"id": "6800000000000000001", "uniqueId": "alice", "secUid": "MS4wLjABAAAA" + "a" * 40, **{f"avatar{size}": "https://files.example/face.jpg" for size in ("Larger", "Medium", "Thumb")}}

    def item(post):
        found = {"id": post["point"], "createTime": str(int(post["point"]) >> 32), "desc": "", "author": author}
        if post["files"][0]["kind"] == "video":
            return {**found, "video": {"playAddr": site.url(post, 0), "format": "mp4"}}
        images = [{"imageURL": {"urlList": [site.url(post, number)]}, "imageWidth": 1, "imageHeight": 1} for number in range(len(post["files"]))]
        return {**found, "imagePost": {"images": images}}

    def answer(text):
        return type("Answer", (), {"text": text, "history": (), "url": ""})

    def page(data):
        return answer(f'<script id="__UNIVERSAL_DATA_FOR_REHYDRATION__" type="application/json">{json.dumps({"__DEFAULT_SCOPE__": data})}</script>')

    def ask(self, url, **_named):
        if "/api/creator/item_list/" in url:
            before = int(re.search(r"cursor=(\d+)", url)[1])
            first = next((post["point"] for post in site.posts if (int(post["point"]) >> 32) * 1000 < before), "0")
            posts, after = site.page(first)
            return answer(json.dumps({"itemList": [item(post) for post in posts], "hasMorePrevious": bool(after)}))
        if "/video/" in url:
            post = site.post("point", url.rpartition("/")[2])
            if not post:
                return page({"webapp.video-detail": {"statusCode": 10204}})
            # What keeps a video from coming is as often its page as its file.
            if int(post["id"]) % 2 and post["files"][-1]["entry"] in site.broken:
                return answer("<p>Try again</p>") if int(post["id"]) % 4 == 1 else page({"webapp.video-detail": {"statusCode": 10101}})
            return page({"webapp.video-detail": {"itemInfo": {"itemStruct": item(post)}}})
        return page({"webapp.user-detail": {"userInfo": {"user": author}}, "webapp.app-context": {}})

    tiktok.TiktokExtractor.request = ask


def answer_for(site):
    from gallery_dl import job

    {"x": on_x, "instagram": on_instagram, "bluesky": on_bluesky, "reddit": on_reddit, "tiktok": on_tiktok}[site.name](site)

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

    def watch_too(run):
        answer_for(site)
        watch(run)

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
