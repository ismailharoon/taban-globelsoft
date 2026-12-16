import React, { Suspense, lazy } from 'react';
import { Routes, Route, Navigate } from 'react-router-dom';
import { usePortal } from './context/PortalContext';
import Layout from './components/Layout';
import Login from './pages/Login';

const Dashboard = lazy(() => import('./pages/Dashboard'));
const FlightBookings = lazy(() => import('./pages/FlightBookings'));
const FlightManagement = lazy(() => import('./pages/FlightManagement'));
const FlightPOS = lazy(() => import('./pages/FlightPOS'));
const SegmentManagement = lazy(() => import('./pages/SegmentManagement'));
const FlownFlights = lazy(() => import('./pages/FlownFlights'));
const ManageSubAgents = lazy(() => import('./pages/ManageSubAgents'));
const ManageAdmins = lazy(() => import('./pages/ManageAdmins'));

function PageFallback() {
  return (
    <div className="space-y-4 animate-pulse py-4">
      <div className="h-6 w-52 rounded-lg bg-slate-200" />
      <div className="h-44 w-full rounded-xl bg-white border border-slate-200" />
    </div>
  );
}

function getFirstAllowedAdminRoute(hasPermission, isMasterAdmin) {
  if (hasPermission('bookings')) return '/FlightBookings';
  if (hasPermission('searchFlight')) return '/FlightPOS';
  if (hasPermission('dashboard')) return '/Dashboard';
  if (hasPermission('segments')) return '/SegmentManagement';
  if (hasPermission('subAgents')) return '/ManageSubAgents';
  if (isMasterAdmin) return '/ManageAdmins';
  return '/login';
}

function ProtectedShell({ children, adminOnly = false, masterOnly = false, permKey = '' }) {
  const { user, isSubAgent, isMasterAdmin, hasPermission } = usePortal();
  if (!user) {
    return <Navigate to="/login" replace />;
  }
  if (masterOnly && !isMasterAdmin) {
    return (
      <Navigate
        to={isSubAgent ? '/FlightPOS' : getFirstAllowedAdminRoute(hasPermission, isMasterAdmin)}
        replace
      />
    );
  }
  if (adminOnly && isSubAgent) {
    return <Navigate to="/FlightPOS" replace />;
  }
  if (!isSubAgent && permKey && !hasPermission(permKey)) {
    return <Navigate to={getFirstAllowedAdminRoute(hasPermission, isMasterAdmin)} replace />;
  }
  return (
    <Layout>
      <Suspense fallback={<PageFallback />}>{children}</Suspense>
    </Layout>
  );
}

export default function App() {
  const { isSubAgent, isMasterAdmin, hasPermission } = usePortal();
  const defaultRoute = isSubAgent
    ? '/FlightPOS'
    : getFirstAllowedAdminRoute(hasPermission, isMasterAdmin);

  return (
    <Routes>
      <Route path="/login" element={<Login />} />
      <Route
        path="/Dashboard"
        element={
          <ProtectedShell permKey="dashboard">
            <Dashboard />
          </ProtectedShell>
        }
      />
      <Route
        path="/FlightPOS"
        element={
          <ProtectedShell permKey="searchFlight">
            <FlightPOS />
          </ProtectedShell>
        }
      />
      <Route
        path="/FlightBookings"
        element={
          <ProtectedShell permKey="bookings">
            <FlightBookings />
          </ProtectedShell>
        }
      />
      <Route
        path="/FlightManagement"
        element={
          <ProtectedShell adminOnly permKey="segments">
            <FlightManagement />
          </ProtectedShell>
        }
      />
      <Route
        path="/SegmentManagement"
        element={
          <ProtectedShell adminOnly permKey="segments">
            <SegmentManagement />
          </ProtectedShell>
        }
      />
      <Route
        path="/FlownFlights"
        element={
          <ProtectedShell adminOnly permKey="segments">
            <FlownFlights />
          </ProtectedShell>
        }
      />
      <Route
        path="/ManageSubAgents"
        element={
          <ProtectedShell adminOnly permKey="subAgents">
            <ManageSubAgents />
          </ProtectedShell>
        }
      />
      <Route
        path="/ManageAdmins"
        element={
          <ProtectedShell adminOnly masterOnly>
            <ManageAdmins />
          </ProtectedShell>
        }
      />
      <Route path="/" element={<Navigate to={defaultRoute} replace />} />
      <Route path="*" element={<Navigate to={defaultRoute} replace />} />
    </Routes>
  );
}
