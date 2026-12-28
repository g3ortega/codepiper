import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { chmod, mkdir, mkdtemp, readFile, rm, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { handleUploadImage } from "./routes";
import { validateImageUpload } from "./validation";

describe("validateImageUpload", () => {
  function makeFormData(file: File): FormData {
    const fd = new FormData();
    fd.append("image", file);
    return fd;
  }

  test("accepts valid PNG image", () => {
    const file = new File([new Uint8Array(100)], "test.png", { type: "image/png" });
    const result = validateImageUpload(makeFormData(file));
    expect(result.valid).toBe(true);
    expect(result.file).toBeDefined();
    expect(result.sanitizedName).toBe("test.png");
  });

  test("accepts valid JPEG image", () => {
    const file = new File([new Uint8Array(100)], "photo.jpg", { type: "image/jpeg" });
    const result = validateImageUpload(makeFormData(file));
    expect(result.valid).toBe(true);
    expect(result.sanitizedName).toBe("photo.jpg");
  });

  test("accepts valid GIF image", () => {
    const file = new File([new Uint8Array(100)], "animation.gif", { type: "image/gif" });
    const result = validateImageUpload(makeFormData(file));
    expect(result.valid).toBe(true);
  });

  test("accepts valid WebP image", () => {
    const file = new File([new Uint8Array(100)], "image.webp", { type: "image/webp" });
    const result = validateImageUpload(makeFormData(file));
    expect(result.valid).toBe(true);
  });

  test("rejects missing image field", () => {
    const fd = new FormData();
    const result = validateImageUpload(fd);
    expect(result.valid).toBe(false);
    expect(result.error).toContain("Missing required field: image");
  });

  test("rejects non-file image field", () => {
    const fd = new FormData();
    fd.append("image", "not-a-file");
    const result = validateImageUpload(fd);
    expect(result.valid).toBe(false);
    expect(result.error).toContain("Missing required field: image");
  });

  test("rejects empty file", () => {
    const file = new File([], "empty.png", { type: "image/png" });
    const result = validateImageUpload(makeFormData(file));
    expect(result.valid).toBe(false);
    expect(result.error).toContain("empty");
  });

  test("rejects oversized file (>10MB)", () => {
    const bigData = new Uint8Array(11 * 1024 * 1024); // 11MB
    const file = new File([bigData], "huge.png", { type: "image/png" });
    const result = validateImageUpload(makeFormData(file));
    expect(result.valid).toBe(false);
    expect(result.error).toContain("too large");
    expect(result.error).toContain("10MB");
  });

  test("rejects non-image MIME types", () => {
    const file = new File([new Uint8Array(100)], "doc.pdf", { type: "application/pdf" });
    const result = validateImageUpload(makeFormData(file));
    expect(result.valid).toBe(false);
    expect(result.error).toContain("Invalid image type");
  });

  test("rejects text/plain MIME type", () => {
    const file = new File(["hello"], "text.txt", { type: "text/plain" });
    const result = validateImageUpload(makeFormData(file));
    expect(result.valid).toBe(false);
    expect(result.error).toContain("Invalid image type");
  });

  test("sanitizes filename with path traversal", () => {
    const file = new File([new Uint8Array(100)], "../../etc/passwd.png", { type: "image/png" });
    const result = validateImageUpload(makeFormData(file));
    expect(result.valid).toBe(true);
    expect(result.sanitizedName).toBe("passwd.png");
    expect(result.sanitizedName).not.toContain("..");
    expect(result.sanitizedName).not.toContain("/");
  });

  test("sanitizes filename with special characters", () => {
    const file = new File([new Uint8Array(100)], "my file (1)!@#$.png", { type: "image/png" });
    const result = validateImageUpload(makeFormData(file));
    expect(result.valid).toBe(true);
    expect(result.sanitizedName).not.toContain(" ");
    expect(result.sanitizedName).not.toContain("!");
    expect(result.sanitizedName).not.toContain("@");
    expect(result.sanitizedName).toContain(".png");
  });

  test("sanitizes filename with leading dots", () => {
    const file = new File([new Uint8Array(100)], "..hidden.png", { type: "image/png" });
    const result = validateImageUpload(makeFormData(file));
    expect(result.valid).toBe(true);
    expect(result.sanitizedName).not.toMatch(/^\./);
  });

  test("handles filename with backslash paths (Windows-style)", () => {
    const file = new File([new Uint8Array(100)], "C:\\Users\\test\\image.png", {
      type: "image/png",
    });
    const result = validateImageUpload(makeFormData(file));
    expect(result.valid).toBe(true);
    expect(result.sanitizedName).toBe("image.png");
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
