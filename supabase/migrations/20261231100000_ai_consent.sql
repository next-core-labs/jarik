-- موافقة صاحب الحساب على إرسال ما يكتبه أو يسجّله إلى خدمة ذكاء اصطناعي خارجية (شرط Apple 5.1.2(i)).
-- NULL = لم يوافق أو سحب موافقته. يكتبها صاحب الحساب وحده (سياسة profiles_update)، ويتحقق منها
-- الخادم قبل كل إرسال (src/lib/ai-consent.ts)، وتُحذف مع الحساب.
ALTER TABLE public.profiles ADD COLUMN IF NOT EXISTS ai_consent_at timestamptz;
COMMENT ON COLUMN public.profiles.ai_consent_at IS
  'وقت موافقة صاحب الحساب على استخدام الذكاء الاصطناعي الخارجي — NULL يعني لا موافقة';
