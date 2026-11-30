import { describe, expect, it } from "vitest";
import { httpApi } from "./http-adapter";
import { mockApi } from "./mock";
import type { Api } from "./types";

function methodTree(api: Api): Record<string, string[]> {
  return Object.fromEntries(
    (Object.keys(api) as (keyof Api)[]).map((k) => [k, Object.keys(api[k] as object).sort()]),
  );
}

describe("API mock/http adapter parity", () => {
  it("exposes the same resource keys", () => {
    expect(Object.keys(mockApi).sort()).toEqual(Object.keys(httpApi).sort());
  });

  it("exposes the same methods on every resource", () => {
    expect(methodTree(mockApi)).toEqual(methodTree(httpApi));
  });

  it("covers the AuthApi surface", () => {
    expect(Object.keys(mockApi.auth).sort()).toEqual(
      ["checkSlug", "forgotPassword", "login", "register"].sort(),
    );
  });

  it("creates AI reminders in mock mode", async () => {
    const scheduled = new Date(Date.now() + 60_000).toISOString();
    const reminder = await mockApi.aiReminders.create({
      contactName: "Ada Lovelace",
      phone: "+919876543210",
      course: "Computer Science",
      startDate: "2026-09-01",
      campus: "North",
      note: "Call after 5",
      scheduled,
      agentId: "agent-1",
      agentVersion: 1,
    });

    try {
      expect(reminder).toMatchObject({
        contactName: "Ada Lovelace",
        phone: "+919876543210",
        note: "Course: Computer Science • Start: 2026-09-01 • Campus: North • Call after 5",
        at: scheduled,
      });
    } finally {
      await mockApi.calls.removeReminder(reminder.id);
    }
  });
});
