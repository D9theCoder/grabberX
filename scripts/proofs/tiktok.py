"""Looks for a TikTok post that updates leave behind, by playing made-up histories through the real gallery-dl.

    pip install gallery-dl; python scripts/proofs/tiktok.py            # 150 histories, about a minute
    python scripts/proofs/tiktok.py --runs 5000 --seed 7

A pretend TikTok lists an account's posts by the day they came out, some of them planned ahead, some with a page or a file
that can't be had for a while, one kept on top. Downloads and updates of it are cut off, end at files that are here, are
refused, ended too soon or blocked by the site midway or shared out between several at once, and days go by. The commands' options are those of `tiktokListing` in packages/shared/src/lib/command.ts,
and the point an update stops at is chosen as by `stopPoint` in apps/desktop/src/lib/stop-point.ts. Change them together.

What must hold: after a download that ends well, or that fails and says it looked at every post, a post that isn't here is noted down as missing; once its trouble is over
the updates get it; and an update reads no more pages of the list than the new posts fill, and one.
"""
import argparse
import contextlib
import io
import json
import os
import random
import re
import sqlite3
import sys
import tempfile
import time
from math import ceil

sys.dont_write_bytecode = True
# In place of this folder, whose queue.py would pass for Python's own.
sys.path[0] = os.path.join(os.path.dirname(os.path.abspath(__file__)), "..", "extractors")

import gallery_dl  # noqa: E402
from gallery_dl import config, extractor, job  # noqa: E402
from gallery_dl.extractor import tiktok  # noqa: E402

import grabberx_tiktok  # noqa: E402

HOUR = 3600
DAY = 24 * HOUR
PAGE = 15
NAME = "alice"
AUTHOR = {"id": "6800000000000000001", "uniqueId": NAME, "secUid": "MS4wLjABAAAA" + "a" * 40, "avatarLarger": "https://f/me/face.jpg"}

real_time = time.time
world = None
extractor.add_module(grabberx_tiktok)


class Answer:
    history = ()
    url = ""

    def __init__(self, text):
        self.text = text


class World:
    def __init__(self, chance, folder):
        self.chance = chance
        self.archive = os.path.join(folder, "archive.sqlite3")
        self.folder = folder
        self.now = 1_790_000_000
        self.posts = {}
        self.trouble = {}
        # What `stopPoint` knows: nothing is missing below `since`, or nothing at all when no `gap` is open.
        self.gap, self.since, self.whole = False, None, False
        self.lists = 0
        self.list_ends = None
        # What TikTok says there: nothing, no, that this was all, or that on a page with posts.
        self.says = "nothing"
        # It says that this was all, though it wasn't, at most twice: the same three times on different days is believed.
        self.lies = 2
        # Posts the profile counts and nobody is shown.
        self.hidden = 0
        self.pinned = None
        # So many pages of posts are given yet.
        self.patience = None
        self.budget = None
        self.photos_only = chance.random() < 0.3
        # An account only the phone has: its updates have no point to stop at, and "stop when caught up" (phoneUpdateSpec).
        self.phone_only = chance.random() < 0.2
        # The newest post when the last download that ended well began.
        self.seen = 0

    # TikTok

    def ask(self, url):
        if "/api/creator/item_list/" in url:
            self.lists += 1
            if self.list_ends is not None and self.lists > self.list_ends:
                if self.says != "last page":
                    return Answer({"nothing": "", "no": '{"statusCode":10201,"statusMsg":""}', "all": '{"statusCode":0,"itemList":[],"hasMorePrevious":false}'}[self.says])
            before = int(re.search(r"cursor=(\d+)", url)[1])
            left = sorted((post for post in self.posts.values() if post["at"] * 1000 < before), key=lambda post: -post["at"])
            page = left[:PAGE]
            if self.pinned:
                page = [self.posts[self.pinned]] * (before >= self.now * 1000) + [post for post in page if post["id"] != self.pinned]
            return Answer(json.dumps({"statusCode": 0, "itemList": [self.item(post) for post in page], "hasMorePrevious": len(left) > PAGE and (self.list_ends is None or self.lists <= self.list_ends)}))
        if "/video/" in url:
            post = url.rpartition("/")[2]
            trouble = self.trouble.get(post) if post in self.posts else "refused"
            if self.patience is not None:
                self.patience -= 1
            if trouble == "page" or (self.patience is not None and self.patience < 0):
                return Answer("<p>Try again</p>")
            return self.page({"webapp.video-detail": {"statusCode": 10204} if trouble == "refused" else {"itemInfo": {"itemStruct": self.item(self.posts[post])}}})
        return self.page({"webapp.user-detail": {"userInfo": {"user": AUTHOR, "stats": {"videoCount": len(self.posts) + self.hidden}}}, "webapp.app-context": {}})

    @staticmethod
    def page(data):
        return Answer(f'<script id="__UNIVERSAL_DATA_FOR_REHYDRATION__" type="application/json">{json.dumps({"__DEFAULT_SCOPE__": data})}</script>')

    @staticmethod
    def item(post):
        item = {"id": post["id"], "createTime": str(post["at"]), "desc": "", "author": AUTHOR}
        if post["photos"]:
            images = [{"imageURL": {"urlList": [f"https://f/{post['id']}/{n}.jpg"]}, "imageWidth": 1, "imageHeight": 1} for n in range(post["photos"])]
            return {**item, "imagePost": {"images": images}}
        return {**item, "video": {"playAddr": f"https://f/{post['id']}/clip.mp4", "format": "mp4"}}

    def take(self, url):
        """Whether a file comes in. A download that is cut off gets so many."""
        if self.budget is not None:
            if self.budget == 0:
                raise KeyboardInterrupt
            self.budget -= 1
        post = url.split("/")[3]
        # The last file of a post is the one that can't be had, so the others are here.
        last = post in self.posts and url.endswith((f"/{self.posts[post]['photos'] - 1}.jpg", ".mp4"))
        return not (last and self.trouble.get(post) == "file")

    # The archive

    def entries(self):
        if not os.path.exists(self.archive):
            return []
        with contextlib.closing(sqlite3.connect(self.archive)) as base:
            return [entry for (entry,) in base.execute("SELECT entry FROM archive")]

    def missing(self):
        held = {}
        for entry in self.entries():
            if found := re.match(r"tiktok(\d+)_\d+_", entry):
                held[found[1]] = held.get(found[1], 0) + 1
        return {post["id"] for post in self.posts.values() if (post["photos"] or not self.photos_only) and held.get(post["id"], 0) < max(1, post["photos"])}

    def noted(self):
        notes = [entry.split("_")[1:3] for entry in self.entries() if entry.startswith(grabberx_tiktok.MISSED)]
        return {post for post, kind in notes if post in self.posts and (kind == "images") == bool(self.posts[post]["photos"])}

    def tip(self):
        return max((int(found[1]) for entry in self.entries() if (found := re.match(r"tiktok(\d+)_\d+_", entry))), default=None)

    # grabberX

    def run(self, since, *, cut=None, breaks=None, shares=1, skips=None, patience=None, says=None):
        """One download of the account. Returns whether it ended well, and whether it looked at every post."""
        saved = lambda: sum(entry[6:7].isdigit() for entry in self.entries())  # noqa: E731
        before = saved()
        self.budget, self.list_ends, self.lists, self.patience = cut, breaks, 0, patience
        self.says = says or self.chance.choice(("nothing", "no", "all", "last page") if self.lies else ("nothing", "no"))
        self.lies -= breaks is not None and self.says in ("all", "last page")
        said = io.StringIO()
        began = self.now
        # With "stop when caught up" the photos and the videos are two downloads after one another (`inOnePass` in command.ts).
        passes = [("images", "extension == 'jpg'"), ("videos", "extension == 'mp4'")]
        passes = passes[:1] if self.photos_only else passes if skips else [(None, "True")]
        done = whole = True
        for takes, wanted in passes:
            already = said.getvalue().count("Every post was looked at")
            codes = [self.start(since, skips, takes, wanted, f"{share}/{shares}", said) for share in range(shares)]
            done = done and not any(codes)
            whole = not any(codes) or said.getvalue().count("Every post was looked at") == already + shares
            if not whole:
                break
        unsure = self.gap or self.since == 0
        if whole and (not unsure or (skips is None and (since is None or (self.since is not None and since <= self.since)))):
            listed = [int(post) for post in re.findall(r"The newest post is (\d+)", said.getvalue())]
            self.gap, self.since, self.whole = False, min(listed, default=self.tip()), True
            self.seen = began
        elif saved() > before:
            self.gap = True
        return done, whole

    def start(self, since, skips, takes, wanted, share, said):
        config.clear()
        tiktok.TiktokExtractor.rehydration_data_cache.clear()
        sys.argv = ["gallery-dl", "--config-ignore", "-R", "0", "-d", self.folder, "--download-archive", self.archive, "-o", "output.mode=null", "--filter", wanted,
                    *(["-T", str(skips)] if skips else []), *(["-o", f"extractor.tiktok.gx-since={since}"] if since is not None else []),
                    *(["-o", f"extractor.tiktok.gx-takes={takes}"] if takes else []), "-o", f"extractor.tiktok.gx-share={share}",
                    f"tt:https://www.tiktok.com/@{NAME}"]
        try:
            with contextlib.redirect_stdout(io.StringIO()), contextlib.redirect_stderr(said):
                return gallery_dl.main() or 0
        except (KeyboardInterrupt, SystemExit) as end:
            return end.code if isinstance(end, SystemExit) and isinstance(end.code, int) else 1

    def stop(self):
        return self.since if self.gap or (self.whole and self.tip()) else None

    def is_above(self, post, stop):
        return int(post) > stop or self.posts[post]["at"] > stop >> 32

    def post(self):
        self.now += self.chance.choice((60, HOUR, 9 * HOUR))
        planned = self.chance.choice((0, 0, 0, 0, HOUR, 5 * DAY))
        post = str(((self.now - planned) << 32) + self.chance.randrange(1, 1 << 20))
        self.posts[post] = {"id": post, "at": self.now, "photos": self.chance.choice((0, 0, 3))}
        if self.chance.random() < 0.1:
            self.trouble[post] = self.chance.choice(("page", "refused", "file"))

    def play(self, steps):
        if self.chance.random() < 0.4:
            # Begins with a list that said too soon that this was all, in an account whose profile counts more than it shows.
            for _ in range(self.chance.choice((20, 40, 70))):
                self.post()
            self.hidden = self.chance.choice((1, 30))
            self.run(None, breaks=self.chance.choice((0, 1, 2)), says="last page", shares=self.chance.choice((1, 1, 3)))
        for _ in range(steps):
            act = self.chance.choice(("post", "post", "update", "update", "update", "days", "heal", "crowd", "gone"))
            if act == "post":
                for _ in range(self.chance.choice((1, 3, 20, 40))):
                    self.post()
                self.pinned = self.chance.choice([None, self.pinned, *list(self.posts)[:20]])
            elif act == "crowd":
                first = self.chance.randrange(len(self.posts) + 1)
                self.trouble.update(dict.fromkeys(list(self.posts)[first:first + self.chance.choice((4, 9, 14))], self.chance.choice(("page", "refused", "file"))))
            elif act == "gone":
                # Some are taken down: the oldest, the newest, or all.
                old, many = sorted(self.posts, key=lambda post: self.posts[post]["at"]), self.chance.choice((1, 5, len(self.posts)))
                for post in old[:many] if self.chance.random() < 0.5 else old[-many:]:
                    del self.posts[post]
                self.pinned = self.pinned if self.pinned in self.posts else None
                self.hidden = self.chance.choice((0, 0, 2, 30))
            elif act == "days":
                self.now += self.chance.choice((HOUR, DAY, 8 * DAY))
            elif act == "heal":
                self.trouble = {post: why for post, why in self.trouble.items() if self.chance.random() < 0.5}
            else:
                self.now += HOUR
                since, new = self.stop(), sum(post["at"] >= self.seen for post in self.posts.values())
                cut = self.chance.choice((None, None, None, 0, 1, 7, 25))
                breaks = self.chance.choice((None, None, None, 0, 1, 2))
                shares = self.chance.choice((1, 1, 1, 3))
                patience = self.chance.choice((None, None, None, 0, 5, 20))
                # Pressed on the Download page: all of the account, until so many files are here.
                skips = self.chance.choice((None, None, 2, 3, 20))
                if self.phone_only:
                    since, skips = None, 5 if self.whole and not self.gap else None
                elif skips:
                    since = None
                if self.chance.random() < 0.3:
                    cut = breaks = patience = None
                _, whole = self.run(since, cut=cut, breaks=breaks, shares=shares, skips=skips, patience=patience)
                # Whatever isn't here and isn't noted down has to be where the next update looks.
                stop = self.stop()
                lost = {post for post in self.missing() - self.noted() if stop and not self.phone_only and not self.is_above(post, stop)}
                assert not lost, f"left behind without a word: {sorted(lost)}"
                if whole:
                    # Those planned ahead make a few of the saved ones look new.
                    room = ceil((new + sum(int(post["id"]) >> 32 < post["at"] for post in self.posts.values())) / PAGE) + 1
                    assert not since or self.gap or self.lists <= room * shares * 2, f"{self.lists} pages for {new} new posts"
        self.trouble = {}
        # In some accounts the end of the list moves: the oldest are taken down all the time, or all but the last.
        kept = self.chance.choice((None, None, None, 1, 0))
        failed = 0
        for _ in range(5 + len(self.posts) // grabberx_tiktok.MAX_AGAIN):
            self.now += 31 * DAY
            if kept is not None:
                self.post()
                self.now += HOUR
                self.trouble = {}
                order = sorted(self.posts, key=lambda post: self.posts[post]["at"])
                for post in order[:kept] if kept else order[:-1]:
                    del self.posts[post]
                self.pinned = None
            # An end that is a true one, though it doesn't look it, is believed on the third day.
            since, skips = (None, 5 if self.whole and not self.gap else None) if self.phone_only else (self.stop(), None)
            failed = 0 if self.run(since, skips=skips)[0] else failed + 1
            assert failed < grabberx_tiktok.LOOKS, "an update without any trouble failed"
        assert not self.missing(), f"never downloaded: {sorted(self.missing())}"


def main():
    global world
    options = argparse.ArgumentParser()
    options.add_argument("--runs", type=int, default=150)
    options.add_argument("--seed", type=int, default=1)
    options.add_argument("--steps", type=int, default=9)
    chosen = options.parse_args()

    tiktok.TiktokExtractor.request = lambda _self, url, **_: world.ask(url)
    tiktok.TiktokExtractor.sleep = lambda *_: None
    job.DownloadJob.download = lambda self, url: world.take(url) and self.pathfmt.fix_extension()
    time.time = lambda: float(world.now) if world else real_time()

    downloads = 0
    for seed in range(chosen.seed, chosen.seed + chosen.runs):
        with tempfile.TemporaryDirectory() as folder:
            # TikTok's page of an account is kept for the run of a program, and each history is one of its own.
            tiktok.TiktokExtractor.rehydration_data_cache.clear()
            world = World(random.Random(seed), folder)
            try:
                world.play(chosen.steps)
            except AssertionError as error:
                print(f"--runs 1 --seed {seed}: {error}")
                return 1
            downloads += len(world.posts)
    print(f"{chosen.runs} histories with {downloads} posts, and none was left behind")
    return 0


if __name__ == "__main__":
    sys.exit(main())
