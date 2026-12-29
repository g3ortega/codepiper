import { describe, expect, mock, spyOn, test } from "bun:test";
import { runPolicyCommand } from "./policy";

describe("policy command", () => {
  test("requires subcommand", async () => {
    await expect(runPolicyCommand([])).rejects.toThrow("subcommand required");
  });

  test("rejects unknown subcommand", async () => {
    await expect(runPolicyCommand(["unknown"])).rejects.toThrow("Unknown policy subcommand");
  });

  test("get, update, delete and toggle need a policy", async () => {
    for (const action of ["get", "update", "delete", "toggle"])
      await expect(runPolicyCommand([action])).rejects.toThrow("policy ID or name is required");
  });

  test("accepts the short ID that the list prints, and the name", async () => {
    const savedFetch = globalThis.fetch;
    const policy = { id: "5b1f0d1e-6f0e-4a53-9d0b-0c6f3f0f1a11", name: "Allow reads" };
    const calls: string[] = [];
    globalThis.fetch = mock(async (url: string, options: RequestInit) => {
      calls.push(`${options.method ?? "GET"} ${new URL(url).pathname}`);
      return Response.json({ policies: [policy], success: true });
    }) as unknown as typeof fetch;
    spyOn(console, "log").mockImplementation(() => {});
    try {
      await runPolicyCommand(["delete", policy.id.slice(0, 8)]);
      await runPolicyCommand(["update", "--priority", "3", "allow reads"]);
      await expect(runPolicyCommand(["update", policy.id])).rejects.toThrow("at least one field");
      await expect(runPolicyCommand(["delete", "other"])).rejects.toThrow("No policy matches");
    } finally {
      globalThis.fetch = savedFetch;
      mock.restore();
    }
    expect(calls.filter((call) => !call.startsWith("GET"))).toEqual([
      `DELETE /policies/${policy.id}`,
      `PUT /policies/${policy.id}`,
    ]);
  });

  test("create requires --name", async () => {
    await expect(runPolicyCommand(["create", "--rules", "[]"])).rejects.toThrow(
      "--name is required"
    );
  });

  test("create requires --rules", async () => {
    await expect(runPolicyCommand(["create", "--name", "test"])).rejects.toThrow(
      "--rules is required"
    );
  });

  test("create validates JSON rules", async () => {
    await expect(
      runPolicyCommand(["create", "--name", "test", "--rules", "invalid"])
    ).rejects.toThrow("--rules must be valid JSON");
  });
});
