import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { chmod, mkdir, mkdtemp, readFile, rm, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { handleUploadImage } from "./routes";
import { validateImageUpload } from "./validation";

describe("validateImageUpload", () => {
  function validate(name: string, type: string, data: BlobPart = new Uint8Array(100)) {
    const form = new FormData();
    form.append("image", new File([data], name, { type }));
    return validateImageUpload(form);
  }

  test.each([
    ["image/png", "test.png"],
    ["image/jpeg", "photo.jpg"],
    ["image/gif", "animation.gif"],
    ["image/webp", "image.webp"],
  ])("accepts %s", (type, name) => {
    const result = validate(name, type);
    expect(result.valid).toBe(true);
    expect(result.file).toBeDefined();
    expect(result.sanitizedName).toBe(name);
  });

  test("rejects missing image field", () => {
    const result = validateImageUpload(new FormData());
    expect(result.valid).toBe(false);
    expect(result.error).toContain("Missing required field: image");
  });

  test("rejects non-file image field", () => {
    const form = new FormData();
    form.append("image", "not-a-file");
    const result = validateImageUpload(form);
    expect(result.valid).toBe(false);
    expect(result.error).toContain("Missing required field: image");
  });

  test.each([
    ["Image file is empty", "empty.png", "image/png", ""],
    [
      "Image too large (11.0MB, max 10MB)",
      "huge.png",
      "image/png",
      new Uint8Array(11 * 1024 * 1024),
    ],
    ["Invalid image type: application/pdf", "doc.pdf", "application/pdf", "x"],
    ["Invalid image type: text/plain", "text.txt", "text/plain", "hello"],
  ])("rejects a file: %s", (error, name, type, data) => {
    const result = validate(name, type, data);
    expect(result.valid).toBe(false);
    expect(result.error).toContain(error);
  });

  test.each([
    ["../../etc/passwd.png", "passwd.png"],
    ["my file (1)!@#$.png", "my_file__1_____.png"],
    ["..hidden.png", "hidden.png"],
    ["C:\\Users\\test\\image.png", "image.png"],
  ])("cleans the file name %s to %s", (name, cleaned) => {
    const result = validate(name, "image/png");
    expect(result.valid).toBe(true);
    expect(result.sanitizedName).toBe(cleaned);
  });
});

describe("handleUploadImage", () => {
  let tempDir: string;
  let imageDir: string;

  beforeEach(async () => {
    tempDir = await mkdtemp(join(tmpdir(), "codepiper-image-upload-"));
    imageDir = join(tempDir, "images");
  });

  afterEach(async () => {
    if (tempDir) {
      await rm(tempDir, { recursive: true, force: true });
    }
  });

  async function upload(content: string, name = "test.png") {
    const body = new FormData();
    body.set("image", new File([content], name, { type: "image/png" }));
    const req = new Request("http://localhost/sessions/abc/upload-image", { method: "POST", body });
    const response = await handleUploadImage(
      req,
      {
        sessionManager: {
          getSession: () => ({ id: "abc" }),
          getImageDir: () => imageDir,
        },
      } as unknown as Parameters<typeof handleUploadImage>[1],
      "abc"
    );
    expect(response.status).toBe(200);
    return (await response.json()) as { path: string; filename: string };
  }

  test("stores two screenshots with the same name independently", async () => {
    const name = `${"x".repeat(240)}.png`;
    const [first, second] = await Promise.all([upload("first", name), upload("second", name)]);
    expect(first.filename).toBe(name);
    expect(second.path).not.toBe(first.path);
    expect(second.path.endsWith(".png")).toBe(true);
    expect(await readFile(first.path, "utf8")).toBe("first");
    expect(await readFile(second.path, "utf8")).toBe("second");
  });

  test("restricts access on new files and existing image directories", async () => {
    await mkdir(imageDir);
    await chmod(imageDir, 0o755);
    const { path } = await upload("private");
    expect((await stat(imageDir)).mode & 0o777).toBe(0o700);
    expect((await stat(path)).mode & 0o077).toBe(0);
  });
});
