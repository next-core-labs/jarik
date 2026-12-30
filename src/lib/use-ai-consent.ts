import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";

import { supabase } from "@/integrations/supabase/client";
import { userErrorMessage } from "@/lib/auth-errors";

const QUERY_KEY = ["ai-consent"];

async function ownId(): Promise<string> {
  const { data } = await supabase.auth.getUser();
  if (!data.user) throw new Error("سجّل دخولك أولًا");
  return data.user.id;
}

/**
 * The account's consent to the outside AI service. One consent covers the three features listed in
 * AiConsentText; the server checks it again before sending anything (src/lib/ai-consent.ts).
 */
export function useAiConsent() {
  const queryClient = useQueryClient();
  const consent = useQuery({
    queryKey: QUERY_KEY,
    queryFn: async () => {
      const { data, error } = await supabase
        .from("profiles")
        .select("ai_consent_at")
        .eq("id", await ownId())
        .maybeSingle();
      if (error) throw error;
      return Boolean(data?.ai_consent_at);
    },
  });

  const save = useMutation({
    mutationFn: async (granted: boolean) => {
      const { data, error } = await supabase
        .from("profiles")
        .update({ ai_consent_at: granted ? new Date().toISOString() : null })
        .eq("id", await ownId())
        .select("id");
      if (error) throw error;
      if (!data.length) throw new Error("تعذّر حفظ اختيارك — حاول مرة أخرى");
      return granted;
    },
    onSuccess: (granted) => queryClient.setQueryData(QUERY_KEY, granted),
    onError: (e: Error) => toast.error(userErrorMessage(e, "تعذّر حفظ اختيارك")),
  });

  return { ...consent, granted: consent.data === true, save };
}
