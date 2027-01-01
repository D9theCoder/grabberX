import type { Locator, Page } from "@playwright/test";
import { chooseLook, expect, expectNoCrash, flipTwice, LOOKS, solidPng, test, visit, withAccount } from "./helpers";

const html = (page: Page) => page.locator("html");

test("a look and a theme apply at once, are remembered, and are on the page before anything is drawn", async ({ page }) => {
  await page.emulateMedia({ colorScheme: "light" });
  await page.addInitScript(() => {
    new MutationObserver((_, observer) => {
      if (!document.body) return;
      (window as { lookAtBody?: string }).lookAtBody = document.documentElement.dataset.look ?? "classic";
      observer.disconnect();
    }).observe(document, { childList: true, subtree: true });
  });
  await visit(page, "/settings");
  const look = page.getByRole("radiogroup", { name: "Look" });
  const nav = page.getByRole("navigation", { name: "Main" });
  await expect(look.getByRole("radio", { name: "Classic" })).toBeChecked();
  await expect(html(page)).not.toHaveAttribute("data-look");
  for (const [name, value] of [["Liquid Glass", "glass"], ["shadcn", "shadcn"]] as const) {
    await look.getByRole("radio", { name }).click();
    await expect(html(page)).toHaveAttribute("data-look", value);
    if (value === "glass") await expect(nav).toHaveCSS("position", "fixed");
    else await expect(page.locator("[data-slot=sidebar]").first()).toBeVisible();
    await page.reload();
    expect(await page.evaluate(() => (window as { lookAtBody?: string }).lookAtBody)).toBe(value);
    await expect(look.getByRole("radio", { name })).toBeChecked();
  }
  await look.getByRole("radio", { name: "Classic" }).click();
  await expect(html(page)).not.toHaveAttribute("data-look");
  await expect(nav).toHaveCSS("position", "sticky");

  await expect(html(page)).toHaveAttribute("data-theme", "light");
  await page.getByRole("button", { name: "Switch to dark mode" }).click();
  await expect(html(page)).toHaveAttribute("data-theme", "dark");
  // The switch cross-fades; the new colors are in place once the transition settles.
  await expect.poll(() => page.evaluate(() => getComputedStyle(document.body).backgroundColor)).toBe("rgb(28, 28, 30)");
  await page.reload();
  await expect(html(page)).toHaveAttribute("data-theme", "dark");
  await page.getByRole("button", { name: "Switch to light mode" }).click();
  await expect(html(page)).toHaveAttribute("data-theme", "light");
});

test("the server's first answer already has the look's controls", async ({ page, context, baseURL }) => {
  const answer = async (look: string) => {
    await context.addCookies([{ name: "gather-look", value: look, url: baseURL! }]);
    return (await page.request.get("/library")).text();
  };
  // An empty library has no controls to look for.
  await withAccount("e2e_first_answer", { "Image/1800000000000000100_1.png": solidPng() }, async () => {
    expect(await answer("glass")).toContain("data-glass-host");
    const shadcn = await answer("shadcn");
    expect(shadcn).toContain('data-slot="button"');
    expect(shadcn).not.toContain("data-glass-host");
  });
});

for (const look of ["glass", "shadcn"] as const) {
  test(`tabs, switches, menus, questions and the viewer work in ${look}`, async ({ page }) => {
    const account = `e2e_look_${look}`;
    await withAccount(account, { "Image/1800000000000000101_1.png": solidPng(), "Image/1800000000000000102_1.png": solidPng(160, 120, [90, 130, 140]) }, async () => {
      await chooseLook(page, look);
      await visit(page, "/settings");
      const theme = page.getByRole("radiogroup", { name: "Theme" });
      await theme.getByRole("radio", { name: "Dark" }).click();
      await expect(html(page)).toHaveAttribute("data-theme", "dark");
      await page.getByRole("tab", { name: "Downloads" }).click();
      await expect(page.getByRole("tab", { name: "Downloads" })).toHaveAttribute("aria-selected", "true");
      // Not the schedule: specs share one server, and two of them at it could leave it on.
      await flipTwice(page.getByRole("switch", { name: "Update quiet accounts less often" }));

      await visit(page, "/library");
      await expect(page.getByRole("button", { name: /^(Updates|Checking for updates)/ })).toBeVisible();
      await page.locator(`[data-album-id="${account}"]`).click({ button: "right" });
      await expect(page.getByRole("menuitem", { name: "Open", exact: true })).toBeVisible();
      const groundOf = (part: Locator) => part.evaluate((element) => getComputedStyle(element).backgroundColor);
      const menuGround = await groundOf(page.getByRole("menu"));
      await page.keyboard.press("Escape");
      await expect(page.getByRole("menu")).toHaveCount(0);

      await visit(page, `/library/${account}`);
      // The viewer covers the floating sidebar.
      await page.locator("[data-index='0']").click();
      await expect(page.getByRole("dialog")).toBeVisible();
      await expect.poll(() => page.evaluate(() => document.elementFromPoint(60, 400)?.closest("[role=dialog]") !== null)).toBe(true);
      // The question has the page's colours: in the dark viewer it would write in light on white.
      const question = page.getByRole("alertdialog");
      await page.keyboard.press("Delete");
      await expect(question).toBeVisible();
      expect(await question.evaluate((element) => element.closest("[data-viewer]") === null)).toBe(true);
      await page.keyboard.press("Escape");
      await expect(question).toHaveCount(0);
      await page.getByRole("button", { name: "Close (Esc)" }).click();
      await expect(page.getByRole("dialog")).toHaveCount(0);

      await page.getByRole("button", { name: "Select", exact: true }).filter({ hasText: "Select" }).click();
      await page.locator("[data-index='0']").click();
      const selection = page.getByRole("toolbar", { name: "Selection" });
      // What removes has its own piece of glass.
      if (look === "glass") {
        expect(await selection.getByRole("button", { name: "Delete" }).evaluate((button) => button.closest("[data-glass-host]")!.querySelectorAll("button").length)).toBe(1);
      }
      await selection.getByRole("button", { name: "Delete" }).click();
      await expect(question).toContainText("Delete");
      if (look === "glass") {
        const answer = question.getByRole("button", { name: "Delete" });
        await expect(answer).toHaveCSS("background-color", /^rgb\((215, 0, 21|255, 69, 58)\)$/);
      }
      if (look === "glass") {
        // As solid as the right-click menu: nothing of the page shows through the words.
        expect(await groundOf(question.locator("[data-pane-ground]"))).toBe(menuGround);
        // The focus rings round its buttons are nothing to scroll to.
        expect(await question.locator("[data-pane-scroll]").evaluate((part) => part.scrollHeight - part.clientHeight)).toBe(0);
        expect(menuGround).toMatch(/^rgb\(/);
      }
      await question.getByRole("button", { name: "Cancel" }).click();
      await expect(question).toHaveCount(0);
      await expect(selection).toBeVisible();
    });
  });
}

for (const look of LOOKS) {
  test(`the viewer covers the window, a button's menu hangs from it, and Search has no motion, in ${look}`, async ({ page }) => {
    const account = `e2e_over_${look}`;
    await withAccount(account, { "Image/1800000000000000101_1.png": solidPng(), "Image/1800000000000000102_1.png": solidPng(160, 120, [90, 130, 140]) }, async () => {
      await page.emulateMedia({ reducedMotion: "no-preference" });
      await chooseLook(page, look);
      await page.addInitScript(() => localStorage.setItem("gather-theme", "light"));

      const hangs = async (button: Locator) => {
        await button.click();
        const menu = page.getByRole("menu");
        await expect(menu).toBeVisible();
        await expect(async () => {
          const [from, to] = [(await button.boundingBox())!, (await menu.boundingBox())!];
          const [left, right] = [Math.abs(from.x - to.x), Math.abs(from.x + from.width - to.x - to.width)];
          expect(Math.min(left, right)).toBeLessThanOrEqual(1);
        }).toPass();
        await expect(button).toHaveAttribute("aria-expanded", "true");
        await page.keyboard.press("Escape");
        await expect(menu).toHaveCount(0);
      };
      await visit(page, "/library");
      await hangs(page.getByRole("button", { name: "More", exact: true }));
      await page.keyboard.press("Control+k");
      const search = page.getByRole("dialog", { name: "Search" });
      await expect(search).toBeVisible();
      expect(await search.evaluate((dialog) =>
        [dialog, ...(dialog.previousElementSibling ? [dialog.previousElementSibling] : [])].every((part) => {
          const { transitionDuration, animationName } = getComputedStyle(part);
          return animationName === "none" && transitionDuration.split(", ").every((time) => time === "0s");
        }),
      )).toBe(true);
      await page.keyboard.press("Escape");

      await visit(page, `/library/${account}`);
      await hangs(page.getByRole("button", { name: "More actions" }));
      await page.locator("[data-index='0']").click();
      await expect(page.getByRole("dialog")).toBeVisible();
      await expect.poll(() => page.evaluate(() => [[60, 30], [20, 400], [100, 700]].every(([x, y]) => document.elementFromPoint(x!, y!)?.closest("[role=dialog]")))).toBe(true);
      // Dark over the dark viewer, in a light app too. The kit's glass has to be told.
      await page.keyboard.press("Delete");
      const question = page.getByRole("alertdialog");
      await expect(question).toContainText("Delete this photo?");
      const light = (name: string) => question.evaluate((element, of) => getComputedStyle(element).getPropertyValue(of).trim(), name);
      expect(await light("--color-ink")).not.toBe(await page.evaluate(() => getComputedStyle(document.documentElement).getPropertyValue("--color-ink").trim()));
      if (look === "glass") expect(await light("--glass-tint")).toBe("#1c1c1e");
      await expectNoCrash(page);
    });
  });
}

/** Says that a graphics card draws, so that the glass is drawn in WebGL here too. */
const claimGraphicsCard = (page: Page) =>
  page.addInitScript(() => {
    const real = WebGL2RenderingContext.prototype.getParameter;
    WebGL2RenderingContext.prototype.getParameter = function (name: number) {
      return name === 0x9246 ? "a graphics card" : (real.call(this, name) as unknown);
    };
  });

test("glass is plain without a graphics card, and every type is drawn with one", async ({ page, context, baseURL }) => {
  // The browser of these tests draws on the processor, which takes the shader many seconds.
  test.setTimeout(240_000);
  const problems: string[] = [];
  page.on("console", (message) => /shader failed|failed to compile/.test(message.text()) && problems.push(message.text()));
  await context.addCookies([{ name: "gather-look", value: "glass", url: baseURL! }]);
  await chooseLook(page, "glass");
  // The Glass group's sample is glass in every type.
  await visit(page, "/settings");
  const drawn = page.locator("[data-glass-ready]");
  await expect(page.locator("[data-glass-host]").first()).toBeVisible();
  await expect(drawn).toHaveCount(0);

  await claimGraphicsCard(page);
  for (const surface of ["hybrid", "liquid", "frosted"]) {
    await context.addCookies([{ name: "gather-glass", value: encodeURIComponent(JSON.stringify({ surface })), url: baseURL! }]);
    await page.goto("/settings");
    await expect(drawn.first(), surface).toBeVisible({ timeout: 90_000 });
  }
  expect(problems).toEqual([]);
});

test("a list opens at once while its glass is still being compiled", async ({ page, context, baseURL }) => {
  // With an empty shader cache that takes Direct3D half a minute, in which the window stood still.
  test.setTimeout(240_000);
  await context.addCookies([{ name: "gather-look", value: "glass", url: baseURL! }]);
  await chooseLook(page, "glass");
  await claimGraphicsCard(page);
  await page.addInitScript(() => {
    const COMPLETION_STATUS = 0x91b1;
    const gl = WebGL2RenderingContext.prototype;
    const lists = new WeakSet<object>();
    const { shaderSource, attachShader, getProgramParameter, getExtension } = gl;
    // The browser of these tests can't compile beside the page, so it is told that it can.
    gl.getExtension = function (name: string) {
      return name === "KHR_parallel_shader_compile" ? { COMPLETION_STATUS_KHR: COMPLETION_STATUS } : (getExtension.call(this, name) as unknown);
    } as typeof getExtension;
    gl.shaderSource = function (shader, source) {
      if (source.includes("#define BLOB\n")) lists.add(shader);
      shaderSource.call(this, shader, source);
    };
    gl.attachShader = function (program, shader) {
      if (lists.has(shader)) lists.add(program);
      attachShader.call(this, program, shader);
    };
    gl.getProgramParameter = function (program: WebGLProgram, name: number) {
      return name === COMPLETION_STATUS ? !lists.has(program) : (getProgramParameter.call(this, program, name) as unknown);
    };
  });
  await withAccount("e2e_list", { "Image/1800000000000000304_1.png": solidPng() }, async () => {
    for (const [path, name, choice] of [["/library", "Sort accounts", "Name"], ["/settings", "Cookies from", "Firefox"]] as const) {
      await page.goto(path);
      const picker = page.getByRole("combobox", { name });
      for (const open of [() => picker.click({ timeout: 90_000 }), () => picker.press("ArrowDown")]) {
        await open();
        const list = page.locator("[data-picker-list]");
        await expect(list, path).toBeVisible();
        await list.getByRole("option", { name: choice, exact: true }).click();
        await expect(list).toHaveCount(0);
        await expect(picker).toContainText(choice);
      }
    }
  });
});

/** What is made of glass although it lies on a page or in a dialog. A painted control (`data-flat`) only moves like it. A switch, a slider and a segmented control's pill are glass only while held. */
const glassOnThePage = (page: Page) =>
  page.evaluate(() =>
    [...document.querySelectorAll("main [data-glass-host], [role=dialog] [data-glass-host], [role=alertdialog] [data-glass-host]")]
      .filter((host) => !host.closest("[data-toolbar], [data-viewer], [role=tablist], [data-flat]"))
      // The Glass group's sample, which lies over colour to show what the settings do.
      .filter((host) => !host.matches("[aria-label='Preview buttons']") && host.textContent?.trim() !== "Preview")
      .filter((host) => host.getAttribute("role") !== "radiogroup" || host.querySelectorAll(":scope > canvas").length > 1)
      .map((host) => host.getAttribute("aria-label") ?? host.querySelector("input")?.getAttribute("aria-label") ?? host.textContent),
  );

test("controls on a page and in a dialog are painted, in every type of glass", async ({ page, context, baseURL }) => {
  await chooseLook(page, "glass");
  for (const surface of ["hybrid", "liquid", "frosted"]) {
    await context.addCookies([
      { name: "gather-look", value: "glass", url: baseURL! },
      { name: "gather-glass", value: encodeURIComponent(JSON.stringify({ surface })), url: baseURL! },
    ]);
    for (const path of ["/", "/library?view=search", "/library?view=storage", "/history", "/settings", "/settings?tab=downloads", "/settings?tab=motion", "/settings/videos", "/settings?tab=storage"]) {
      await visit(page, path);
      expect(await glassOnThePage(page), `${surface} ${path}`).toEqual([]);
    }
    await page.getByRole("button", { name: /^Limit for thumbnails/i }).click();
    const dialog = page.getByRole("dialog");
    await expect(dialog.getByRole("button", { name: "Cancel" })).toBeVisible();
    expect(await glassOnThePage(page), `${surface} dialog`).toEqual([]);
    // Its field is ours, so its clear button is too.
    const size = dialog.getByRole("textbox", { name: "Or type a size (GB)" });
    await expect(size).not.toHaveValue("");
    await dialog.getByRole("button", { name: "Clear", exact: true }).click();
    await expect(size).toHaveValue("");
    await expect(size).toBeFocused();
    await dialog.getByRole("button", { name: "Cancel" }).click();
    await expect(dialog).toHaveCount(0);

    // What floats is still glass. An empty library has no toolbar.
    await withAccount("e2e_painted", { "Image/1800000000000000301_1.png": solidPng() }, async () => {
      await visit(page, "/library");
      await expect(page.locator("[data-toolbar] [data-glass-host]").first()).toBeVisible();
    });
  }
});

test("the tab bar of Settings covers what scrolls under it before its glass is drawn", async ({ page, context, baseURL }) => {
  await chooseLook(page, "glass");
  for (const surface of ["hybrid", "liquid", "frosted"]) {
    await context.addCookies([
      { name: "gather-look", value: "glass", url: baseURL! },
      { name: "gather-glass", value: encodeURIComponent(JSON.stringify({ surface })), url: baseURL! },
    ]);
    await visit(page, "/settings");
    const bar = page.getByRole("tablist", { name: "Settings" });
    await expect(bar).not.toHaveAttribute("data-glass-ready");
    const cover = await bar.evaluate((element) => {
      const context2d = document.createElement("canvas").getContext("2d")!;
      context2d.fillStyle = getComputedStyle(element).backgroundColor;
      context2d.fillRect(0, 0, 1, 1);
      return context2d.getImageData(0, 0, 1, 1).data[3]! / 255;
    });
    expect(cover, surface).toBeGreaterThan(0.6);
    // It stays in place, over the fade, however far the page has gone.
    await page.mouse.move(600, 400);
    await page.mouse.wheel(0, 900);
    await expect.poll(() => page.evaluate(() => scrollY)).toBeGreaterThan(300);
    expect((await bar.boundingBox())!.y).toBeLessThan(20);
    await expect(page.locator("[data-toolbar]", { has: bar })).toHaveCount(1);
  }
});

test("a page's top buttons are glass in every type, with no ground under them, and the glass can see the tiles", async ({ page, context, baseURL }) => {
  await chooseLook(page, "glass");
  // What came in before the app was first opened is never new.
  await visit(page, "/library");
  const account = "e2e_page_bar";
  const posts = Object.fromEntries(Array.from({ length: 24 }, (_, n) => [`Image/18000000000000004${String(n).padStart(2, "0")}_1.png`, solidPng(160, 120, [40 + n * 8, 90, 140])]));
  await withAccount(account, posts, async () => {
    const paged = ["/new", "/library?view=search", "/library?view=storage", "/library?view=duplicates", "/library?view=album&id=nothinghere", `/library?view=similar&account=${account}&path=Image/1800000000000000400_1.png`, "/settings/videos"];
    for (const surface of ["hybrid", "liquid", "frosted"]) {
      await context.addCookies([
        { name: "gather-look", value: "glass", url: baseURL! },
        { name: "gather-glass", value: encodeURIComponent(JSON.stringify({ surface })), url: baseURL! },
      ]);
      for (const path of [...paged, "/library", `/library/${account}`]) {
        await visit(page, path);
        const bars = page.locator("[data-toolbar]");
        await expect(bars.first(), `${surface} ${path}`).toBeAttached();
        expect(await bars.evaluateAll((all) => all.map((bar) => getComputedStyle(bar, "::before").content).filter((content) => content !== "none")), `${surface} ${path}: a ground under a toolbar`).toEqual([]);
        if (!paged.includes(path)) continue;
        const buttons = page.locator("[data-toolbar=page] :is(a, button)");
        await expect(buttons.first()).toBeVisible();
        expect(await buttons.evaluateAll((all) => all.filter((button) => !button.closest("[data-glass-host]") || button.closest("[data-flat]")).map((button) => button.textContent || button.getAttribute("aria-label"))), `${surface} ${path}: flat`).toEqual([]);
      }
    }

    // The kit leaves a box that lies outside the glass out of its picture, and all in it: a box of no height around the tiles hid them all.
    await visit(page, "/new");
    await expect(page.locator("button[data-index]").first()).toBeVisible();
    expect(
      await page.locator("button[data-index]").first().evaluate((tile) => {
        const flat: string[] = [];
        for (let box = tile.parentElement; box && box.tagName !== "MAIN"; box = box.parentElement) {
          if (getComputedStyle(box).display !== "contents" && box.getBoundingClientRect().height === 0) flat.push(box.tagName);
        }
        return flat;
      }),
    ).toEqual([]);

    // A tile reached with the keys is never under the floating buttons.
    await page.setViewportSize({ width: 900, height: 500 });
    const under = () => page.evaluate(() => document.querySelector("[data-toolbar=page]")!.getBoundingClientRect().bottom - document.activeElement!.getBoundingClientRect().top);
    await page.locator("button[data-index='0']").focus();
    for (const key of [...Array<string>(6).fill("ArrowDown"), ...Array<string>(6).fill("ArrowUp")]) {
      await page.keyboard.press(key);
      await expect.poll(under, key).toBeLessThanOrEqual(1);
    }
  });
});

test("every control of a toolbar takes the mouse, and so does every choice of a list or menu opened from it", async ({ page }) => {
  await chooseLook(page, "glass");
  const account = "e2e_bar_mouse";
  const files = { "Image/1800000000000000501_1.png": solidPng(), "Image/1800000000000000502_1.png": solidPng() };
  await withAccount(account, files, async () => {
    for (const path of ["/library", `/library/${account}`, "/new", "/library?view=search", "/library?view=storage"]) {
      await visit(page, path);
      const deaf = page.locator("[data-toolbar] :is(a, button, input, [role=tab], [role=radio]):not(:disabled)");
      expect(
        await deaf.evaluateAll((all) => all.filter((control) => getComputedStyle(control).pointerEvents === "none" && !control.closest("[aria-hidden=true], [inert]")).map((control) => control.getAttribute("aria-label") ?? control.textContent)),
        path,
      ).toEqual([]);

      const openers = page.locator("[data-toolbar] :is([aria-haspopup=listbox], [aria-haspopup=menu]):not(:disabled)");
      for (const opener of await openers.all()) {
        await opener.click();
        const choice = page.locator(":is([role=option], [role^=menuitem]):not([aria-disabled=true]):visible").last();
        await choice.click({ trial: true });
        await page.keyboard.press("Escape");
        await expect(opener).toHaveAttribute("aria-expanded", "false");
      }
    }

    await visit(page, "/library");
    const sort = page.locator("[data-toolbar]").getByRole("combobox", { name: /^Sort/ });
    await sort.click();
    await page.getByRole("option", { name: "Name" }).click();
    await expect(sort).toContainText("Name");
    const more = page.getByRole("button", { name: "More", exact: true });
    for (const wanted of ["4 per row", "Fit window"]) {
      await more.click();
      await page.getByRole("menuitemradio", { name: wanted }).click();
      await more.click();
      await expect(page.getByRole("menuitemradio", { checked: true })).toHaveText(wanted);
      await page.keyboard.press("Escape");
    }
  });
});

test("glass follows Windows' transparency only when told to", async ({ page, context, baseURL }) => {
  await context.addCookies([{ name: "gather-look", value: "glass", url: baseURL! }]);
  await chooseLook(page, "glass");
  const devtools = await context.newCDPSession(page);
  await devtools.send("Emulation.setEmulatedMedia", { features: [{ name: "prefers-reduced-transparency", value: "reduce" }] });
  await visit(page, "/settings");
  const ground = () => page.getByRole("tablist", { name: "Settings" }).evaluate((element) => getComputedStyle(element).backdropFilter);
  const follow = page.getByRole("switch", { name: "Follow Windows' transparency" });
  await expect(follow).not.toBeChecked();
  await expect.poll(ground).toContain("blur");
  await follow.click();
  await expect.poll(ground).toBe("none");
  // A segmented control keeps its own track, or the chosen part would not stand out.
  await expect(page.getByRole("radiogroup", { name: "Glass type" })).not.toHaveCSS("background-color", "rgb(255, 255, 255)");
});

test("the glass settings are there in Liquid Glass only, and are kept", async ({ page, context, baseURL }) => {
  const style = page.getByRole("radiogroup", { name: "Style" });
  await visit(page, "/settings");
  await expect(style).toHaveCount(0);

  await context.addCookies([{ name: "gather-look", value: "glass", url: baseURL! }]);
  await chooseLook(page, "glass");
  await visit(page, "/settings");
  const reset = page.getByRole("button", { name: "Reset" });
  const limit = page.getByRole("switch", { name: "Limit glass to about 60 fps" });
  const tempo = page.getByRole("radiogroup", { name: "Motion speed" });
  const tint = () => page.evaluate(() => document.documentElement.style.getPropertyValue("--glass-tint"));
  const standard = style.getByRole("radio", { name: "Standard" });
  await expect(standard).toBeChecked();
  await expect(limit).not.toBeChecked();
  await expect(reset).toBeDisabled();

  // Each type of glass has settings of its own, and a style is the same style in both.
  const type = page.getByRole("radiogroup", { name: "Glass type" });
  const frost = page.getByRole("slider", { name: "Frost", exact: true });
  await expect(type.getByRole("radio", { name: "Hybrid" })).toBeChecked();
  await style.getByRole("radio", { name: "Soft" }).click();
  await expect(frost).toHaveValue("160");
  // Hybrid is coloured over its own tone, not with the kit's tint, which would turn it dark under dark words.
  await page.getByRole("radio", { name: "Pink" }).click();
  expect(await tint()).toBe("");
  await type.getByRole("radio", { name: "Liquid" }).click();
  await expect(style.getByRole("radio", { name: "Soft" })).toBeChecked();
  await expect(frost).toHaveCount(0);
  await expect(page.getByRole("radiogroup", { name: "Bend shape" })).toBeVisible();
  const blur = page.getByRole("slider", { name: "Blur", exact: true });
  await expect(blur).toHaveValue("12");
  await page.getByRole("radio", { name: "Pink" }).click();
  await limit.click();
  await expect(limit).toBeChecked();
  await tempo.getByRole("radio", { name: "Quick" }).click();
  await expect(html(page)).toHaveAttribute("data-glass-tempo", "quick");
  await expect.poll(tint).toBe("#ff375f");

  // The server draws the page with the saved values, so no control moves after it appears.
  expect(await (await page.request.get("/settings")).text()).toContain('aria-checked="true" aria-label="Pink"');
  await page.reload();
  await page.waitForLoadState("networkidle");
  await expect(style.getByRole("radio", { name: "Soft" })).toBeChecked();
  await expect(page.getByRole("radio", { name: "Pink" })).toBeChecked();
  await expect(limit).toBeChecked();

  await expect(type.getByRole("radio", { name: "Liquid" })).toBeChecked();

  // Reset is for how the glass looks, not for which it is.
  await reset.click();
  await expect(type.getByRole("radio", { name: "Liquid" })).toBeChecked();
  await expect(standard).toBeChecked();
  await expect(blur).toHaveValue("0");
  await expect(limit).not.toBeChecked();
  await expect(html(page)).not.toHaveAttribute("data-glass-tempo");
  expect(await tint()).toBe("");

  // Frosted is made as Hybrid is, so it has the same settings.
  await type.getByRole("radio", { name: "Frosted" }).click();
  await expect(frost).toHaveValue("100");
  await expect(blur).toHaveCount(0);
});

test("a picker on a page is painted and opens the kit's list, a dialog ends on whole pixels", async ({ page, context, baseURL }) => {
  await context.addCookies([{ name: "gather-look", value: "glass", url: baseURL! }]);
  await chooseLook(page, "glass");
  // An odd width: centred in it by its margins alone, a dialog lies half a pixel off.
  await page.setViewportSize({ width: 1181, height: 801 });
  await visit(page, "/settings?tab=downloads");
  const picker = page.getByRole("combobox", { name: "Stories in updates" });
  await expect(page.locator("[data-flat]").filter({ has: picker })).toHaveCount(1);
  await picker.click();
  const choice = page.getByRole("option", { name: "Never" });
  await expect(choice).toBeVisible();
  await expect(page.locator("[data-picker-list]")).toHaveCount(0);
  await page.keyboard.press("Escape");
  await expect(choice).toBeHidden();

  await visit(page, "/settings?tab=storage");
  await page.getByRole("button", { name: /^Limit for thumbnails/i }).click();
  const box = (await page.getByRole("dialog").boundingBox())!;
  for (const side of [box.x, box.y, box.width, box.height]) expect(side).toBeCloseTo(Math.round(side), 2);
});

test("bars, and what opens or arrives over the page, are glass in every type", async ({ page, context, baseURL }) => {
  await chooseLook(page, "glass");
  for (const surface of ["hybrid", "liquid", "frosted"]) {
    await context.addCookies([
      { name: "gather-look", value: "glass", url: baseURL! },
      { name: "gather-glass", value: encodeURIComponent(JSON.stringify({ surface })), url: baseURL! },
    ]);
    await visit(page, "/settings");
    // One canvas is the lens, which every type has. The other is the bar.
    await expect(page.getByRole("tablist", { name: "Settings" }).locator(":scope > canvas"), surface).toHaveCount(2);
    await page.getByRole("button", { name: "About Glass type" }).click();
    await expect(page.locator("[data-info][data-glass-host]"), surface).toBeVisible();
    await page.keyboard.press("Escape");
    await page.getByRole("button", { name: /^Updates/ }).click();
    await expect(page.locator("[data-glass-host][aria-label=Updates]"), surface).toBeVisible();

    await withAccount("e2e_bars", { "Image/1800000000000000302_1.png": solidPng() }, async () => {
      await visit(page, "/library");
      const views = page.locator("[data-toolbar] [role=radiogroup]").first();
      await expect(views).toBeVisible();
      expect(await views.evaluate((group) => (group.closest("[data-toolbar] [data-glass-host]:not([role])") ?? group).querySelectorAll("canvas").length), surface).toBeGreaterThan(1);
    });
  }
});

test("the chosen tab of a glass bar has a solid colour, and its label takes its colour at once", async ({ page, context, baseURL }) => {
  // The kit's lens takes both from the page as it starts to move: without the alpha a see-through black is black.
  await chooseLook(page, "glass");
  await context.addCookies([
    { name: "gather-look", value: "glass", url: baseURL! },
    { name: "gather-glass", value: encodeURIComponent(JSON.stringify({ surface: "liquid" })), url: baseURL! },
  ]);
  await withAccount("e2e_chosen", { "Image/1800000000000000303_1.png": solidPng() }, async () => {
    for (const theme of ["light", "dark"] as const) {
      await page.emulateMedia({ colorScheme: theme });
      for (const path of ["/library", "/settings"]) {
        await visit(page, path);
        const chosen = page.locator("[data-toolbar] [data-glass-highlight]").first();
        await expect(chosen).toBeAttached();
        expect(await chosen.evaluate((pill) => getComputedStyle(pill).backgroundColor), `${path}, ${theme}`).not.toMatch(/rgba|\/|transparent/);
      }
      const label = page.getByRole("radiogroup", { name: "Style" }).getByRole("radio", { name: "Clear" });
      expect(await label.evaluate((option) => getComputedStyle(option).transitionProperty), theme).toBe("none");
    }
  });
});

test("on a page a button has no line round it and a field has one, and the light page is not white", async ({ page, context, baseURL }) => {
  await context.addCookies([{ name: "gather-look", value: "glass", url: baseURL! }]);
  await chooseLook(page, "glass");
  await page.emulateMedia({ colorScheme: "light" });
  await visit(page, "/settings?tab=downloads");
  await expect(html(page)).toHaveCSS("background-color", "rgb(247, 247, 249)");
  const clear = /, 0\)$|\/ 0\)$|transparent/;
  const line = (part: Locator) => part.evaluate((element) => getComputedStyle(element).borderTopColor);
  const picker = page.getByRole("combobox", { name: "Stories in updates" });
  const edge = (part: Locator) => part.evaluate((element) => getComputedStyle(element).outlineStyle);
  expect(await line(picker)).toMatch(clear);
  expect(await edge(picker)).toBe("none");
  expect(await line(page.locator("#panel-downloads span:has(> input)").first())).not.toMatch(clear);
  await page.emulateMedia({ colorScheme: "light", contrast: "more" });
  expect(await edge(picker)).toBe("solid");
});

test("a list and a tip that open in a dialog lie over it, in every look", async ({ page, context, baseURL }) => {
  const onTop = (part: Locator) =>
    part.evaluate((element) => {
      const box = element.getBoundingClientRect();
      return [0.1, 0.5, 0.9].every((share) => element.contains(document.elementFromPoint(box.x + box.width / 2, box.y + box.height * share)));
    });
  await withAccount("e2e_in_dialog", { "Image/holiday.png": solidPng() }, async () => {
    for (const look of LOOKS) {
      await context.addCookies([{ name: "gather-look", value: look, url: baseURL! }]);
      await chooseLook(page, look);
      await visit(page, "/library/e2e_in_dialog");
      await page.getByRole("button", { name: /^Set account/ }).first().click();
      const dialog = page.getByRole("dialog", { name: /^Set account of/ });
      await dialog.getByRole("button", { name: "About Set account" }).click();
      await expect.poll(() => onTop(page.locator("[data-info]")), look).toBe(true);
      await page.keyboard.press("Escape");
      await expect(page.locator("[data-info]")).toBeHidden();

      await dialog.getByRole("combobox", { name: "Site" }).click();
      await expect.poll(() => onTop(page.getByRole("listbox")), look).toBe(true);
      await page.getByRole("option", { name: "Pixiv" }).click();
      await expect(dialog.getByRole("combobox", { name: "Site" }), look).toContainText("Pixiv");
      await expect(dialog, look).toBeVisible();
    }
  });
});
