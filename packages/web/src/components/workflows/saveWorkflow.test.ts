import { afterAll, afterEach, expect, mock, spyOn, test } from "bun:test";
import { ApiError, api } from "@/lib/api";
import type { Workflow } from "@/types/api";
import { saveWorkflow } from "./saveWorkflow";

const create = spyOn(api, "createWorkflow");
const update = spyOn(api, "updateWorkflow");
afterEach(() => {
  create.mockReset();
  update.mockReset();
});
afterAll(() => mock.restore());

const workflow = (text: string, revision = 1) =>
  ({ id: "notes", revision, source: { text, format: "yaml" } }) as Workflow;
const taken = (stored: Workflow) => new ApiError("Taken", 409, { workflow: stored });
const draft = { id: "notes", text: "new", format: "yaml" as const };

test("a save whose reply was lost ends with one workflow", async () => {
  create.mockRejectedValue(taken(workflow("new")));
  expect(await saveWorkflow({ ...draft, sent: ["new"] })).toEqual(workflow("new"));
  expect(update).not.toHaveBeenCalled();

  // The person changed the text before each try, and only the first one arrived.
  create.mockRejectedValue(taken(workflow("sent")));
  update.mockResolvedValue({ workflow: workflow("new", 2) });
  const sent = ["sent", "never arrived"];
  expect(await saveWorkflow({ ...draft, sent })).toEqual(workflow("new", 2));
  expect(update.mock.calls).toEqual([["notes", 1, { text: "new", format: "yaml" }]]);
});

test("a workflow that somebody else saved is never replaced", async () => {
  const others = [workflow("other", 3), { ...workflow(""), source: undefined }];
  for (const stored of others)
    for (const attempt of [draft, { ...draft, sent: ["sent"] }]) {
      create.mockRejectedValue(taken(stored));
      update.mockRejectedValue(taken(stored));
      await expect(saveWorkflow(attempt)).rejects.toMatchObject({ status: 409 });
      expect(update).not.toHaveBeenCalled();
      await expect(saveWorkflow({ ...attempt, revision: 1 })).rejects.toMatchObject({
        status: 409,
      });
      expect(update).toHaveBeenCalledTimes(1);
      update.mockReset();
    }
});
