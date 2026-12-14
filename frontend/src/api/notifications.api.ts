import type { ApiResponse } from "@/types/auth";
import { api } from "./axios";

export interface AppNotification {
  id: string;
  /** Rendered through i18n: `notif_<CODE>_title` and `notif_<CODE>_body`. */
  eventCode: string;
  params: Record<string, string | number | boolean | null>;
  entityType: string | null;
  entityId: string | null;
  readAt: string | null;
  createdAt: string;
}
export interface NotificationPage {
  items: AppNotification[];
  nextCursor: string | null;
}

export const notificationsApi = {
  list: async (query: { cursor?: string; limit?: number; unread?: boolean } = {}) =>
    (
      await api.get<ApiResponse<NotificationPage>>("/notifications", {
        params: {
          limit: query.limit ?? 10,
          ...(query.cursor ? { cursor: query.cursor } : {}),
          ...(query.unread ? { unread: "true" } : {}),
        },
      })
    ).data.data,
  unreadCount: async () =>
    (await api.get<ApiResponse<{ count: number }>>("/notifications/unread-count")).data.data.count,
  markRead: async (id: string) =>
    (await api.post<ApiResponse<AppNotification>>("/notifications/" + id + "/read")).data.data,
  markAllRead: async () =>
    (await api.post<ApiResponse<{ updated: number }>>("/notifications/read-all")).data.data,
};
