// إرسال رسائل واتساب الصادرة عبر مزوّد المكتب (Meta WhatsApp Cloud أو Twilio أو TextMeBot)
// + تسجيلها في السجل. الواتساب مقفل افتراضيًا على المكاتب — الإدارة تفعّله من إعدادات هوية المكتب.
//
// وفوق ذلك `sendWhatsappAlert`: تنبيه تشغيلي فوري إلى رقم جارك نفسه (لا إلى رقم زائر)، يستخدم
// نفس المزوّدات ولا يمرّ بقفل المكتب — انظر تعليقه أدناه.

export const WHATSAPP_LOCKED_MSG = "الواتساب مقفل حاليًا — تواصل مع الإدارة لتفعيل الربط";

type SendResult = { sent: boolean; reason?: string };

/** سقف انتظار بوابة TextMeBot — الضيف ينتظر ردّ الحجز، فلا يُحتجز عند بوابة لا تردّ. */
const TEXTMEBOT_TIMEOUT_MS = 6_000;

/** أقصى طول نص نرسله (حد واتساب 4096 حرفًا) — القطع هنا لا عند المزوّد. */
const MAX_WHATSAPP_TEXT = 3000;

/** رقم تنبيهات التشغيل الافتراضي: رقم جارك. يُغيَّر من البيئة بـ WHATSAPP_ALERT_PHONE. */
const DEFAULT_ALERT_PHONE = "966595001957";

/** هل ربط الواتساب مقفل على هذا المكتب؟ يقرأ المفتاح من إعداداته (افتراضيًا مقفل). */
export async function isWhatsappLocked(orgId: string): Promise<boolean> {
  try {
    const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
    const { data } = await supabaseAdmin
      .from("org_settings")
      .select("whatsapp_locked")
      .eq("id", orgId)
      .maybeSingle();
    return data?.whatsapp_locked !== false;
  } catch {
    return true;
  }
}

function digits(phone: string) {
  const only = phone.replace(/[^\d]/g, "");
  if (only.startsWith("966")) return only;
  if (only.startsWith("0")) return `966${only.slice(1)}`;
  if (only.length === 9) return `966${only}`;
  return only;
}

async function sendViaMeta(to: string, body: string): Promise<SendResult | null> {
  const phoneId = process.env["WHATSAPP_PHONE_NUMBER_ID"];
  const token = process.env["WHATSAPP_ACCESS_TOKEN"];
  if (!phoneId || !token) return null;

  const res = await fetch(`https://graph.facebook.com/v21.0/${phoneId}/messages`, {
    method: "POST",
    headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
    body: JSON.stringify({
      messaging_product: "whatsapp",
      to,
      type: "text",
      text: { preview_url: false, body },
    }),
  });
  if (res.ok) return { sent: true };
  const text = await res.text();
  return { sent: false, reason: `Meta: ${res.status} ${text.slice(0, 200)}` };
}

async function sendViaTwilio(to: string, body: string): Promise<SendResult | null> {
  const sid = process.env["TWILIO_ACCOUNT_SID"];
  const token = process.env["TWILIO_AUTH_TOKEN"];
  const from = process.env["TWILIO_WHATSAPP_FROM"];
  if (!sid || !token || !from) return null;

  const res = await fetch(`https://api.twilio.com/2010-04-01/Accounts/${sid}/Messages.json`, {
    method: "POST",
    headers: {
      Authorization: `Basic ${btoa(`${sid}:${token}`)}`,
      "Content-Type": "application/x-www-form-urlencoded",
    },
    body: new URLSearchParams({
      To: `whatsapp:+${to}`,
      From: from.startsWith("whatsapp:") ? from : `whatsapp:${from}`,
      Body: body,
    }),
  });
  if (res.ok) return { sent: true };
  const text = await res.text();
  return { sent: false, reason: `Twilio: ${res.status} ${text.slice(0, 200)}` };
}

/**
 * TextMeBot (api.textmebot.com): بوابة واتساب بطلب GET واحد — مفتاح واحد ورقم مرسِل واحد مرتبط
 * بالبوابة، بلا قوالب معتمدة. تردّ 200 ونصًّا عند النجاح، وتردّ نص خطأ في الجسم عند الفشل (ومنه
 * «Phone number is disconnected» قبل ربط رقم المرسِل بالبوابة) — فلا يكفي `res.ok` وحده للحكم.
 */
async function sendViaTextMeBot(to: string, body: string): Promise<SendResult | null> {
  const apikey = process.env["TEXTMEBOT_API_KEY"];
  if (!apikey) return null;

  const url = new URL("https://api.textmebot.com/send.php");
  url.searchParams.set("recipient", `+${to}`);
  url.searchParams.set("apikey", apikey);
  // searchParams يُرمّز النص، فلا يستطيع اسم ضيف أو ملاحظته إضافة وسيط إلى الرابط.
  url.searchParams.set("text", body);

  const res = await fetch(url, {
    method: "GET",
    // البوابة بطيئة أحيانًا، والحجز ينتظر هذا الطلب — فلا نتركه معلّقًا بلا سقف.
    signal: AbortSignal.timeout(TEXTMEBOT_TIMEOUT_MS),
  });
  const text = (await res.text()).slice(0, 300);
  if (res.ok && !/error|not sent|invalid|disconnected/i.test(text)) return { sent: true };
  return { sent: false, reason: `TextMeBot: ${res.status} ${text}` };
}

/** المزوّدات بالترتيب: Meta ثم Twilio ثم TextMeBot. null = لا مزوّد مضبوط أصلًا. */
async function sendViaProvider(to: string, body: string): Promise<SendResult | null> {
  return (
    (await sendViaMeta(to, body)) ??
    (await sendViaTwilio(to, body)) ??
    (await sendViaTextMeBot(to, body))
  );
}

/** حالة ربط واتساب المكتب (مقفل من الإدارة؟ وهل المزوّد مضبوط؟). */
export async function whatsappProviderStatus(orgId: string) {
  const locked = await isWhatsappLocked(orgId);
  if (process.env["WHATSAPP_PHONE_NUMBER_ID"] && process.env["WHATSAPP_ACCESS_TOKEN"]) {
    return {
      configured: true,
      provider: "meta" as const,
      locked,
      message: locked ? WHATSAPP_LOCKED_MSG : null,
    };
  }
  if (
    process.env["TWILIO_ACCOUNT_SID"] &&
    process.env["TWILIO_AUTH_TOKEN"] &&
    process.env["TWILIO_WHATSAPP_FROM"]
  ) {
    return {
      configured: true,
      provider: "twilio" as const,
      locked,
      message: locked ? WHATSAPP_LOCKED_MSG : null,
    };
  }
  if (process.env["TEXTMEBOT_API_KEY"]) {
    return {
      configured: true,
      provider: "textmebot" as const,
      locked,
      message: locked ? WHATSAPP_LOCKED_MSG : null,
    };
  }
  return {
    configured: false,
    provider: null,
    locked,
    message: locked ? WHATSAPP_LOCKED_MSG : null,
  };
}

/** يرسل رسالة واتساب إن كان الربط مفعّلًا والمزوّد مضبوطًا، ويسجّلها في whatsapp_messages دائمًا. */
export async function sendWhatsappOut(input: {
  /** The office sending: its lock decides, and the message is logged against it. */
  orgId: string;
  phone: string;
  body: string;
  intent?: string | null;
  channelId?: string | null;
}): Promise<SendResult> {
  if (await isWhatsappLocked(input.orgId)) {
    return { sent: false, reason: WHATSAPP_LOCKED_MSG };
  }

  const to = digits(input.phone);
  let result: SendResult = { sent: false, reason: "لم يُضبط مزوّد واتساب بعد" };

  try {
    result = (await sendViaProvider(to, input.body.slice(0, MAX_WHATSAPP_TEXT))) ?? result;
  } catch (e) {
    result = { sent: false, reason: (e as Error).message };
  }

  const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
  await supabaseAdmin.from("whatsapp_messages").insert({
    phone: to,
    direction: "out",
    body: input.body,
    intent: input.intent ?? "رسالة صادرة",
    action_taken: result.sent ? "أُرسلت على واتساب" : `في الانتظار — ${result.reason ?? ""}`,
    channel_id: input.channelId ?? null,
    org_id: input.orgId,
  });

  return result;
}

/** رقم تنبيهات التشغيل بصيغة أرقام دولية. */
export function whatsappAlertPhone(): string {
  return digits(process.env["WHATSAPP_ALERT_PHONE"] || DEFAULT_ALERT_PHONE);
}

/**
 * تنبيه تشغيلي فوري على واتساب إلى رقم جارك — «وصل حجز الآن».
 *
 * لماذا لا يمرّ بقفل المكتب ولا بسجل واتساب المكتب: القفل يحمي **عملاء** المكاتب من رسائل تخرج
 * قبل أن تفعّل الإدارة الربط، والمرسَل إليه هنا رقم المنصة الثابت من البيئة لا رقم يأتي من زائر؛
 * ولو سُجّل في whatsapp_messages لظهر لموظفي المكتب كرسالة صادرة لعميل وهو ليس كذلك.
 *
 * الفشل لا يُرفع أبدًا: التنبيه إضافة فوق الإجراء الذي أطلقه (الحجز قائم قبله)، فيُسجَّل في
 * سجل الخادم ويعود `sent: false` بسببه.
 */
export async function sendWhatsappAlert(body: string): Promise<SendResult> {
  try {
    const result = await sendViaProvider(whatsappAlertPhone(), body.slice(0, MAX_WHATSAPP_TEXT));
    if (!result) return { sent: false, reason: "لم يُضبط مزوّد واتساب بعد" };
    if (!result.sent) console.error("[sendWhatsappAlert] تعذّر الإرسال:", result.reason);
    return result;
  } catch (e) {
    const reason = (e as Error).message;
    console.error("[sendWhatsappAlert] تعذّر الإرسال:", reason);
    return { sent: false, reason };
  }
}
