import { afterEach, describe, expect, it, vi } from "vitest";

import { hasAiConsent } from "./ai-consent";
import { generateAdAi } from "./pricing.server";
import type { ServerCtx } from "./server-context";

function ctxWith(result: { data: unknown; error: { message: string } | null }) {
  const eq = vi.fn(() => ({ maybeSingle: async () => result }));
  const from = vi.fn(() => ({ select: () => ({ eq }) }));
  return { ctx: { userId: "u1", supabase: { from } } as unknown as ServerCtx, eq };
}

describe("hasAiConsent", () => {
  it("is true only once the caller's own profile holds a consent time", async () => {
    const { ctx, eq } = ctxWith({ data: { ai_consent_at: "2026-12-30T10:00:00Z" }, error: null });
    await expect(hasAiConsent(ctx)).resolves.toBe(true);
    expect(eq).toHaveBeenCalledWith("id", "u1");
  });

  it("is false without consent, without a profile, and when the lookup fails", async () => {
    for (const result of [
      { data: { ai_consent_at: null }, error: null },
      { data: null, error: null },
      { data: { ai_consent_at: "2026-12-30T10:00:00Z" }, error: { message: "down" } },
    ]) {
      await expect(hasAiConsent(ctxWith(result).ctx)).resolves.toBe(false);
    }
  });
});

describe("generateAdAi without consent", () => {
  afterEach(() => {
    vi.unstubAllEnvs();
    vi.unstubAllGlobals();
  });

  it("writes the ad from the template and sends nothing out", async () => {
    vi.stubEnv("AI_API_KEY", "key");
    const fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);
    const ad = await generateAdAi(
      {
        unitNumber: "101",
        unitName: null,
        unitType: "شقة",
        district: "الياسمين",
        street: null,
        floorNo: null,
        rooms: 3,
        halls: 1,
        bathrooms: 2,
        area: 120,
        annualRent: 45000,
        furnished: false,
        officeName: "مكتب",
        officePhone: "0500000000",
        city: "الرياض",
      },
      { useAi: false },
    );
    expect(fetchMock).not.toHaveBeenCalled();
    expect(ad.source).toBe("template");
    expect(ad.text).toContain("الياسمين");
  });
});
