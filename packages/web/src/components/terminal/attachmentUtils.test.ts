import { describe, expect, it } from "bun:test";
import {
  describeAttachmentUploadError,
  extractImageFilesFromDataTransfer,
  MAX_IMAGE_ATTACHMENT_BYTES,
  validateImageAttachment,
} from "./attachmentUtils";

function createTransfer(payload: {
  files?: File[];
  items?: Array<{ kind?: string; type: string; file?: File | null }>;
  types?: string[];
  text?: string;
}): DataTransfer {
  return {
    files: payload.files ?? [],
    items:
      payload.items?.map((item) => ({
        kind: item.kind ?? "file",
        type: item.type,
        getAsFile: () => item.file ?? null,
      })) ?? [],
    types: payload.types ?? [],
    getData: () => payload.text ?? "",
  } as unknown as DataTransfer;
}

describe("attachmentUtils", () => {
  it("validates supported image type and max size", () => {
    const ok = new File(["ok"], "ok.png", { type: "image/png" });
    const large = new File([new Uint8Array(MAX_IMAGE_ATTACHMENT_BYTES + 1)], "large.png", {
      type: "image/png",
    });
    const badType = new File(["bad"], "bad.svg", { type: "image/svg+xml" });

    expect(validateImageAttachment(ok)).toBeNull();
    expect(validateImageAttachment(large)).toContain("Image too large");
    expect(validateImageAttachment(badType)).toContain("Invalid image type");
  });

  it("extracts multiple unique image files from data transfer", () => {
    const png = new File(["png"], "one.png", { type: "image/png", lastModified: 1 });
    const jpg = new File(["jpg"], "two.jpg", { type: "image/jpeg", lastModified: 2 });
    const duplicatePng = new File(["png"], "one.png", { type: "image/png", lastModified: 1 });

    const transfer = createTransfer({
      files: [png, new File(["txt"], "note.txt", { type: "text/plain" })],
      items: [
        { type: "image/jpeg", file: jpg },
        { type: "image/png", file: duplicatePng },
        { type: "text/plain", file: null },
      ],
      types: ["Files"],
    });

    const files = extractImageFilesFromDataTransfer(transfer);
    expect(files).toHaveLength(2);
    expect(files.map((file) => file.name)).toEqual(["one.png", "two.jpg"]);
  });

  it("keeps screenshots with equal metadata while merging the two clipboard lists", () => {
    const options = { type: "image/png", lastModified: 1 };
    const a = new File(["a"], "image.png", options);
    const b = new File(["b"], "image.png", options);
    const items = [a, b].map((file) => ({ type: file.type, file }));
    for (const files of [[], [a], [a, b]]) {
      const images = extractImageFilesFromDataTransfer(createTransfer({ files, items }));
      expect(images).toHaveLength(2);
      expect(images[0]).toBe(a);
      expect(images[1]).toBe(b);
    }
  });

  it("prefers the text of copied cells to their picture, but not the names of copied files", () => {
    const files = ["one.png", "two.png"].map((name) => new File([], name, { type: "image/png" }));
    const paste = (text: string) =>
      extractImageFilesFromDataTransfer(createTransfer({ files, text }));
    expect(paste("Name\tTotal\nRent\t900")).toEqual([]);
    expect(paste("one.png\rtwo.png")).toEqual(files);
    expect(paste("/home/me/one.png\n/home/me/two.png\n")).toEqual(files);
  });

  it("normalizes upload error diagnostics", () => {
    expect(
      describeAttachmentUploadError({
        status: 413,
        message: "payload too large",
      })
    ).toContain("max 10MB");
    expect(
      describeAttachmentUploadError({
        status: 415,
        message: "invalid image type",
      })
    ).toContain("unsupported format");
    expect(
      describeAttachmentUploadError({
        status: 403,
        message: "forbidden",
      })
    ).toContain("daemon auth");
    expect(describeAttachmentUploadError(new Error("Network timeout"))).toContain(
      "Network timeout"
    );
  });
});
