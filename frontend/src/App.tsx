import { lazy, Suspense, useEffect } from "react";
import { Navigate, Route, Routes } from "react-router-dom";
import { PublicLayout } from "@/layouts/PublicLayout";
import { AuthLayout } from "@/layouts/AuthLayout";
import {
  AccountLayout,
  AdminLayout,
  FarmerLayout,
  OperatorLayout,
  ProviderLayout,
} from "@/layouts/DashboardLayout";
import { InfoPage, LandingPage, ServicesPage } from "@/pages/public/PublicPages";
import { RouteErrorPage } from "@/pages/errors/ErrorPages";
import { LoginPage } from "@/pages/auth/LoginPage";
import { AccountRegistrationPage, RoleRegistrationPage } from "@/pages/auth/RegisterPages";
import { OnboardingPage, SelectRolePage } from "@/pages/auth/SessionPages";
import { restoreSession } from "@/features/auth/session";
import { GuestRoute, PermissionGuard, ProtectedRoute, RoleGuard, portalFor } from "@/routes/access";
import { permissions } from "@/constants/roles";
import { useAuth } from "@/stores/auth";
import { FullPageLoader } from "@/components/common/shared";

/* Portal pages load on demand (one chunk per module); the public site and sign-in stay eager. */
const AccountPage = lazy(() =>
  import("@/pages/profile/AccountPages").then((m) => ({ default: m.AccountPage })),
);
const ChangePasswordPage = lazy(() =>
  import("@/pages/profile/AccountPages").then((m) => ({ default: m.ChangePasswordPage })),
);
const FarmerDashboard = lazy(() =>
  import("@/pages/farmer/FarmerDashboard").then((m) => ({ default: m.FarmerDashboard })),
);
const EquipmentDetailPage = lazy(() =>
  import("@/pages/provider/EquipmentPages").then((m) => ({ default: m.EquipmentDetailPage })),
);
const EquipmentListPage = lazy(() =>
  import("@/pages/provider/EquipmentPages").then((m) => ({ default: m.EquipmentListPage })),
);
const EquipmentNewPage = lazy(() =>
  import("@/pages/provider/EquipmentPages").then((m) => ({ default: m.EquipmentNewPage })),
);
const AvailabilityPage = lazy(() =>
  import("@/pages/provider/AvailabilityPage").then((m) => ({ default: m.AvailabilityPage })),
);
const CoveragePage = lazy(() =>
  import("@/pages/provider/CoveragePage").then((m) => ({ default: m.CoveragePage })),
);
const OperatorDetailPage = lazy(() =>
  import("@/pages/provider/OperatorPages").then((m) => ({ default: m.OperatorDetailPage })),
);
const OperatorListPage = lazy(() =>
  import("@/pages/provider/OperatorPages").then((m) => ({ default: m.OperatorListPage })),
);
const OperatorNewPage = lazy(() =>
  import("@/pages/provider/OperatorPages").then((m) => ({ default: m.OperatorNewPage })),
);
const ProviderDashboard = lazy(() =>
  import("@/pages/provider/ProviderDashboard").then((m) => ({ default: m.ProviderDashboard })),
);
const ProviderBankPage = lazy(() =>
  import("@/pages/provider/ProviderPages").then((m) => ({ default: m.ProviderBankPage })),
);
const ProviderDocumentsPage = lazy(() =>
  import("@/pages/provider/ProviderPages").then((m) => ({ default: m.ProviderDocumentsPage })),
);
const ProviderProfilePage = lazy(() =>
  import("@/pages/provider/ProviderPages").then((m) => ({ default: m.ProviderProfilePage })),
);
const AdminDashboard = lazy(() =>
  import("@/pages/admin/AdminDashboard").then((m) => ({ default: m.AdminDashboard })),
);
const CalendarPage = lazy(() =>
  import("@/pages/provider/CalendarPage").then((m) => ({ default: m.CalendarPage })),
);
const OperatorJobsPage = lazy(() =>
  import("@/pages/operator/OperatorJobPages").then((m) => ({ default: m.OperatorJobsPage })),
);
const OperatorJobDetailPage = lazy(() =>
  import("@/pages/operator/OperatorJobPages").then((m) => ({ default: m.OperatorJobDetailPage })),
);
const OperatorDashboard = lazy(() =>
  import("@/pages/operator/OperatorDashboard").then((m) => ({ default: m.OperatorDashboard })),
);
const AdminFarmerDetailPage = lazy(() =>
  import("@/pages/admin/farmers/FarmerAdminPages").then((m) => ({
    default: m.AdminFarmerDetailPage,
  })),
);
const AdminFarmersPage = lazy(() =>
  import("@/pages/admin/farmers/FarmerAdminPages").then((m) => ({ default: m.AdminFarmersPage })),
);
const AssistedDetailPage = lazy(() =>
  import("@/pages/admin/farmers/FarmerAdminPages").then((m) => ({ default: m.AssistedDetailPage })),
);
const AssistedListPage = lazy(() =>
  import("@/pages/admin/farmers/FarmerAdminPages").then((m) => ({ default: m.AssistedListPage })),
);
const AssistedNewPage = lazy(() =>
  import("@/pages/admin/farmers/FarmerAdminPages").then((m) => ({ default: m.AssistedNewPage })),
);
const AssistedPlotNewPage = lazy(() =>
  import("@/pages/admin/farmers/FarmerAdminPages").then((m) => ({
    default: m.AssistedPlotNewPage,
  })),
);
const FarmerProfilePage = lazy(() =>
  import("@/pages/farmer/FarmerPages").then((m) => ({ default: m.FarmerProfilePage })),
);
const PlotEditPage = lazy(() =>
  import("@/pages/farmer/FarmerPages").then((m) => ({ default: m.PlotEditPage })),
);
const PlotsListPage = lazy(() =>
  import("@/pages/farmer/FarmerPages").then((m) => ({ default: m.PlotsListPage })),
);
const AdminProviderReviewPage = lazy(() =>
  import("@/pages/admin/providers/ProviderAdminPages").then((m) => ({
    default: m.AdminProviderReviewPage,
  })),
);
const AdminProvidersPage = lazy(() =>
  import("@/pages/admin/providers/ProviderAdminPages").then((m) => ({
    default: m.AdminProvidersPage,
  })),
);
const RateCapsPage = lazy(() =>
  import("@/pages/admin/settings/RateCapsPage").then((m) => ({ default: m.RateCapsPage })),
);
const SettingsLayout = lazy(() =>
  import("@/pages/admin/settings/SettingsLayout").then((m) => ({ default: m.SettingsLayout })),
);
const CancellationRulesPage = lazy(() =>
  import("@/pages/admin/settings/CancellationRulesPage").then((m) => ({
    default: m.CancellationRulesPage,
  })),
);
const BookingSettingsPage = lazy(() =>
  import("@/pages/admin/settings/BookingSettingsPage").then((m) => ({
    default: m.BookingSettingsPage,
  })),
);
const MastersLayout = lazy(() =>
  import("@/pages/admin/masters/MastersLayout").then((m) => ({ default: m.MastersLayout })),
);
const DistrictsPage = lazy(() =>
  import("@/pages/admin/masters/GeographyPages").then((m) => ({ default: m.DistrictsPage })),
);
const MandalsPage = lazy(() =>
  import("@/pages/admin/masters/GeographyPages").then((m) => ({ default: m.MandalsPage })),
);
const VillagesPage = lazy(() =>
  import("@/pages/admin/masters/GeographyPages").then((m) => ({ default: m.VillagesPage })),
);
const CategoriesPage = lazy(() =>
  import("@/pages/admin/masters/CategoriesPage").then((m) => ({ default: m.CategoriesPage })),
);
const OperationsPage = lazy(() =>
  import("@/pages/admin/masters/CatalogPages").then((m) => ({ default: m.OperationsPage })),
);
const DocumentTypesPage = lazy(() =>
  import("@/pages/admin/masters/CatalogPages").then((m) => ({ default: m.DocumentTypesPage })),
);
const CropsPage = lazy(() =>
  import("@/pages/admin/masters/CatalogPages").then((m) => ({ default: m.CropsPage })),
);
const RejectionReasonsPage = lazy(() =>
  import("@/pages/admin/masters/CatalogPages").then((m) => ({ default: m.RejectionReasonsPage })),
);
const UserCreatePage = lazy(() =>
  import("@/pages/admin/users/UserPages").then((m) => ({ default: m.UserCreatePage })),
);
const UserDetailPage = lazy(() =>
  import("@/pages/admin/users/UserPages").then((m) => ({ default: m.UserDetailPage })),
);
const UserListPage = lazy(() =>
  import("@/pages/admin/users/UserPages").then((m) => ({ default: m.UserListPage })),
);
const SearchPage = lazy(() =>
  import("@/pages/farmer/search/SearchPage").then((m) => ({ default: m.SearchPage })),
);
const BookRequestPage = lazy(() =>
  import("@/pages/farmer/bookings/FarmerBookingPages").then((m) => ({
    default: m.BookRequestPage,
  })),
);
const FarmerBookingsPage = lazy(() =>
  import("@/pages/farmer/bookings/FarmerBookingPages").then((m) => ({
    default: m.FarmerBookingsPage,
  })),
);
const FarmerBookingDetailPage = lazy(() =>
  import("@/pages/farmer/bookings/FarmerBookingPages").then((m) => ({
    default: m.FarmerBookingDetailPage,
  })),
);
const ProviderRequestsPage = lazy(() =>
  import("@/pages/provider/bookings/ProviderBookingPages").then((m) => ({
    default: m.ProviderRequestsPage,
  })),
);
const ProviderBookingsPage = lazy(() =>
  import("@/pages/provider/bookings/ProviderBookingPages").then((m) => ({
    default: m.ProviderBookingsPage,
  })),
);
const ProviderBookingDetailPage = lazy(() =>
  import("@/pages/provider/bookings/ProviderBookingPages").then((m) => ({
    default: m.ProviderBookingDetailPage,
  })),
);
const ServiceDetailPage = lazy(() =>
  import("@/pages/farmer/search/ServiceDetailPage").then((m) => ({ default: m.ServiceDetailPage })),
);

const FarmerPaymentsPage = lazy(() =>
  import("@/pages/money/MoneyPages").then((m) => ({ default: m.FarmerPaymentsPage })),
);
const ProviderEarningsPage = lazy(() =>
  import("@/pages/money/MoneyPages").then((m) => ({ default: m.ProviderEarningsPage })),
);
const AdminBookingsPage = lazy(() =>
  import("@/pages/admin/bookings/AdminBookingPages").then((m) => ({
    default: m.AdminBookingsPage,
  })),
);
const AdminBookingDetailPage = lazy(() =>
  import("@/pages/admin/bookings/AdminBookingPages").then((m) => ({
    default: m.AdminBookingDetailPage,
  })),
);

export default function App() {
  const activeRole = useAuth((state) => state.activeRole);
  const portal = portalFor(activeRole);
  const dashboard = portal ? "/" + portal + "/dashboard" : undefined;
  useEffect(() => {
    void restoreSession();
  }, []);
  return (
    <Suspense fallback={<FullPageLoader />}>
      <Routes>
        <Route element={<PublicLayout />}>
          <Route index element={<LandingPage />} />
          <Route path="services" element={<ServicesPage />} />
          <Route path="about" element={<InfoPage kind="about" />} />
          <Route path="help" element={<InfoPage kind="help" />} />
          <Route path="terms" element={<InfoPage kind="terms" />} />
          <Route path="privacy" element={<InfoPage kind="privacy" />} />
          <Route path="403" element={<RouteErrorPage code={403} dashboard={dashboard} />} />
          <Route path="404" element={<RouteErrorPage code={404} dashboard={dashboard} />} />
          <Route path="*" element={<Navigate to="/404" replace />} />
        </Route>
        <Route element={<GuestRoute />}>
          <Route element={<AuthLayout />}>
            <Route path="login" element={<LoginPage />} />
            <Route path="register" element={<RoleRegistrationPage />} />
            <Route path="register/account" element={<AccountRegistrationPage />} />
          </Route>
        </Route>
        <Route element={<ProtectedRoute />}>
          <Route element={<AccountLayout />}>
            <Route path="onboarding" element={<OnboardingPage />} />
            <Route path="select-role" element={<SelectRolePage />} />
            <Route path="profile" element={<AccountPage />} />
            <Route path="account/password" element={<ChangePasswordPage />} />
          </Route>
          <Route path="farmer" element={<RoleGuard portal="farmer" />}>
            <Route index element={<Navigate to="dashboard" replace />} />
            <Route element={<FarmerLayout />}>
              <Route path="dashboard" element={<FarmerDashboard />} />
              <Route path="profile" element={<FarmerProfilePage />} />
              <Route path="plots" element={<PlotsListPage />} />
              <Route path="plots/new" element={<PlotEditPage />} />
              <Route path="plots/:plotId" element={<PlotEditPage />} />
              <Route path="search" element={<SearchPage />} />
              <Route path="search/:equipmentServiceId" element={<ServiceDetailPage />} />
              <Route path="book/:equipmentServiceId" element={<BookRequestPage />} />
              <Route path="bookings" element={<FarmerBookingsPage />} />
              <Route path="bookings/:bookingId" element={<FarmerBookingDetailPage />} />
              <Route path="payments" element={<FarmerPaymentsPage />} />
            </Route>
            <Route path="*" element={<Navigate to="/404" replace />} />
          </Route>
          <Route path="provider" element={<RoleGuard portal="provider" />}>
            <Route index element={<Navigate to="dashboard" replace />} />
            <Route element={<ProviderLayout />}>
              <Route path="dashboard" element={<ProviderDashboard />} />
              <Route path="profile" element={<ProviderProfilePage />} />
              <Route path="documents" element={<ProviderDocumentsPage />} />
              <Route path="bank" element={<ProviderBankPage />} />
              <Route path="coverage" element={<CoveragePage />} />
              <Route path="availability" element={<AvailabilityPage />} />
              <Route path="operators" element={<OperatorListPage />} />
              <Route path="operators/new" element={<OperatorNewPage />} />
              <Route path="operators/:operatorId" element={<OperatorDetailPage />} />
              <Route path="equipment" element={<EquipmentListPage />} />
              <Route path="equipment/new" element={<EquipmentNewPage />} />
              <Route path="equipment/:equipmentId" element={<EquipmentDetailPage />} />
              <Route path="requests" element={<ProviderRequestsPage />} />
              <Route path="bookings" element={<ProviderBookingsPage />} />
              <Route path="bookings/:bookingId" element={<ProviderBookingDetailPage />} />
              <Route path="calendar" element={<CalendarPage />} />
              <Route path="earnings" element={<ProviderEarningsPage />} />
            </Route>
            <Route path="*" element={<Navigate to="/404" replace />} />
          </Route>
          <Route path="operator" element={<RoleGuard portal="operator" />}>
            <Route index element={<Navigate to="dashboard" replace />} />
            <Route element={<OperatorLayout />}>
              <Route path="dashboard" element={<OperatorDashboard />} />
              <Route path="jobs" element={<OperatorJobsPage />} />
              <Route path="jobs/:jobId" element={<OperatorJobDetailPage />} />
            </Route>
            <Route path="*" element={<Navigate to="/404" replace />} />
          </Route>
          <Route path="admin" element={<RoleGuard portal="admin" />}>
            <Route index element={<Navigate to="dashboard" replace />} />
            <Route element={<AdminLayout />}>
              <Route path="dashboard" element={<AdminDashboard />} />
              <Route element={<PermissionGuard permission={permissions.providerView} />}>
                <Route path="providers" element={<AdminProvidersPage />} />
                <Route path="providers/:providerId" element={<AdminProviderReviewPage />} />
              </Route>
              <Route element={<PermissionGuard permission={permissions.bookingView} />}>
                <Route path="bookings" element={<AdminBookingsPage />} />
                <Route path="bookings/:bookingId" element={<AdminBookingDetailPage />} />
              </Route>
              <Route element={<PermissionGuard permission={permissions.farmerView} />}>
                <Route path="farmers" element={<AdminFarmersPage />} />
                <Route path="farmers/:farmerId" element={<AdminFarmerDetailPage />} />
              </Route>
              <Route element={<PermissionGuard permission={permissions.farmerRegisterAssisted} />}>
                <Route path="assisted-registration" element={<AssistedListPage />} />
                <Route path="assisted-registration/new" element={<AssistedNewPage />} />
                <Route path="assisted-registration/:farmerId" element={<AssistedDetailPage />} />
                <Route
                  path="assisted-registration/:farmerId/plots/new"
                  element={<AssistedPlotNewPage />}
                />
              </Route>
              <Route element={<PermissionGuard permission={permissions.usersManage} />}>
                <Route path="users" element={<UserListPage />} />
                <Route path="users/new" element={<UserCreatePage />} />
                <Route path="users/:userId" element={<UserDetailPage />} />
              </Route>
              <Route element={<PermissionGuard permission={permissions.settingsManage} />}>
                <Route path="masters" element={<MastersLayout />}>
                  <Route index element={<Navigate to="geography" replace />} />
                  <Route path="geography" element={<DistrictsPage />} />
                  <Route path="geography/:districtId" element={<MandalsPage />} />
                  <Route path="geography/:districtId/:mandalId" element={<VillagesPage />} />
                  <Route path="categories" element={<CategoriesPage />} />
                  <Route path="operations" element={<OperationsPage />} />
                  <Route path="documents" element={<DocumentTypesPage />} />
                  <Route path="crops" element={<CropsPage />} />
                  <Route path="reasons" element={<RejectionReasonsPage />} />
                </Route>
                <Route path="settings" element={<SettingsLayout />}>
                  <Route index element={<RateCapsPage />} />
                  <Route path="cancellation" element={<CancellationRulesPage />} />
                  <Route path="booking" element={<BookingSettingsPage />} />
                </Route>
              </Route>
            </Route>
            <Route path="*" element={<Navigate to="/404" replace />} />
          </Route>
        </Route>
      </Routes>
    </Suspense>
  );
}
