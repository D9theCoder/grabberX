import { expect, it } from "vitest";
import { fc, holds } from "@grabberx/shared/testing/property";
import { fetchDriveThumbnail, isAllowedDriveThumbnailUrl } from "@/server/drive/client";
import { driveSandbox, signInViaLoopback } from "@/test/fake-drive";
import { listen } from "@/test/kit";

const box = driveSandbox();
const label = fc.stringMatching(/^[a-z][a-z0-9-]{0,8}$/);

holds(
  "the sign-in goes along only to Google's own names, over HTTPS, and to nobody who has such a name inside theirs",
  [label, fc.constantFrom("googleusercontent.com", "googleapis.com"), label],
  (host, google, other) => {
    expect(isAllowedDriveThumbnailUrl(`https://${host}.${google}/t=s220`)).toBe(true);
    for (const url of [
      `http://${host}.${google}/t`, `https://${host}${google}/t`, `https://${host}.${google}.${other}.net/t`, `https://${other}.net/${host}.${google}`,
      `https://${host}.${google}@${other}.net/t`, `https://${other}.net?${host}.${google}`, `ftp://${host}.${google}/t`, `//${host}.${google}/t`, host, "",
    ]) expect([url, isAllowedDriveThumbnailUrl(url)]).toEqual([url, false]);
  },
);

it("a thumbnail link that leads on to another host is not followed there", async () => {
  await signInViaLoopback(box.drive);
  const asked: (string | undefined)[] = [];
  const stranger = await listen((request, response) => {
    asked.push(request.headers.authorization);
    response.end("x");
  });
  const between = await listen((_request, response) => response.writeHead(302, { location: `http://127.0.0.1:${stranger.port}/` }).end());
  const before = process.env.GATHER_DRIVE_API_BASE;
  process.env.GATHER_DRIVE_API_BASE = `http://127.0.0.1:${between.port}`;
  try {
    expect(await fetchDriveThumbnail(`http://127.0.0.1:${between.port}/thumb`)).toBeNull();
    expect(await fetchDriveThumbnail(`http://127.0.0.1:${stranger.port}/thumb`)).toBeNull();
    expect(asked).toEqual([]);
  } finally {
    process.env.GATHER_DRIVE_API_BASE = before;
    await Promise.all([stranger.close(), between.close()]);
  }
});
