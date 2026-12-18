import { NavLink, Outlet } from "react-router-dom";
import { useTranslation } from "react-i18next";

const tabs = [
  { to: "/admin/masters/geography", label: "mastersTabGeography" },
  { to: "/admin/masters/categories", label: "mastersTabCategories" },
  { to: "/admin/masters/operations", label: "mastersTabOperations" },
  { to: "/admin/masters/documents", label: "mastersTabDocuments" },
  { to: "/admin/masters/crops", label: "mastersTabCrops" },
  { to: "/admin/masters/reasons", label: "mastersTabReasons" },
] as const;

/** Tabs across the master data pages; each tab is its own route so it can be linked to. */
export function MastersLayout() {
  const { t } = useTranslation();
  return (
    <>
      <nav className="settings-tabs" aria-label={t("masters")}>
        {tabs.map((tab) => (
          <NavLink key={tab.to} to={tab.to} className="settings-tab">
            {t(tab.label)}
          </NavLink>
        ))}
      </nav>
      <Outlet />
    </>
  );
}
