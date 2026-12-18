import axios from "axios";
import { useQueryClient } from "@tanstack/react-query";
import { useTranslation } from "react-i18next";
import { Button } from "@/components/ui/button";
import { ConfirmDialog } from "@/components/ui/confirm-dialog";
import { errorKey } from "@/features/auth/errors";
import type { ApiError } from "@/types/auth";

/** Query key prefix for everything on the master data pages. */
export const MASTERS = "admin-masters";

export function downloadBlob(blob: Blob, filename: string) {
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url;
  link.download = filename;
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

/**
 * The text to show for a failed save. A 422 carries a specific message from the server (for a
 * file import: which row is wrong), which is shown as sent; other problems use the translated text.
 */
export function useProblemText() {
  const { t } = useTranslation();
  return (error: unknown) => {
    if (axios.isAxiosError<ApiError>(error) && error.response?.data?.code === "VALIDATION_ERROR") {
      const message = error.response.data.errors?.[0]?.message;
      if (message) return message;
    }
    return t(errorKey(error));
  };
}

/** Other pages (farmer drop-downs, provider forms) cache these lists, so refresh everything. */
export function useRefreshMasters() {
  const queryClient = useQueryClient();
  return () => void queryClient.invalidateQueries();
}

/** Deactivating asks first (it hides the row from new choices); reactivating does not. */
export function ActiveButton({
  active,
  busy,
  onToggle,
}: {
  active: boolean;
  busy: boolean;
  onToggle: () => void;
}) {
  const { t } = useTranslation();
  if (!active)
    return (
      <Button variant="outline" size="small" disabled={busy} onClick={onToggle}>
        {t("reactivate")}
      </Button>
    );
  return (
    <ConfirmDialog
      trigger={
        <Button variant="outline" size="small" disabled={busy}>
          {t("deactivate")}
        </Button>
      }
      title={t("masterDeactivateTitle")}
      description={t("masterDeactivateBody")}
      action={t("deactivate")}
      onConfirm={onToggle}
    />
  );
}
