import { useEffect } from 'react';
import { BrowserRouter, Navigate, Route, Routes } from 'react-router-dom';
import { LangProvider } from './i18n';
import LoginPage from './pages/LoginPage';
import SetPasswordPage from './pages/SetPasswordPage';
import ForgotPasswordPage from './pages/ForgotPasswordPage';
import DashboardPage from './pages/DashboardPage';
import ConversationsPage from './pages/ConversationsPage';
import ConversationDetailPage from './pages/ConversationDetailPage';
import ConnectionsPage from './pages/ConnectionsPage';
import SettingsPage from './pages/SettingsPage';
import LogsPage from './pages/LogsPage';
import CatalogPage from './pages/CatalogPage';
import TrainingPage from './pages/TrainingPage';
import SimulatorPage from './pages/SimulatorPage';
import OrdersPage from './pages/OrdersPage';
import LeadsPage from './pages/LeadsPage';
import DirectHistoryPage from './pages/DirectHistoryPage';
import ContentLinkingPage from './pages/ContentLinkingPage';
import SizeChartsPage from './pages/SizeChartsPage';
import TenantsPage from './pages/admin/TenantsPage';
import TenantDetailPage from './pages/admin/TenantDetailPage';
import StatsPage from './pages/admin/StatsPage';
import PlanConfigPage from './pages/admin/PlanConfigPage';
import RegisterPage from './pages/RegisterPage';
import SetupPage from './pages/onboarding/SetupPage';
import SuccessPage from './pages/onboarding/SuccessPage';
import AuthorizePage from './pages/claude/AuthorizePage';
import { ClaudeDonePage, ClaudeInstagramPage, ClaudeShopifyPage } from './pages/claude/HandoffPages';
import { ConnectDonePage, ConnectPage } from './pages/connect/ConnectPages';
import { SetupWithClaudePage } from './pages/claude/SetupWithClaudePage';
import { TenantProvider } from './contexts/TenantContext';
import Layout from './components/Layout';
import { SITE_URL } from './lib/site';

function PrivateRoute({ children }: { children: React.ReactNode }) {
  const token = localStorage.getItem('accessToken');
  return token ? <>{children}</> : <Navigate to="/login" replace />;
}

/**
 * The landing and legal pages moved to the marketing site (apps/web). nginx redirects these paths in production;
 * this covers dev and anything that slips through.
 */
function ToSite({ path }: { path: string }) {
  useEffect(() => {
    window.location.replace(`${SITE_URL}${path}`);
  }, [path]);
  return null;
}

export default function App() {
  return (
    <LangProvider>
    <TenantProvider>
    <BrowserRouter>
      <Routes>
        <Route path="/welcome" element={<ToSite path="/" />} />
        <Route path="/privacy" element={<ToSite path="/privacy" />} />
        <Route path="/terms" element={<ToSite path="/terms" />} />
        <Route path="/data-deletion" element={<ToSite path="/data-deletion" />} />
        <Route path="/login" element={<LoginPage />} />
        <Route path="/set-password" element={<SetPasswordPage />} />
        <Route path="/forgot-password" element={<ForgotPasswordPage />} />
        <Route path="/register" element={<RegisterPage />} />
        {/* Setup from Claude: the consent page and the pages Claude's links open. Public: each authorizes itself. */}
        <Route path="/claude" element={<SetupWithClaudePage />} />
        <Route path="/claude/authorize" element={<AuthorizePage />} />
        <Route path="/claude/instagram" element={<ClaudeInstagramPage />} />
        <Route path="/claude/shopify" element={<ClaudeShopifyPage />} />
        <Route path="/claude/done" element={<ClaudeDonePage />} />
        {/* A connect link: an owner allows reading their Direct and connects Instagram, without signing in. */}
        <Route path="/connect" element={<ConnectPage />} />
        <Route path="/connect/done" element={<ConnectDonePage />} />
        {/* Setup is full-screen, outside the admin layout. */}
        <Route path="/onboarding" element={<PrivateRoute><SetupPage /></PrivateRoute>} />
        <Route path="/onboarding/done" element={<PrivateRoute><SuccessPage /></PrivateRoute>} />
        <Route
          path="/"
          element={
            <PrivateRoute>
              <Layout />
            </PrivateRoute>
          }
        >
          <Route index element={<DashboardPage />} />
          <Route path="orders" element={<OrdersPage />} />
          <Route path="leads" element={<LeadsPage />} />
          <Route path="direct-history" element={<DirectHistoryPage />} />
          <Route path="conversations" element={<ConversationsPage />} />
          <Route path="conversations/:id" element={<ConversationDetailPage />} />
          <Route path="catalog" element={<CatalogPage />} />
          <Route path="connections" element={<ConnectionsPage />} />
          <Route path="training" element={<TrainingPage />} />
          <Route path="simulator" element={<SimulatorPage />} />
          <Route path="content-linking" element={<ContentLinkingPage />} />
          <Route path="size-charts" element={<SizeChartsPage />} />
          <Route path="settings/:section?" element={<SettingsPage />} />
          <Route path="logs" element={<LogsPage />} />
          <Route path="admin/stores" element={<TenantsPage />} />
          <Route path="admin/stores/:id" element={<TenantDetailPage />} />
          <Route path="admin/analytics" element={<StatsPage />} />
          <Route path="admin/config" element={<PlanConfigPage />} />
        </Route>
      </Routes>
    </BrowserRouter>
    </TenantProvider>
    </LangProvider>
  );
}
