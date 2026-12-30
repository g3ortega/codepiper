import { beforeEach, describe, expect, test } from "bun:test";
import * as crypto from "node:crypto";
import { decrypt, decryptVars, encrypt, encryptVars, maskValue } from "./encryption";

describe("encryption", () => {
  let key: Buffer;
  beforeEach(() => {
    key = crypto.randomBytes(32);
  });

  describe("encrypt/decrypt roundtrip", () => {
    test.each([
      ["a simple string", "hello world"],
      ["an empty string", ""],
      [
        "a long string with special characters",
        "sk-ant-abc123!@#$%^&*()_+-=[]{}|;':\",./<>?\nline2\ttab",
      ],
      ["unicode content", "API_KEY=secret-value-with-unicode-chars"],
    ])("should roundtrip %s", (_name, plaintext) => {
      expect(decrypt(encrypt(plaintext, key), key)).toBe(plaintext);
    });

    test("should produce hex-encoded fields", () => {
      const blob = encrypt("test", key);
      expect(blob.iv).toMatch(/^[0-9a-f]+$/);
      expect(blob.tag).toMatch(/^[0-9a-f]+$/);
      expect(blob.ciphertext).toMatch(/^[0-9a-f]+$/);
    });
  });

  describe("different encryptions produce different ciphertexts", () => {
    test("same plaintext encrypted twice should differ (random IV)", () => {
      const plaintext = "same input";
      const blob1 = encrypt(plaintext, key);
      const blob2 = encrypt(plaintext, key);

      // IVs must differ
      expect(blob1.iv).not.toBe(blob2.iv);
      // Ciphertexts must differ
      expect(blob1.ciphertext).not.toBe(blob2.ciphertext);

      // But both should decrypt to the same value
      expect(decrypt(blob1, key)).toBe(plaintext);
      expect(decrypt(blob2, key)).toBe(plaintext);
    });
  });

  describe("tamper detection", () => {
    test("tampered ciphertext should throw on decrypt", () => {
      const blob = encrypt("secret data", key);

      // Change the last byte
      const end = blob.ciphertext.endsWith("ff") ? "00" : "ff";
      const ciphertext = blob.ciphertext.slice(0, -2) + end;

      expect(() => decrypt({ ...blob, ciphertext }, key)).toThrow();
    });

    test("tampered auth tag should throw on decrypt", () => {
      const blob = encrypt("secret data", key);

      // Replace the auth tag entirely
      expect(() => decrypt({ ...blob, tag: "00".repeat(16) }, key)).toThrow();
    });

    test("wrong key should throw on decrypt", () => {
      const blob = encrypt("secret data", key);

      expect(() => decrypt(blob, crypto.randomBytes(32))).toThrow();
    });
  });

  describe("maskValue", () => {
    test("short values (< 5 chars) return ****", () => {
      expect(maskValue("")).toBe("****");
      expect(maskValue("a")).toBe("****");
      expect(maskValue("ab")).toBe("****");
      expect(maskValue("abc")).toBe("****");
      expect(maskValue("abcd")).toBe("****");
    });

    test("values with 5+ chars show **** + last 4", () => {
      expect(maskValue("abcde")).toBe("****bcde");
      expect(maskValue("sk-ant-api03-abc123")).toBe("****c123");
      expect(maskValue("12345678")).toBe("****5678");
    });
  });

  describe("encryptVars/decryptVars roundtrip", () => {
    test("should roundtrip a multi-key vars object", () => {
      const vars = {
        ANTHROPIC_API_KEY: "sk-ant-api03-abc123",
        OPENAI_API_KEY: "sk-proj-xyz789",
        DATABASE_URL: "postgres://user:pass@localhost:5432/db",
      };

      expect(decryptVars(encryptVars(vars, key), key)).toEqual(vars);
    });

    test("should roundtrip an empty vars object", () => {
      expect(decryptVars(encryptVars({}, key), key)).toEqual({});
    });

    test("encrypted output should be a valid JSON string", () => {
      const parsed = JSON.parse(encryptVars({ KEY: "value" }, key));

      expect(parsed).toHaveProperty("iv");
      expect(parsed).toHaveProperty("tag");
      expect(parsed).toHaveProperty("ciphertext");
    });

    test("should not expose plaintext in encrypted output", () => {
      const encrypted = encryptVars({ SECRET: "super-secret-value-12345" }, key);

      expect(encrypted).not.toContain("super-secret-value-12345");
      expect(encrypted).not.toContain("SECRET");
    });
  });
});
