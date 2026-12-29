import { useId, useState } from "react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useNavigate } from "@tanstack/react-router";
import { useServerFn } from "@tanstack/react-start";
import { Trash2 } from "lucide-react";
import { toast } from "sonner";

import { supabase } from "@/integrations/supabase/client";
import { DELETE_CONFIRM_WORD, isDeleteConfirmed } from "@/lib/account-deletion";
import { deleteMyAccount } from "@/lib/account.functions";
import { userErrorMessage } from "@/lib/auth-errors";
import {
  AlertDialog,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
  AlertDialogTrigger,
} from "@/components/ui/alert-dialog";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";

type AccountKind = "tenant" | "owner" | "office" | "other";

/** What stays behind, per account: the other side's records. Mirrors 20261230100000. */
const KEPT: Record<AccountKind, string> = {
  tenant: "عقود إيجارك ودفعاتها وطلبات الصيانة تبقى في سجلات المكتب، لكن بلا ارتباط بحسابك.",
  owner:
    "اتفاقيات الإدارة السارية تنتهي فورًا ويُبلَّغ المكتب. العقارات التي عليها عقود أو حجوزات مؤكدة تبقى سجلًا للمستأجر والمكتب بلا اسمك، وبقية عقاراتك الخاصة تُحذف.",
  office:
    "بيانات المكتب وعقوده تبقى لفريقه. إن كنت العضو الوحيد فيُغلق المكتب: يختفي من الموقع مع عروضه، وتنتهي اتفاقياته، ويُبلَّغ عملاؤه.",
  other: "الأعمال المسجّلة لدى المكاتب تبقى في سجلاتها، لكن بلا ارتباط بحسابك.",
};

/** حذف الحساب من داخل التطبيق: آخر بطاقة في إعدادات كل نوع حساب. */
export function DeleteAccountCard({ kind }: { kind: AccountKind }) {
  const [open, setOpen] = useState(false);
  const [typed, setTyped] = useState("");
  const inputId = useId();
  const queryClient = useQueryClient();
  const navigate = useNavigate();
  const deleteAccount = useServerFn(deleteMyAccount);

  const remove = useMutation({
    mutationFn: async () => await deleteAccount(),
    onSuccess: async () => {
      toast.success("حُذف حسابك");
      await queryClient.cancelQueries();
      queryClient.clear();
      // Leave the signed-in area first: signing out re-runs its route gate, which would otherwise
      // win with its own redirect to a sign-in page. "local": the server session no longer exists.
      await navigate({ to: "/", replace: true });
      await supabase.auth.signOut({ scope: "local" });
    },
    onError: (e: Error) => toast.error(userErrorMessage(e, "تعذّر حذف الحساب — حاول مرة أخرى")),
  });

  return (
    <Card className="max-w-md border-destructive/40 shadow-deed">
      <CardHeader>
        <CardTitle className="flex items-center gap-2 text-base">
          <Trash2 className="size-4 text-destructive" />
          حذف الحساب
        </CardTitle>
      </CardHeader>
      <CardContent className="space-y-4">
        <p className="text-sm text-muted-foreground">
          يحذف حسابك وبياناتك الشخصية من جارك نهائيًا، ولا يمكن التراجع عنه.
        </p>
        <AlertDialog
          open={open}
          onOpenChange={(next) => {
            if (remove.isPending) return;
            setOpen(next);
            setTyped("");
          }}
        >
          <AlertDialogTrigger asChild>
            <Button variant="outline" className="text-destructive">
              حذف حسابي
            </Button>
          </AlertDialogTrigger>
          <AlertDialogContent className="max-h-[85dvh] w-[calc(100%-2rem)] overflow-y-auto sm:max-w-md">
            <AlertDialogHeader className="text-start sm:text-start">
              <AlertDialogTitle>حذف حسابك نهائيًا؟</AlertDialogTitle>
              <AlertDialogDescription className="leading-relaxed">
                يُحذف اسمك وجوالك وبريدك وصورتك ومحادثاتك وتقييماتك ومفضّلتك وطلباتك، وتُلغى حجوزاتك
                التي لم تُؤكَّد بعد.
              </AlertDialogDescription>
            </AlertDialogHeader>
            <p className="text-sm leading-relaxed text-muted-foreground">{KEPT[kind]}</p>
            <form
              className="space-y-4"
              onSubmit={(e) => {
                e.preventDefault();
                if (isDeleteConfirmed(typed) && !remove.isPending) remove.mutate();
              }}
            >
              <div className="space-y-1.5">
                <Label htmlFor={inputId}>للتأكيد اكتب «{DELETE_CONFIRM_WORD}»</Label>
                <Input
                  id={inputId}
                  value={typed}
                  onChange={(e) => setTyped(e.target.value)}
                  autoComplete="off"
                  disabled={remove.isPending}
                />
              </div>
              <AlertDialogFooter className="gap-2 sm:space-x-0">
                <AlertDialogCancel type="button" className="mt-0" disabled={remove.isPending}>
                  إلغاء
                </AlertDialogCancel>
                <Button
                  type="submit"
                  variant="destructive"
                  disabled={!isDeleteConfirmed(typed) || remove.isPending}
                >
                  {remove.isPending ? "جارٍ الحذف…" : "حذف الحساب نهائيًا"}
                </Button>
              </AlertDialogFooter>
            </form>
          </AlertDialogContent>
        </AlertDialog>
      </CardContent>
    </Card>
  );
}
