import { useEffect, useId, useRef, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Bell, CheckCheck } from "lucide-react";
import { useTranslation } from "react-i18next";
import { useLocation, useNavigate } from "react-router-dom";
import { notificationsApi, type AppNotification } from "@/api/notifications.api";
import { LoadingSpinner } from "@/components/common/shared";
import { Button } from "@/components/ui/button";
import { useAuth } from "@/stores/auth";

/** Unread count is polled; the list is fetched only while the panel is open. */
export const NOTIFICATION_POLL_MS = 30_000;

function useRelativeTime() {
  const { i18n } = useTranslation();
  const format = new Intl.RelativeTimeFormat(i18n.language === "te" ? "te-IN" : "en-IN", {
    numeric: "auto",
  });
  return (iso: string) => {
    const seconds = Math.round((new Date(iso).getTime() - Date.now()) / 1000);
    const steps: [Intl.RelativeTimeFormatUnit, number][] = [
      ["day", 86_400],
      ["hour", 3_600],
      ["minute", 60],
    ];
    for (const [unit, size] of steps)
      if (Math.abs(seconds) >= size) return format.format(Math.round(seconds / size), unit);
    return format.format(0, "minute");
  };
}

/** Where a notification leads in the current portal, if anywhere. */
function useTargetOf() {
  const { pathname } = useLocation();
  const portal = pathname.split("/")[1];
  return (item: AppNotification) => {
    if (item.entityType !== "booking" || !item.entityId) return null;
    if (portal === "farmer" || portal === "provider") return `/${portal}/bookings/${item.entityId}`;
    // Operators see bookings as jobs.
    if (portal === "operator") return `/operator/jobs/${item.entityId}`;
    return null;
  };
}

function NotificationItem({
  item,
  target,
  onRead,
  onOpen,
}: {
  item: AppNotification;
  target: string | null;
  onRead: (id: string) => void;
  onOpen: (to: string) => void;
}) {
  const { t } = useTranslation();
  const ago = useRelativeTime();
  const params = item.params ?? {};
  const unread = !item.readAt;
  return (
    <li className={"notification-item" + (unread ? " unread" : "")}>
      <button
        type="button"
        className="notification-button"
        onClick={() => {
          if (unread) onRead(item.id);
          if (target) onOpen(target);
        }}
        aria-label={
          t("notif_" + item.eventCode + "_title", { ...params, defaultValue: t("notifGeneric") }) +
          (target ? ". " + t("notifOpen") : unread ? ". " + t("notifMarkRead") : "")
        }
      >
        {unread && <span className="notification-dot" aria-hidden="true" />}
        <span className="notification-text">
          <strong>
            {t("notif_" + item.eventCode + "_title", {
              ...params,
              defaultValue: t("notifGeneric"),
            })}
          </strong>
          <span>{t("notif_" + item.eventCode + "_body", { ...params, defaultValue: "" })}</span>
          <time dateTime={item.createdAt} className="muted">
            {ago(item.createdAt)}
          </time>
        </span>
      </button>
    </li>
  );
}

export function NotificationBell() {
  const { t } = useTranslation();
  const userId = useAuth((state) => state.user?.id);
  const queryClient = useQueryClient();
  const navigate = useNavigate();
  const targetOf = useTargetOf();
  const [open, setOpen] = useState(false);
  const panelId = useId();
  const root = useRef<HTMLDivElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const key = ["notifications", userId] as const;

  const count = useQuery({
    queryKey: [...key, "count"],
    queryFn: notificationsApi.unreadCount,
    enabled: Boolean(userId),
    refetchInterval: NOTIFICATION_POLL_MS,
    refetchIntervalInBackground: false,
    refetchOnWindowFocus: true,
    staleTime: 10_000,
  });
  const list = useQuery({
    queryKey: [...key, "list"],
    queryFn: () => notificationsApi.list({ limit: 10 }),
    enabled: Boolean(userId) && open,
  });
  const refresh = () => void queryClient.invalidateQueries({ queryKey: key });
  const markRead = useMutation({
    mutationFn: (id: string) => notificationsApi.markRead(id),
    onSuccess: refresh,
  });
  const markAll = useMutation({
    mutationFn: () => notificationsApi.markAllRead(),
    onSuccess: refresh,
  });

  // Close on outside click; Escape closes and returns focus to the bell.
  useEffect(() => {
    if (!open) return;
    const onPointer = (event: PointerEvent) => {
      if (!root.current?.contains(event.target as Node)) setOpen(false);
    };
    document.addEventListener("pointerdown", onPointer);
    return () => document.removeEventListener("pointerdown", onPointer);
  }, [open]);

  const unread = count.data ?? 0;
  const badge = unread > 99 ? "99+" : String(unread);
  return (
    <div
      className="notification-bell"
      ref={root}
      onKeyDown={(event) => {
        if (event.key === "Escape" && open) {
          event.stopPropagation();
          setOpen(false);
          trigger.current?.focus();
        }
      }}
    >
      <Button
        ref={trigger}
        size="icon"
        variant="ghost"
        aria-label={unread ? t("notificationsUnread", { count: unread }) : t("notifications")}
        aria-expanded={open}
        aria-controls={panelId}
        onClick={() => setOpen(!open)}
      >
        <Bell aria-hidden="true" />
        {unread > 0 && (
          <span className="notification-badge" aria-hidden="true">
            {badge}
          </span>
        )}
      </Button>
      {open && (
        <section id={panelId} className="notification-panel" aria-label={t("notifications")}>
          <header>
            <h2>{t("notifications")}</h2>
            <Button
              variant="ghost"
              size="small"
              disabled={unread === 0 || markAll.isPending}
              onClick={() => markAll.mutate()}
            >
              <CheckCheck size={16} aria-hidden="true" />
              {t("notifMarkAllRead")}
            </Button>
          </header>
          {list.isPending ? (
            <div className="notification-empty" role="status">
              <LoadingSpinner />
              {t("loading")}
            </div>
          ) : list.isError ? (
            <p className="notification-empty" role="alert">
              {t("error")}
            </p>
          ) : list.data.items.length === 0 ? (
            <p className="notification-empty">{t("notifNone")}</p>
          ) : (
            <ul className="notification-list">
              {list.data.items.map((item) => (
                <NotificationItem
                  key={item.id}
                  item={item}
                  target={targetOf(item)}
                  onRead={(id) => markRead.mutate(id)}
                  onOpen={(to) => {
                    setOpen(false);
                    navigate(to);
                  }}
                />
              ))}
            </ul>
          )}
        </section>
      )}
    </div>
  );
}
