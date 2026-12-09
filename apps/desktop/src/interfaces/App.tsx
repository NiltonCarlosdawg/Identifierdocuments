import { useEffect } from "react";
import PlanGate from "./components/PlanGate";
import { KEY_LOGOUT_REASON, offlineSessionStatus } from "../shared/session/offlineGuard";
import { IS_WEB } from "../shared/platform";
import { Routes, Route, Navigate } from "react-router-dom";
import { decodeJwtUser } from "../domain/entities/User";
import type { StoredUser } from "../domain/entities/User";
import { useAuthStore } from "./stores/authStore";
import { useAppConfigStore } from "./stores/configStore";
import { useDeviceStore } from "./stores/deviceStore";
import { api, sync, offlineCache } from "../infrastructure/di/container";
import Layout from "./components/Layout";
import Login from "./pages/Login";
import Onboarding from "./pages/Onboarding";
import Dashboard from "./pages/Dashboard";
import Identifiers from "./pages/Identifiers";
import Documents from "./pages/Documents";
import Approvals from "./pages/Approvals";
import Workflows from "./pages/Workflows";
import Sectors from "./pages/Sectors";
import Users from "./pages/Users";
import Roles from "./pages/Roles";
import Settings from "./pages/Settings";
import Audit from "./pages/Audit";
import Scanner from "./pages/Scanner";
import Profile from "./pages/Profile";
import UserProfile from "./pages/UserProfile";
import VerifyQr from "./pages/VerifyQr";
import Assistant from "./pages/Assistant";

function ProtectedRoute({ children }: { children: React.ReactNode }) {
  const token = useAuthStore(s => s.token);
  if (!token) return <Navigate to="/login" replace />;
  return <>{children}</>;
}

function RoleProtectedRoute({ children, roles }: { children: React.ReactNode; roles: string[] }) {
  const token = useAuthStore(s => s.token);
  const user = useAuthStore(s => s.user);
  if (!token) return <Navigate to="/login" replace />;
  // Enquanto o perfil hidrata, permite render; a API continua a ser a fonte de authz.
  if (user && !roles.some(r => user.roles?.includes(r))) return <Navigate to="/" replace />;
  return <>{children}</>;
}

function ConfigSync() {
  const token = useAuthStore(s => s.token);
  const apiBaseUrl = useAppConfigStore(s => s.apiBaseUrl);
  useEffect(() => {
    if (sync.isAvailable()) {
      sync.setApiBaseUrl(apiBaseUrl).catch(() => {});
      if (token) sync.setCredentials(token, apiBaseUrl).catch(() => {});
    }
  }, [apiBaseUrl, token]);
  return null;
}

function ThemeInit() {
  const theme = useAppConfigStore(s => s.theme);
  useEffect(() => { document.documentElement.classList.toggle("dark", theme === "dark"); }, [theme]);
  return null;
}

export default function App() {
  const token = useAuthStore(s => s.token);
  const user = useAuthStore(s => s.user);
  const setUser = useAuthStore(s => s.setUser);
  const logout = useAuthStore(s => s.logout);

  useEffect(() => {
    if (token && !user) {
      const decoded = decodeJwtUser(token);
      if (decoded) setUser({ id: decoded.userId, email: "", fullName: "", tenantId: decoded.tenantId, sectorId: decoded.sectorId, sectorName: null, roles: decoded.roles, organization: null });
    }
  }, [token, user, setUser]);

  useEffect(() => {
    offlineCache.purgeStaleVersions().catch(() => {});
  }, []);

  // 48 horas sem contacto com o servidor terminam a sessão, mesmo sem rede (ver offlineGuard.ts).
  useEffect(() => {
    if (!token) return;
    const check = () => {
      if (offlineSessionStatus(useAuthStore.getState().token).expired) {
        try { sessionStorage.setItem(KEY_LOGOUT_REASON, "offline"); } catch { /* ignore */ }
        logout();
      }
    };
    check();
    const timer = setInterval(check, 60_000);
    const onVisible = () => { if (document.visibilityState === "visible") check(); };
    document.addEventListener("visibilitychange", onVisible);
    return () => { clearInterval(timer); document.removeEventListener("visibilitychange", onVisible); };
  }, [token, logout]);

  useEffect(() => {
    if (!token) return;
    (async () => {
      try {
        const res = await api.get<StoredUser | { data: StoredUser | null } | null>("/auth/me");
        const me =
          res == null ? null
          : typeof res === "object" && res !== null && "data" in res
            ? (res as { data: StoredUser | null }).data
            : (res as StoredUser);
        if (!me || !me.id) { logout(); return; }
        setUser(me);
        if (sync.isAvailable()) {
          useDeviceStore.getState().initialize().catch(() => {});
        }
      } catch (err: any) {
        if (err?.message === "Sessão expirada") logout();
      }
    })();
  }, [token, setUser, logout]);

  return (
    <>
      <ConfigSync /><ThemeInit />
      <Routes>
        <Route path="/login" element={token ? <Navigate to="/" replace /> : <Login />} />
        <Route path="/onboarding" element={token ? <Navigate to="/" replace /> : <Onboarding />} />
        <Route path="/" element={<ProtectedRoute><Layout /></ProtectedRoute>}>
          <Route index element={<Dashboard />} />
          <Route path="identificadores" element={<Identifiers />} />
          <Route path="documentos" element={<Documents />} />
          <Route path="aprovacoes" element={<RoleProtectedRoute roles={["ORG_ADMIN", "SECTOR_SUPERVISOR"]}><Approvals /></RoleProtectedRoute>} />
          <Route path="fluxos" element={<RoleProtectedRoute roles={["ORG_ADMIN", "SECTOR_SUPERVISOR"]}><Workflows /></RoleProtectedRoute>} />
          <Route path="sectores" element={<RoleProtectedRoute roles={["ORG_ADMIN"]}><Sectors /></RoleProtectedRoute>} />
          <Route path="utilizadores" element={<RoleProtectedRoute roles={["ORG_ADMIN", "SECTOR_SUPERVISOR"]}><Users /></RoleProtectedRoute>} />
          <Route path="utilizadores/:id" element={<RoleProtectedRoute roles={["ORG_ADMIN", "SECTOR_SUPERVISOR"]}><UserProfile /></RoleProtectedRoute>} />
          <Route path="roles" element={<RoleProtectedRoute roles={["ORG_ADMIN"]}><Roles /></RoleProtectedRoute>} />
          <Route path="auditoria" element={<RoleProtectedRoute roles={["ORG_ADMIN"]}><PlanGate feature="audit"><Audit /></PlanGate></RoleProtectedRoute>} />
          <Route path="digitalizar" element={IS_WEB ? <Navigate to="/" replace /> : <Scanner />} />
          <Route path="verificar" element={<VerifyQr />} />
          <Route path="assistente" element={<PlanGate feature="assistant"><Assistant /></PlanGate>} />
          <Route path="configuracoes" element={<Settings />} />
          <Route path="perfil" element={<Profile />} />
        </Route>
      </Routes>
    </>
  );
}
