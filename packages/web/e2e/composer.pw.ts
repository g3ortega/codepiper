import { expect, type Locator, type Page, test, type WebSocketRoute } from "@playwright/test";

const time = "2026-01-02T03:04:05Z";
const session = {
  id: "fixture",
  provider: "codex",
  status: "RUNNING",
  cwd: "/tmp/project",
  createdAt: time,
  updatedAt: time,
};
const png = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=",
  "base64"
);
const image = (name: string) => ({ name, mimeType: "image/png", buffer: png });

test.use({ hasTouch: true, viewport: { width: 360, height: 640 } });

const pasteImages = (target: Locator, names: string[], text = "") =>
  target.evaluate(
    (el, { base64, names, text }) => {
      const transfer = new DataTransfer();
      if (text) transfer.setData("text/plain", text);
      const binary = Uint8Array.from(atob(base64), (c) => c.charCodeAt(0));
      for (const name of names) transfer.items.add(new File([binary], name, { type: "image/png" }));
      const paste = new ClipboardEvent("paste", {
        bubbles: true,
        clipboardData: transfer,
        cancelable: true,
      });
      if (!paste.clipboardData?.files.length)
        Object.defineProperty(paste, "clipboardData", { value: transfer });
      return el.dispatchEvent(paste);
    },
    { base64: png.toString("base64"), names, text }
  );

interface ResponseFailure {
  status: number;
  error: string;
  textDelivered?: boolean;
}

async function fixture(page: Page) {
  const requests: { text: string; newline: boolean }[] = [];
  const uploads: string[] = [];
  const failures: ResponseFailure[] = [];
  let failUpload = 0;
  const raw: string[] = [];
  /** Everything that reached the terminal, in order. */
  const order: string[] = [];
  const topic = `session:${session.id}:events`;
  let events: WebSocketRoute | undefined;
  await page.routeWebSocket("**/ws", (socket) => {
    socket.onMessage((message) => {
      const frame = JSON.parse(String(message));
      if (frame.op === "subscribe" && frame.topic === topic) events = socket;
      if (!/^pty_(input|paste|key)$/.test(frame.op)) return;
      raw.push(frame.key ?? frame.data ?? frame.op);
      order.push(frame.key ?? frame.data ?? frame.op);
    });
  });
  await page.route("https://**", (route) => route.abort());
  await page.route("**/api/**", (route) => {
    const request = route.request();
    const { pathname } = new URL(request.url());
    if (pathname.endsWith("/upload-image")) {
      const name =
        request
          .postDataBuffer()
          ?.toString("latin1")
          .match(/filename="([^"]+)"/)?.[1] ?? "missing";
      uploads.push(name);
      if (uploads.length === failUpload)
        return route.fulfill({ status: 503, json: { error: "Upload failed" } });
      return route.fulfill({ json: { path: `/tmp/upload/${uploads.length}.png`, filename: name } });
    }
    if (pathname.endsWith("/send")) {
      requests.push(request.postDataJSON());
      order.push(request.postDataJSON().text);
      const failure = failures.shift();
      if (failure)
        return failure.status
          ? route.fulfill({ status: failure.status, json: failure })
          : route.abort();
      return route.fulfill({ json: { success: true } });
    }
    const responses: Record<string, unknown> = {
      "/api/auth/status": { authenticated: true, setupRequired: false, mfaEnabled: true },
      "/api/settings/daemon": { settings: {} },
      "/api/notifications/counts": { counts: { totalUnread: 0, bySession: {} } },
      "/api/notifications/read": { ok: true },
      "/api/sessions": { sessions: [session] },
      "/api/sessions/fixture": { session },
      "/api/sessions/fixture/git/status": { status: [], branch: "main" },
      "/api/sessions/fixture/policy-sets": { policySets: [] },
      "/api/sessions/fixture/effective-policies": { policies: [] },
      "/api/sessions/fixture/output": { output: "Ready" },
      "/api/sessions/fixture/terminal/mode": { output: "Ready" },
      "/api/providers": { providers: [] },
    };
    if (pathname in responses) return route.fulfill({ json: responses[pathname] });
    return route.fulfill({ status: 404, json: { error: "Unavailable in fixture" } });
  });
  await page.goto("/sessions/fixture");
  const bar = page.getByRole("region", { name: "Message composer" });
  const message = bar.getByRole("textbox", { name: "Message" });
  await expect(message.or(page.getByTitle("Write a message, with images"))).toBeVisible();
  const button = (name: string) => bar.getByRole("button", { name, exact: true });
  const picker = bar.locator('input[type="file"]');
  return {
    bar,
    message,
    button,
    picker,
    requests,
    uploads,
    failures,
    raw,
    order,
    async changeMode(mode: "scroll" | "search" | "interactive") {
      await expect.poll(() => !!events).toBe(true);
      events?.send(
        JSON.stringify({
          topic,
          data: { type: "terminal_mode_change", sessionId: session.id, mode },
        })
      );
    },
    failAt: (i: number) => {
      failUpload = i;
    },
  };
}

/** Requests to `url` wait until the test lets them go. */
async function hold(page: Page, url: string) {
  let release!: () => void;
  const stalled = new Promise<void>((resolve) => {
    release = resolve;
  });
  await page.route(url, async (route) => {
    await stalled;
    await route.fallback();
  });
  return release;
}

/** The wheel moves the terminal into its history and back to the live screen. */
async function scrollable(page: Page) {
  const screen = (mode: string, scrollPosition: number) => ({
    json: { info: { mode, scrollPosition, historySize: 50 }, output: "Older" },
  });
  await page.route(/\/terminal\/scroll$/, (route) =>
    route.fulfill(
      route.request().postDataJSON().direction === "up"
        ? screen("scroll", 10)
        : screen("interactive", 0)
    )
  );
  await page.route(/\/terminal\/mode$/, (route) => route.fulfill({ json: { success: true } }));
  const exit = page.getByTitle("Exit scroll mode (Esc)");
  return {
    async up() {
      await page.locator(".xterm").hover();
      await page.mouse.wheel(0, -200);
      await expect(exit).toBeVisible();
    },
    async down() {
      await page.mouse.wheel(0, 400);
      await expect(exit).toBeHidden();
    },
  };
}

test("Return adds a line and Escape can be undone before an explicit send", async ({ page }) => {
  const { message, button, bar, requests } = await fixture(page);
  await expect(message).toHaveAttribute("enterkeyhint", "enter");
  await message.pressSequentially("Review this");
  await message.press("Enter");
  await message.pressSequentially("before editing");
  const text = "Review this\nbefore editing";
  await expect(message).toHaveValue(text);
  await message.press("Escape");
  await expect(message).toHaveValue("");
  await message.press("ArrowUp");
  await expect(message).toHaveValue(text);
  await message.press("Escape");
  await button("Undo clear").click();
  await expect(message).toHaveValue(text);
  expect(requests).toEqual([]);
  await button("Send").tap();
  await expect.poll(() => requests).toEqual([{ text, newline: true }]);
  await expect(message).toHaveValue("");
  expect(await bar.evaluate((el) => el.scrollWidth <= el.clientWidth + 1)).toBe(true);
});

test("Undo clear brings back the cleared text, not a message that arrived later", async ({
  page,
}) => {
  const arrived = Promise.withResolvers<void>();
  const { message, button, requests } = await fixture(page);
  await page.route("**/sessions/*/send", async (route) => {
    await arrived.promise;
    await route.fallback();
  });
  await message.fill("first");
  await button("Send").click();
  await expect(button("Sending…")).toBeVisible();
  await message.fill("second");
  await message.press("Escape");
  arrived.resolve();
  await expect.poll(() => requests).toEqual([{ text: "first", newline: true }]);
  await expect(button("Sending…")).toBeHidden();
  await button("Undo clear").click();
  await expect(message).toHaveValue("second");
  await expect(message).toBeFocused();
  await message.evaluate((field: HTMLTextAreaElement) => field.setSelectionRange(0, 0));
  await message.press("ArrowUp");
  await expect(message).toHaveValue("first");
  await message.press("ArrowDown");
  await expect(message).toHaveValue("second");
  expect(requests).toEqual([{ text: "first", newline: true }]);
});

test("Enter is optional on a hardware keyboard and never submits an IME candidate", async ({
  page,
}) => {
  const { bar, message, requests } = await fixture(page);
  await bar.getByRole("checkbox", { name: "Enter sends" }).check();
  await page.reload();
  await expect(message).toHaveAttribute("enterkeyhint", "send");
  await message.pressSequentially("toukyou");
  await message.dispatchEvent("keydown", { key: "Enter", isComposing: true });
  await message.dispatchEvent("compositionstart");
  await message.press("Enter");
  await message.dispatchEvent("compositionend");
  await expect(message).not.toHaveValue("");
  expect(requests).toEqual([]);
  await message.selectText();
  await message.pressSequentially("first");
  await message.press("Shift+Enter");
  await message.pressSequentially("second");
  await expect(message).toHaveValue("first\nsecond");
  await message.press("Enter");
  await expect.poll(() => requests).toEqual([{ text: "first\nsecond", newline: true }]);
  await expect(message).toHaveValue("");
});

test("the composer preserves committed text when composition ends before the last input event", async ({
  page,
}) => {
  const { message, button, requests, raw } = await fixture(page);
  await message.pressSequentially("Review toukyou");
  await message.dispatchEvent("compositionstart");
  await expect(button("Send")).toBeDisabled();
  await message.evaluate((field: HTMLTextAreaElement) => {
    field.setRangeText("東京", "Review ".length, field.value.length, "end");
    field.dispatchEvent(new CompositionEvent("compositionend", { bubbles: true, data: "東京" }));
  });
  await message.dispatchEvent("input", { inputType: "insertCompositionText", data: "東京" });
  await expect(message).toHaveValue("Review 東京");
  await expect(button("Send")).toBeEnabled();
  expect(requests).toEqual([]);
  expect(raw).toEqual([]);
  await button("Send").tap();
  await expect.poll(() => requests).toEqual([{ text: "Review 東京", newline: true }]);
  await expect(message).toHaveValue("");
});

test("picking and pasting images stages them, then retries just the failed upload", async ({
  page,
}) => {
  const { bar, message, picker, button, uploads, requests, failAt } = await fixture(page);
  await message.pressSequentially("Half a prompt");
  await picker.setInputFiles([image("remove.png"), image("keep.png")]);
  await button("Remove remove.png").tap();
  await pasteImages(message, ["second.png", "third.png"]);
  await expect(bar.getByRole("img")).toHaveCount(3);
  await expect(message).toHaveValue("Half a prompt");
  await message.selectText();
  await message.pressSequentially("Review all three");
  expect(uploads).toEqual([]);
  expect(requests).toEqual([]);
  failAt(2);
  await button("Send").tap();
  await expect(bar.getByRole("alert")).toContainText("No message was sent");
  expect(uploads).toEqual(["keep.png", "second.png"]);
  expect(requests).toEqual([]);
  await expect(bar.getByRole("img")).toHaveCount(3);
  await button("Retry").tap();
  await expect
    .poll(() => requests)
    .toEqual([
      {
        text: "Review all three\n\n/tmp/upload/1.png\n/tmp/upload/3.png\n/tmp/upload/4.png",
        newline: true,
      },
    ]);
  expect(uploads).toEqual(["keep.png", "second.png", "second.png", "third.png"]);
  await expect(message).toHaveValue("");
  await expect(bar.getByRole("img")).toHaveCount(0);
});

test("cells copied from a spreadsheet arrive as text, not as their picture", async ({ page }) => {
  const { bar, message, raw } = await fixture(page);
  const cells = "Name\tTotal\nRent\t900";
  // The browser itself inserts the text of a paste that the page leaves alone.
  expect(await pasteImages(message, ["image.png"], cells)).toBe(true);
  await pasteImages(page.locator("body"), ["image.png"], cells);
  await expect.poll(() => raw).toEqual([cells]);
  await expect(bar.getByRole("img")).toHaveCount(0);
});

test("a refused send keeps text and uploaded images until the user retries", async ({ page }) => {
  const { bar, message, picker, button, requests, uploads, failures } = await fixture(page);
  failures.push({ status: 409, error: "Answer the terminal first.", textDelivered: false });
  await message.pressSequentially("Check this");
  await picker.setInputFiles(image("one.png"));
  await button("Send").tap();
  await expect(bar.getByRole("alert")).toContainText("Answer the terminal first.");
  await expect(message).toHaveValue("Check this");
  await expect(button("Remove one.png")).toBeVisible();
  await message.press("Control+Enter");
  expect(requests).toHaveLength(1);
  await button("Retry").tap();
  await expect
    .poll(() => requests)
    .toEqual(Array(2).fill({ text: "Check this\n\n/tmp/upload/1.png", newline: true }));
  expect(uploads).toEqual(["one.png"]);
  await expect(message).toHaveValue("");
});

test("an acknowledged paste or lost response requires checking the terminal", async ({ page }) => {
  const { bar, message, button, requests, failures } = await fixture(page);
  failures.push(
    { status: 409, error: "The text reached the terminal.", textDelivered: true },
    { status: 0, error: "Lost response" }
  );
  await message.pressSequentially("Only once");
  await button("Send").tap();
  await expect(bar.getByRole("alert")).toContainText("The text reached the terminal");
  await message.press("Control+Enter");
  page.once("dialog", (dialog) => dialog.dismiss());
  await button("Send again").tap();
  await expect(message).toHaveValue("Only once");
  expect(requests).toHaveLength(1);
  await button("Clear draft").tap();
  await message.pressSequentially("Another prompt");
  await button("Send").tap();
  await expect(bar.getByRole("alert")).toContainText("may have arrived");
  await expect(message).toHaveValue("Another prompt");
  await page.reload();
  await expect(message).toHaveValue("Another prompt");
  await expect(button("Send again")).toBeVisible();
  await message.press("Control+Enter");
  expect(requests).toHaveLength(2);
  page.once("dialog", (dialog) => dialog.accept());
  await button("Send again").tap();
  await expect(button("Send")).toBeDisabled();
  await expect(message).toHaveValue("");
  await page.reload();
  await expect(button("Send")).toBeDisabled();
  expect(requests).toHaveLength(3);
});

test("attachment limits leave a usable image-only draft on a small phone", async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 568 });
  const { bar, picker, button, requests, uploads } = await fixture(page);
  await picker.setInputFiles(Array.from({ length: 6 }, (_, i) => image(`${i}.png`)));
  await expect(bar.getByRole("alert")).toContainText("up to 5 images");
  await expect(button("Attach images")).toBeDisabled();
  await expect(bar.getByRole("img")).toHaveCount(5);
  expect(await bar.evaluate((el) => el.scrollWidth <= el.clientWidth + 1)).toBe(true);
  await button("Remove 0.png").tap();
  await expect(button("Attach images")).toBeEnabled();
  await picker.setInputFiles({
    name: "unknown.svg",
    mimeType: "image/svg+xml",
    buffer: Buffer.from("<svg/>"),
  });
  await expect(bar.getByRole("alert")).toContainText("Invalid image type");
  await expect(bar.getByRole("img")).toHaveCount(4);
  expect(uploads).toEqual([]);
  await button("Send").tap();
  await expect
    .poll(() => requests)
    .toEqual([
      {
        text: "/tmp/upload/1.png\n/tmp/upload/2.png\n/tmp/upload/3.png\n/tmp/upload/4.png",
        newline: true,
      },
    ]);
  await expect(bar.getByRole("img")).toHaveCount(0);
});

test("the next message can be written while one is sent, and waits for its turn", async ({
  page,
}) => {
  const { bar, message, picker, button, requests, uploads } = await fixture(page);
  const release = await hold(page, "**/upload-image");
  await message.pressSequentially("One message");
  await picker.setInputFiles(image("one.png"));
  await button("Send").tap();
  await expect(message).toHaveAttribute("placeholder", "Sending: One message");
  await message.pressSequentially("The next");
  await pasteImages(message, ["two.png"]);
  await expect(button("Remove two.png")).toBeVisible();
  await message.press("Control+Enter");
  await expect(button("Sending…")).toBeDisabled();
  expect(requests).toEqual([]);
  release();
  await expect(button("Send")).toBeEnabled();
  expect(uploads).toEqual(["one.png"]);
  expect(requests).toEqual([{ text: "One message\n\n/tmp/upload/1.png", newline: true }]);
  await expect(message).toHaveValue("The next");
  await expect(bar.getByRole("img")).toHaveCount(1);
  await button("Send").tap();
  await expect
    .poll(() => requests.slice(1))
    .toEqual([{ text: "The next\n\n/tmp/upload/2.png", newline: true }]);
});

test("a message that fails stays apart from the next one, also after a reload", async ({
  page,
}) => {
  const { bar, message, button, requests, failures } = await fixture(page);
  failures.push({ status: 0, error: "Lost response" });
  const release = await hold(page, "**/sessions/fixture/send");
  await message.pressSequentially("First");
  await button("Send").tap();
  await message.pressSequentially("Second");
  release();
  const failed = bar.getByRole("alert");
  await expect(failed).toContainText("The message may have arrived");
  await expect(failed).toContainText("First");
  await expect(message).toHaveValue("Second");
  await expect(button("Send")).toBeDisabled();
  await page.reload();
  await expect(failed).toContainText("Check the terminal before resending");
  await expect(failed).toContainText("First");
  await expect(message).toHaveValue("Second");
  await message.press("Control+Enter");
  page.once("dialog", (dialog) => dialog.accept());
  await button("Send again").tap();
  await expect(failed).toBeHidden();
  await expect(message).toHaveValue("Second");
  await button("Send").tap();
  await expect.poll(() => requests.map(({ text }) => text)).toEqual(["First", "First", "Second"]);
});

test("focused controls keep Tab, Escape and button presses out of the terminal", async ({
  page,
}) => {
  const { message, button, raw, requests } = await fixture(page);
  await message.pressSequentially("Read the screenshot");
  await message.press("Tab");
  const attach = button("Attach images");
  await expect(message).not.toBeFocused();
  await attach.focus();
  await attach.press("Escape");
  await expect(message).toHaveValue("Read the screenshot");
  const opened = page.waitForEvent("filechooser");
  await attach.press("Enter");
  const chooser = await opened;
  await chooser.setFiles([image("first.png"), image("second.png")]);
  await button("Remove first.png").press("Space");
  await expect(button("Remove first.png")).toHaveCount(0);
  await button("Remove second.png").press("Tab");
  await expect(message).toBeFocused();
  await button("Send").press("Enter");
  await expect
    .poll(() => requests)
    .toEqual([{ text: "Read the screenshot\n\n/tmp/upload/1.png", newline: true }]);
  await expect(message).toHaveValue("");
  expect(raw).toEqual([]);
});

test("a pending microphone request blocks submission and a refusal keeps the message", async ({
  page,
}) => {
  await page.addInitScript(() => {
    Object.defineProperties(window, {
      SpeechRecognition: { value: undefined },
      webkitSpeechRecognition: { value: undefined },
      MediaRecorder: { value: class {} },
    });
    Object.defineProperty(navigator, "mediaDevices", {
      value: {
        getUserMedia: () =>
          new Promise((_, reject) =>
            window.addEventListener("deny-mic", () => reject(new Error("Microphone blocked.")), {
              once: true,
            })
          ),
      },
    });
  });
  const { message, button, bar, requests } = await fixture(page);
  await message.pressSequentially("Keep this");
  await button("Start voice input").tap();
  await expect(button("Send")).toBeDisabled();
  await message.press("Control+Enter");
  await page.evaluate(() => window.dispatchEvent(new Event("deny-mic")));
  await expect(bar.getByRole("alert")).toHaveText("Microphone blocked.");
  await expect(message).toHaveValue("Keep this");
  await expect(button("Send")).toBeEnabled();
  expect(requests).toEqual([]);
});

test("dictation keeps the final words on Stop and drops them on leaving the terminal", async ({
  page,
}) => {
  await page.addInitScript(() => {
    class Recognition {
      onresult?: (result: unknown) => void;
      onend?: () => void;
      start = () => undefined;
      stop() {
        this.onresult?.({
          resultIndex: 0,
          results: [{ isFinal: true, 0: { transcript: "final words" } }],
        });
        this.onend?.();
      }
    }
    Object.defineProperty(window, "SpeechRecognition", { value: Recognition });
  });
  const { button, message, requests } = await fixture(page);
  await message.fill("Keep");
  await expect(message).toHaveValue("Keep");
  await button("Start voice input").tap();
  await button("Stop voice input").tap();
  await expect(message).toHaveValue("Keep final words");
  await button("Start voice input").tap();
  await page.getByRole("button", { name: "Attach", exact: true }).tap();
  await expect(message).toBeHidden();
  await page.getByRole("button", { name: "Tmux", exact: true }).tap();
  await expect(message).toHaveValue("Keep final words");
  expect(requests).toEqual([]);
});

test("leaving a recording releases the microphone and cancels pending transcription", async ({
  page,
}) => {
  await page.addInitScript(() => {
    const track = { stop: () => sessionStorage.setItem("mic", "off") };
    Object.defineProperty(navigator, "mediaDevices", {
      value: { getUserMedia: async () => ({ getTracks: () => [track] }) },
    });
    class Recorder {
      static isTypeSupported() {
        return true;
      }
      ondataavailable?: (event: { data: Blob }) => void;
      onstop?: () => void;
      start() {
        sessionStorage.setItem("mic", "on");
      }
      stop() {
        this.ondataavailable?.({ data: new Blob(["fixture"]) });
        this.onstop?.();
      }
    }
    Object.defineProperties(window, {
      SpeechRecognition: { value: undefined },
      webkitSpeechRecognition: { value: undefined },
      MediaRecorder: { value: Recorder },
    });
    const fetch = window.fetch.bind(window);
    window.fetch = (url, options) => {
      if (!String(url).endsWith("/terminal/transcribe")) return fetch(url, options);
      sessionStorage.setItem("transcription", "pending");
      return new Promise<Response>((_, reject) =>
        options?.signal?.addEventListener("abort", () => {
          sessionStorage.setItem("transcription", "cancelled");
          reject(new DOMException("Cancelled", "AbortError"));
        })
      );
    };
  });
  const { button, message, requests, bar } = await fixture(page);
  await message.fill("Original");
  await expect(message).toHaveValue("Original");
  await button("Start voice input").tap();
  await button("Stop voice input").tap();
  await expect(button("Transcribing")).toBeDisabled();
  expect(await page.evaluate(() => sessionStorage.getItem("mic"))).toBe("off");
  expect(await page.evaluate(() => sessionStorage.getItem("transcription"))).toBe("pending");
  await page.getByRole("button", { name: "Attach", exact: true }).tap();
  await expect(message).toBeHidden();
  expect(await page.evaluate(() => sessionStorage.getItem("transcription"))).toBe("cancelled");
  await page.getByRole("button", { name: "Tmux", exact: true }).tap();
  await expect(message).toHaveValue("Original");
  await expect(bar.getByRole("alert")).toHaveCount(0);
  await button("Start voice input").tap();
  await expect(button("Stop voice input")).toBeVisible();
  await page.getByRole("button", { name: "Attach", exact: true }).tap();
  await expect(message).toBeHidden();
  expect(await page.evaluate(() => sessionStorage.getItem("mic"))).toBe("off");
  expect(requests).toEqual([]);
});

test("leaving scroll mode resizes the terminal and reads the screen once", async ({ page }) => {
  await fixture(page);
  const calls: string[] = [];
  await page.route(/\/sessions\/fixture\/(resize|output|terminal\/\w+)$/, (route) => {
    calls.push(new URL(route.request().url()).pathname.split("/").at(-1) ?? "");
    return route.fulfill({
      json: { output: "Ready", mode: "scroll", scrollPosition: 10, historySize: 50 },
    });
  });
  await page.getByTitle("Scroll up (PageUp)").tap();
  const exit = page.getByTitle("Exit scroll mode (Esc)");
  await expect(exit).toBeVisible();
  await page.waitForTimeout(500);
  calls.length = 0;
  await exit.tap();
  await expect(exit).toBeHidden();
  await page.waitForTimeout(500);
  expect(calls.filter((name) => name === "resize" || name === "output").sort()).toEqual([
    "output",
    "resize",
  ]);
});

test("opening a session reads its state once, and a scroll is one request", async ({ page }) => {
  const reads: string[] = [];
  page.on("request", (request) => {
    const read = /\/fixture\/(output|terminal\/\w+)$/.exec(new URL(request.url()).pathname);
    if (read?.[1]) reads.push(read[1]);
  });
  const { message } = await fixture(page);
  // The composer is visible before the terminal asks. That read must not count for the next page.
  await expect.poll(() => reads).toContain("terminal/info");
  // Settings that arrive after the terminal must not build it again.
  await page.route("**/api/settings/daemon", async (route) => {
    await new Promise((resolve) => setTimeout(resolve, 300));
    await route.fulfill({
      json: {
        settings: {
          terminalFeatures: { latencyProbesEnabled: true, latencyProbesCanaryPercent: 100 },
        },
      },
    });
  });
  reads.length = 0;
  await page.reload();
  await expect(message).toBeVisible();
  await page.waitForTimeout(800);
  expect(reads.filter((read) => read === "terminal/info")).toHaveLength(1);

  await page.route(/\/terminal\/scroll$/, (route) =>
    route.fulfill({
      json: { info: { mode: "scroll", scrollPosition: 10, historySize: 50 }, output: "Older" },
    })
  );
  reads.length = 0;
  await page.getByTitle("Scroll up (PageUp)").tap();
  await expect(page.getByTitle("Exit scroll mode (Esc)")).toBeVisible();
  await page.waitForTimeout(500);
  expect(reads).toEqual(["terminal/scroll"]);
});

test("scrolling the terminal keeps the message and its photos", async ({ page }) => {
  const { bar, message, picker, button } = await fixture(page);
  await page.route(/\/terminal\/scroll$/, (route) =>
    route.fulfill({
      json: { info: { mode: "scroll", scrollPosition: 10, historySize: 50 }, output: "Older" },
    })
  );
  await message.pressSequentially("Half a message");
  await picker.setInputFiles(image("one.png"));
  await page.getByTitle("Scroll up (PageUp)").tap();
  await expect(bar).toBeHidden();
  await page.route(/\/terminal\/mode$/, (route) => route.fulfill({ json: { success: true } }));
  await page.getByTitle("Exit scroll mode (Esc)").tap();
  await expect(message).toHaveValue("Half a message");
  await expect(button("Remove one.png")).toBeVisible();
});

test("text at 200 percent leaves room for the terminal and covers no control", async ({ page }) => {
  await page.setViewportSize({ width: 360, height: 780 });
  const { button } = await fixture(page);
  await page.addStyleTag({ content: "html { font-size: 200% !important }" });
  const terminal = page.locator(".xterm");
  await expect.poll(async () => (await terminal.boundingBox())?.height).toBeGreaterThan(100);
  await terminal.scrollIntoViewIfNeeded();
  await expect(terminal).toBeInViewport({ ratio: 0.9 });
  await page.getByRole("button", { name: "Attach", exact: true }).click({ trial: true });
  await page.getByTitle("Search history (/)").click({ trial: true });
  await page.getByTitle("Hide actions").click({ trial: true });
  await page.getByTitle("Ctrl+C", { exact: true }).click({ trial: true });
  await button("Attach images").click({ trial: true });
  await button("Send").scrollIntoViewIfNeeded();
  await expect(button("Send")).toBeInViewport({ ratio: 1 });
});

test("a hardware keyboard keeps writing in the message while a tablet scrolls", async ({
  page,
}) => {
  const { message, raw } = await fixture(page);
  const scroll = await scrollable(page);
  await message.pressSequentially("Fix the");
  await scroll.up();
  // Another window takes the keyboard for a moment. The field stays the active one of this page.
  await message.dispatchEvent("focusout");
  await page.keyboard.type(" old");
  await scroll.down();
  await page.keyboard.type(" bug");
  await expect(message).toHaveValue("Fix the old bug");
  expect(raw).toEqual([]);
});

test("a message goes out once when the composer closes during its upload", async ({ page }) => {
  const { message, picker, button, requests } = await fixture(page);
  const release = await hold(page, "**/upload-image");
  await message.pressSequentially("One message");
  await picker.setInputFiles(image("one.png"));
  await button("Send").tap();
  await page.getByRole("button", { name: "Attach", exact: true }).tap();
  await expect(message).toBeHidden();
  release();
  await expect
    .poll(() => requests)
    .toEqual([{ text: "One message\n\n/tmp/upload/1.png", newline: true }]);
  await page.getByRole("button", { name: "Tmux", exact: true }).tap();
  await expect(message).toHaveValue("");
  await expect(button("Send")).toBeDisabled();
});

test("a terminal search from another device leaves the phone draft focused", async ({ page }) => {
  const { message, raw, requests, changeMode } = await fixture(page);
  await message.fill("Review");
  await changeMode("search");
  const search = page.getByPlaceholder("Search...", { exact: true });
  await expect(search).toBeVisible();
  await page.keyboard.type(" this");
  await changeMode("interactive");
  await expect(search).toBeHidden();
  await expect(message).toHaveValue("Review this");
  await expect(message).toBeFocused();
  expect({ raw, requests }).toEqual({ raw: [], requests: [] });
});

test.describe("with a mouse and a keyboard", () => {
  test.use({ hasTouch: false, viewport: { width: 1280, height: 800 } });

  for (const draft of ["", "Existing "]) {
    test(`Compose from terminal search keeps the next keys in the ${draft ? "saved" : "new"} draft`, async ({
      page,
    }) => {
      const { message, raw, requests } = await fixture(page);
      const compose = page.getByTitle("Write a message, with images");
      if (draft) {
        await compose.click();
        await message.fill(draft);
      }
      await page.getByTitle("Search history (/)").click();
      await expect(page.getByPlaceholder("Search...", { exact: true })).toBeFocused();
      await expect(compose).toHaveAttribute("aria-pressed", "false");
      await compose.click();
      await expect(message).toBeVisible();
      // A locator keypress would refocus the field and hide a handoff to xterm.
      await page.keyboard.type("draft only");
      await expect.soft(message).toHaveValue(`${draft}draft only`);
      expect({ raw, requests }).toEqual({ raw: [], requests: [] });
      await expect(message).toBeFocused();
    });
  }

  test("scrolling on another device keeps the active draft under the keyboard", async ({
    page,
  }) => {
    const { message, raw, requests, changeMode } = await fixture(page);
    await page.getByTitle("Write a message, with images").click();
    await message.fill("pending");
    await changeMode("scroll");
    await expect(page.getByTitle("Exit scroll mode (Esc)")).toBeVisible();
    await page.keyboard.type(" review");
    await changeMode("interactive");
    await expect(page.getByTitle("Search history (/)")).toBeVisible();
    await page.keyboard.type(" notes");
    await expect.soft(message).toHaveValue("pending review notes");
    expect({ raw, requests }).toEqual({ raw: [], requests: [] });
    await expect(message).toBeFocused();
  });

  test("exiting terminal search without a draft returns the keyboard to the terminal", async ({
    page,
  }) => {
    const { raw } = await fixture(page);
    await page.getByTitle("Search history (/)").click();
    await expect(page.getByPlaceholder("Search...", { exact: true })).toBeFocused();
    await page.getByTitle("Exit mode (Esc)").click();
    await expect(page.locator(".xterm-helper-textarea")).toBeFocused();
    await page.keyboard.type("x");
    await expect.poll(() => raw.join("")).toBe("x");
  });

  test("an image pasted while scrolled back takes the next words with it", async ({ page }) => {
    const { bar, raw, requests } = await fixture(page);
    const scroll = await scrollable(page);
    await scroll.up();
    await pasteImages(page.locator("body"), ["one.png"]);
    await expect(bar.getByRole("img")).toHaveCount(1);
    await page.keyboard.type("Look");
    await page.keyboard.press("Enter");
    await expect
      .poll(() => requests)
      .toEqual([{ text: "Look\n\n/tmp/upload/1.png", newline: true }]);
    expect(raw).toEqual([]);
  });

  test("words typed after removing an image stay out of the terminal", async ({ page }) => {
    const { bar, message, button, raw } = await fixture(page);
    await pasteImages(page.locator("body"), ["one.png", "two.png"]);
    await expect(message).toBeFocused();
    await button("Remove one.png").click();
    await expect(bar.getByRole("img")).toHaveCount(1);
    await page.keyboard.type("By mouse,");
    await expect(message).toHaveValue("By mouse,");
    await button("Remove two.png").press("Enter");
    await expect(bar.getByRole("img")).toHaveCount(0);
    await page.keyboard.type(" by key");
    await expect(message).toHaveValue("By mouse, by key");
    expect(raw).toEqual([]);
  });

  test("keys wait for a message with an image, except the two that stop a program", async ({
    page,
  }) => {
    const { bar, order } = await fixture(page);
    const release = await hold(page, "**/upload-image");
    await pasteImages(page.locator("body"), ["one.png"]);
    await expect(bar.getByRole("img")).toHaveCount(1);
    await page.keyboard.type("Earlier");
    await page.keyboard.press("Enter");
    await page.locator(".xterm").click();
    await page.keyboard.type("y");
    await page.keyboard.press("Enter");
    await page.keyboard.press("Escape");
    await page.keyboard.press("Control+c");
    await expect.poll(() => order).toEqual(["escape", "ctrl+c"]);
    release();
    await expect
      .poll(() => order)
      .toEqual(["escape", "ctrl+c", "Earlier\n\n/tmp/upload/1.png", "y", "enter"]);
  });

  test("keys typed after a message that was refused do not reach the terminal", async ({
    page,
  }) => {
    const { bar, order, failures } = await fixture(page);
    failures.push({ status: 409, error: "Answer the terminal first.", textDelivered: false });
    const release = await hold(page, "**/upload-image");
    await pasteImages(page.locator("body"), ["one.png"]);
    await expect(bar.getByRole("img")).toHaveCount(1);
    await page.keyboard.type("Earlier");
    await page.keyboard.press("Enter");
    await page.locator(".xterm").click();
    await page.keyboard.type("y");
    release();
    await expect(bar.getByRole("alert")).toContainText("Answer the terminal first.");
    await expect(page.getByText("Some input could not be confirmed.")).toBeVisible();
    await page.locator(".xterm").click();
    await page.keyboard.type("n");
    await expect.poll(() => order).toEqual(["Earlier\n\n/tmp/upload/1.png", "n"]);
  });

  test("the up arrow moves inside a long draft, and an older message does not replace it for good", async ({
    page,
  }) => {
    const { message, requests } = await fixture(page);
    await page.getByTitle("Write a message, with images").click();
    await page.keyboard.type("An older message");
    await page.keyboard.press("Enter");
    await expect.poll(() => requests).toHaveLength(1);
    const draft = "This is one long paragraph about the change that I want. ".repeat(6).trim();
    await message.fill(draft);
    await page.keyboard.press("ArrowUp");
    await expect(message).toHaveValue(draft);
    expect(await message.evaluate((el: HTMLTextAreaElement) => el.selectionStart)).toBeLessThan(
      draft.length
    );
    await message.evaluate((el: HTMLTextAreaElement) => el.setSelectionRange(0, 0));
    await page.keyboard.press("ArrowUp");
    await expect(message).toHaveValue("An older message");
    await page.keyboard.type(", edited");
    await page.keyboard.press("Escape");
    await page.keyboard.press("ArrowUp");
    await expect(message).toHaveValue("An older message, edited");
    await page.keyboard.press("ArrowUp");
    await expect(message).toHaveValue(draft);
  });

  test("the keyboard opens the composer from the terminal, and works its button", async ({
    page,
  }) => {
    const { bar, message, raw } = await fixture(page);
    await page.locator(".xterm").click();
    await page.keyboard.press("Control+Shift+E");
    await expect(message).toBeFocused();
    await page.keyboard.type("Hello");
    await expect(message).toHaveValue("Hello");
    const compose = page.getByTitle("Write a message, with images");
    await compose.press("Enter");
    await expect(bar).toBeHidden();
    await expect.poll(() => raw).toEqual([]);
    await page.keyboard.type("y");
    await expect.poll(() => raw).toEqual(["y"]);
    await compose.press("Space");
    await expect(message).toBeFocused();
    await expect(message).toHaveValue("Hello");
    expect(raw).toEqual(["y"]);
  });

  test("a reload that loses an image opens the composer and says so", async ({ page }) => {
    const { bar, button } = await fixture(page);
    await pasteImages(page.locator("body"), ["one.png"]);
    await expect(button("Remove one.png")).toBeVisible();
    await page.reload();
    await expect(bar.getByRole("alert")).toContainText("Reattach any missing images.");
    await button("Dismiss error").click();
    await page.reload();
    await expect(page.getByTitle("Write a message, with images")).toBeVisible();
    await expect(bar).toBeHidden();
  });

  test("signing out takes the messages about a session off the screen", async ({ page }) => {
    const { raw } = await fixture(page);
    await page.route("**/api/auth/logout", (route) => route.fulfill({ json: { ok: true } }));
    await page.locator(".xterm").click();
    await page.keyboard.type("a");
    await expect.poll(() => raw).toEqual(["a"]);
    // The daemon never confirms the key, so closing the connection reports it.
    await page.getByRole("button", { name: "Sign out" }).click();
    await expect(page.getByLabel("Password")).toBeVisible();
    await page.waitForTimeout(1000);
    // Read once: a message would also go away by itself in a few seconds.
    expect(await page.locator("[data-sonner-toast]").count()).toBe(0);
  });

  test("images pasted into the terminal wait in the composer", async ({ page }) => {
    const { bar, message, uploads, requests } = await fixture(page);
    await expect(bar).toBeHidden();
    await pasteImages(page.locator("body"), ["one.png", "two.png"]);
    await expect(bar.getByRole("img")).toHaveCount(2);
    await expect(message).toBeFocused();
    expect(uploads).toEqual([]);
    expect(requests).toEqual([]);
    await message.pressSequentially("Compare both");
    await message.press("Enter");
    await expect
      .poll(() => requests)
      .toEqual([{ text: "Compare both\n\n/tmp/upload/1.png\n/tmp/upload/2.png", newline: true }]);
    await expect(bar.getByRole("img")).toHaveCount(0);
  });
});
