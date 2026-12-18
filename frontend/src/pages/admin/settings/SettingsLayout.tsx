import { NavLink, Outlet } from "react-router-dom";
import { useTranslation } from "react-i18next";

const tabs = [
  { to: "/admin/settings", label: "settingsTabRateCaps", end: true },
  { to: "/admin/settings/cancellation", label: "settingsTabCancellation", end: false },
  { to: "/admin/settings/booking", label: "settingsTabBooking", end: false },
] as const;

/** Tabs across the admin settings pages; each tab is its own route so it can be linked to. */
export function SettingsLayout() {
  const { t } = useTranslation();
  return (
    <>
      <nav className="settings-tabs" aria-label={t("settings")}>
        {tabs.map((tab) => (
          <NavLink key={tab.to} to={tab.to} end={tab.end} className="settings-tab">
            {t(tab.label)}
          </NavLink>
        ))}
      </nav>
      <Outlet />
    </>
  );
}
