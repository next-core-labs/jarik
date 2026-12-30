import { Link } from "@tanstack/react-router";

import {
  AlertDialog,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { Button } from "@/components/ui/button";
import type { useAiConsent } from "@/lib/use-ai-consent";

/** What is sent, to whom, and what refusing means. The same text wherever consent is asked for. */
export function AiConsentText() {
  return (
    <div className="space-y-3 text-sm leading-relaxed text-muted-foreground">
      <p>
        تعمل هذه الميزات بخدمة <bdi>Gemini</bdi> من شركة <bdi>Google</bdi>. عند استخدامها يُرسَل إلى
        خوادم <bdi>Google</bdi>:
      </p>
      <ul className="list-disc space-y-1.5 ps-5">
        <li>
          <strong className="font-medium text-foreground">المساعد الذكي:</strong> ما تكتبه أو تلصقه
          فيه، ومنه رسائل المستأجرين.
        </li>
        <li>
          <strong className="font-medium text-foreground">كتابة إعلان:</strong> مواصفات الوحدة
          وسعرها وموقعها، واسم المكتب وهاتفه.
        </li>
        <li>
          <strong className="font-medium text-foreground">الوصف الصوتي للصيانة:</strong> تسجيلك،
          لتحويله إلى نص.
        </li>
      </ul>
      <p>لا تكتب فيها أرقام هوية أو حسابات بنكية.</p>
      <p>
        الموافقة اختيارية، وبقية التطبيق يعمل بدونها، وتسحبها متى شئت من صفحة المساعد الذكي أو من
        بطاقة طلب الصيانة.{" "}
        <Link
          to="/legal/$slug"
          params={{ slug: "privacy" }}
          className="font-medium text-foreground underline underline-offset-4"
        >
          سياسة الخصوصية
        </Link>
      </p>
    </div>
  );
}

/** Asks for consent at the moment a feature needs it. Declining goes on without the AI. */
export function AiConsentDialog({
  open,
  onOpenChange,
  consent,
  acceptLabel,
  declineLabel,
  onAccept,
  onDecline,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  consent: ReturnType<typeof useAiConsent>;
  acceptLabel: string;
  declineLabel: string;
  onAccept: () => void;
  onDecline: () => void;
}) {
  const saving = consent.save.isPending;
  return (
    <AlertDialog open={open} onOpenChange={(next) => (saving ? undefined : onOpenChange(next))}>
      <AlertDialogContent className="max-h-[85dvh] w-[calc(100%-2rem)] overflow-y-auto sm:max-w-md">
        <AlertDialogHeader className="text-start sm:text-start">
          <AlertDialogTitle>استخدام الذكاء الاصطناعي</AlertDialogTitle>
          <AlertDialogDescription className="sr-only">
            ما يُرسل إلى خدمة الذكاء الاصطناعي الخارجية، والموافقة عليه اختيارية.
          </AlertDialogDescription>
        </AlertDialogHeader>
        <AiConsentText />
        <AlertDialogFooter className="gap-2 sm:space-x-0">
          <Button
            variant="outline"
            disabled={saving}
            onClick={() => {
              onOpenChange(false);
              onDecline();
            }}
          >
            {declineLabel}
          </Button>
          <Button
            disabled={saving}
            onClick={() =>
              consent.save.mutate(true, {
                onSuccess: () => {
                  onOpenChange(false);
                  onAccept();
                },
              })
            }
          >
            {saving ? "جارٍ الحفظ…" : acceptLabel}
          </Button>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}
