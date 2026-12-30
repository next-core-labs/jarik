import type { ServerCtx } from "@/lib/server-context";

/** Shown when a request reaches the server without the account's consent. */
export const AI_CONSENT_REQUIRED = "وافق أولًا على إرسال ما تكتبه إلى خدمة الذكاء الاصطناعي";

/**
 * Whether the caller agreed to have what they write or record sent to the outside AI service
 * (Apple 5.1.2(i)). Fails closed: a failed lookup means nothing is sent.
 */
export async function hasAiConsent(ctx: ServerCtx): Promise<boolean> {
  const { data, error } = await ctx.supabase
    .from("profiles")
    .select("ai_consent_at")
    .eq("id", ctx.userId)
    .maybeSingle();
  return !error && Boolean(data?.ai_consent_at);
}
