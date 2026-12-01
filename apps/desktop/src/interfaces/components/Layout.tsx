import { useState, useRef, useEffect, type FormEvent } from "react";
import { Outlet, NavLink, useNavigate, useLocation } from "react-router-dom";
import { useAuthStore } from "../stores/authStore";
import { useAppConfigStore } from "../stores/configStore";
import { LayoutDashboard, FileText, Fingerprint, CheckSquare, Users, UserPlus, Cog, History, Scan, CloudOff, Search, Menu, LogOut, User, Shield, RefreshCw, Loader2, CheckCircle2, AlertCircle, Sparkles, ShieldCheck, MessageSquareText } from "lucide-react";
import OfflineQueuePanel, { OfflineQueueBadge } from "./OfflineQueuePanel";
import WriteQueuePanel, { WriteQueueBadge } from "./WriteQueuePanel";
import NotificationBell from "./NotificationBell";
import NativeNotificationsBridge from "./NativeNotificationsBridge";
import LicenseBanner from "./LicenseBanner";
import { ConfirmHost } from "./docid-ui";
import docidMark from "../../assets/docid-mark.png";
import WhatsNewDialog from "./WhatsNewDialog";
import { markSeen, notesToShow, readLastSeen } from "../../shared/whatsNew";
import { CHANGELOG, type ReleaseNotes } from "../../content/changelog";
import { refreshTrust } from "../../infrastructure/qr/qrTrust";
import { startOcrSweeper } from "../../infrastructure/ocr/ocrSweeper";
import { useSyncStatus, syncStatusLabel } from "../hooks/useSyncStatus";
import { useQueueStore } from "../stores/queueStore";

type NavItem = { to: string; label: string; icon: typeof LayoutDashboard; roles?: string[] };
// Menu em dois grupos: o trabalho de todos os dias primeiro, a gestão da organização depois.
const navGroups: { label: string | null; items: NavItem[] }[] = [
  { label: null, items: [
    { to: "/", label: "Dashboard", icon: LayoutDashboard },
    { to: "/identificadores", label: "Identificadores", icon: Fingerprint },
    { to: "/documentos", label: "Documentos", icon: FileText },
    { to: "/digitalizar", label: "Digitalizar", icon: Scan },
    { to: "/verificar", label: "Verificar QR", icon: ShieldCheck },
    { to: "/assistente", label: "Assistente", icon: MessageSquareText },
    { to: "/aprovacoes", label: "Aprovações", icon: CheckSquare, roles: ["ORG_ADMIN", "SECTOR_SUPERVISOR"] },
  ] },
  { label: "Administração", items: [
    { to: "/sectores", label: "Setores", icon: Users, roles: ["ORG_ADMIN"] },
    { to: "/utilizadores", label: "Utilizadores", icon: UserPlus, roles: ["ORG_ADMIN", "SECTOR_SUPERVISOR"] },
    { to: "/roles", label: "Permissões", icon: Shield, roles: ["ORG_ADMIN"] },
    { to: "/auditoria", label: "Auditoria", icon: History, roles: ["ORG_ADMIN"] },
  ] },
  { label: null, items: [
    { to: "/configuracoes", label: "Configurações", icon: Cog },
  ] },
];

export default function Layout() {
  const fullWidth = useLocation().pathname.startsWith("/documentos");
  const user = useAuthStore(s => s.user);
  const logout = useAuthStore(s => s.logout);
  const avatar = useAppConfigStore(s => s.avatar);
  const setQueuePanelOpen = useQueueStore(s => s.setPanelOpen);
  const { pendingUploads, pendingWrites, online, syncing, lastSyncedAt, lastError, syncNow } = useSyncStatus();
  const pendingTotal = pendingUploads + pendingWrites;
  // Uma linha de estado no rodapé: o que falta enviar ou quando foi a última vez.
  const syncLine = !online ? "Sem ligação" : syncing ? "A sincronizar…" : pendingTotal > 0
    ? `${pendingTotal} por enviar`
    : lastSyncedAt ? `Em dia · ${syncStatusLabel(online, syncing, 0, lastSyncedAt)}` : "Em dia";
  const navigate = useNavigate();
  const visibleGroups = navGroups
    .map(g => ({ ...g, items: g.items.filter(item => !item.roles || item.roles.some(r => user?.roles.includes(r))) }))
    .filter(g => g.items.length > 0);
  const [menuOpen, setMenuOpen] = useState(false);
  // Menu lateral recolhido (só ícones): o botão ☰ alterna e a escolha fica guardada.
  const [collapsed, setCollapsed] = useState(() => localStorage.getItem("docid.sidebarCollapsed") === "1");
  const toggleSidebar = () => setCollapsed(c => { localStorage.setItem("docid.sidebarCollapsed", c ? "0" : "1"); return !c; });
  // Pesquisa do cabeçalho: Enter abre os Documentos com a pesquisa (procura no nome, no identificador e no texto).
  const [globalQuery, setGlobalQuery] = useState("");
  const submitSearch = (e: FormEvent) => {
    e.preventDefault();
    const q = globalQuery.trim();
    if (!q) return;
    navigate(`/documentos?q=${encodeURIComponent(q)}`);
    setGlobalQuery("");
  };
  // Chaves e revogados dos QR guardados para verificar sem rede (Verificar QR).
  useEffect(() => { void refreshTrust(); }, []);
  // OCR em segundo plano dos digitalizados sem texto (pára ao sair da sessão).
  useEffect(() => startOcrSweeper(), []);
  // Novidades: abre sozinha na primeira vez depois de uma atualização (shared/whatsNew.ts).
  const [whatsNew, setWhatsNew] = useState<ReleaseNotes[] | null>(() => {
    const notes = notesToShow(readLastSeen(), __APP_VERSION__);
    return notes.length ? notes : null;
  });
  const menuRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const handleClick = (e: MouseEvent) => {
      if (menuRef.current && !menuRef.current.contains(e.target as Node)) setMenuOpen(false);
    };
    document.addEventListener("mousedown", handleClick);
    return () => document.removeEventListener("mousedown", handleClick);
  }, []);

  return (
    <div className="flex h-screen overflow-hidden bg-docid-background text-docid-text">
      <aside data-testid="sidebar" data-collapsed={collapsed ? "true" : "false"} className={`flex shrink-0 flex-col border-r border-docid-border bg-docid-surface transition-[width] duration-200 ${collapsed ? "w-[72px]" : "w-[260px]"}`}>
        <div className={`flex items-center gap-3 py-5 ${collapsed ? "justify-center px-3" : "px-6"}`}>
          <img src={docidMark} alt={collapsed ? "DocID" : ""} width={36} height={36} className="h-9 w-9 shrink-0 select-none" draggable={false} />
          {!collapsed && <div className="min-w-0"><p className="text-lg font-bold text-docid-primary-soft">DocID</p><p className="truncate text-xs text-docid-muted">{user?.organization || "Organização"}</p></div>}
        </div>
        <nav className="flex-1 overflow-y-auto px-3 py-2" aria-label="Menu principal">
          {visibleGroups.map((group, gi) => (
            <div key={gi} className={gi > 0 ? "mt-3 border-t border-docid-border pt-3" : ""}>
              {group.label && !collapsed && <p className="px-3 pb-1.5 text-xs font-medium text-docid-muted">{group.label}</p>}
              <div className="space-y-0.5">
                {group.items.map(({ to, label, icon: Icon }) => (
                  <NavLink key={to} to={to} end={to === "/"} title={collapsed ? label : undefined} className={({ isActive }) => `flex items-center gap-3 rounded-lg px-3 py-2 text-sm font-medium transition-colors ${collapsed ? "justify-center" : ""} ${isActive ? "bg-docid-primary text-white" : "text-docid-muted hover:bg-docid-surface-high hover:text-docid-text"}`}>
                    <Icon className="h-4 w-4 shrink-0" /><span className={collapsed ? "sr-only" : ""}>{label}</span>
                  </NavLink>
                ))}
              </div>
            </div>
          ))}
        </nav>
        <div className="border-t border-docid-border px-3 py-4">
          {collapsed ? (
            <button type="button" data-testid="sidebar-sync-status" onClick={() => setQueuePanelOpen(true)} title={`Fila de sincronização: ${syncStatusLabel(online, syncing, pendingTotal, lastSyncedAt)}`} aria-label="Fila de sincronização" className="flex w-full justify-center rounded-lg px-3 py-2.5 text-docid-muted transition hover:bg-docid-surface-high hover:text-docid-text">
              {!online ? <CloudOff className="h-4 w-4 text-docid-tertiary" /> : syncing ? <Loader2 className="h-4 w-4 animate-spin" /> : pendingTotal === 0 ? <CheckCircle2 className="h-4 w-4 text-docid-secondary" /> : <CloudOff className="h-4 w-4" />}
            </button>
          ) : (<>
          <div className="flex items-center gap-1">
            <button
              type="button"
              data-testid="sidebar-sync-status"
              onClick={() => setQueuePanelOpen(true)}
              className="flex min-w-0 flex-1 items-center gap-3 rounded-lg px-3 py-2.5 text-left text-sm font-medium text-docid-muted transition hover:bg-docid-surface-high hover:text-docid-text"
            >
              {!online ? <CloudOff className="h-4 w-4 shrink-0 text-docid-tertiary" /> : syncing ? <Loader2 className="h-4 w-4 shrink-0 animate-spin" /> : pendingTotal === 0 ? <CheckCircle2 className="h-4 w-4 shrink-0 text-docid-secondary" /> : <CloudOff className="h-4 w-4 shrink-0" />}
              <span className="min-w-0" title={lastSyncedAt ? `Última sincronização: ${new Date(lastSyncedAt).toLocaleString("pt-PT")}` : "Ainda sem sincronização"}>
                <span className="block truncate text-docid-text">Sincronização</span>
                <span className="block truncate text-xs font-normal text-docid-muted">{syncLine}</span>
              </span>
            </button>
            <button
              type="button"
              onClick={() => void syncNow()}
              disabled={!online || syncing || pendingTotal === 0}
              aria-label="Sincronizar agora"
              title="Sincronizar agora"
              className="rounded-lg p-2 text-docid-muted transition hover:bg-docid-surface-high hover:text-docid-text disabled:cursor-not-allowed disabled:opacity-40"
            >
              <RefreshCw className={`h-4 w-4 ${syncing ? "animate-spin" : ""}`} />
            </button>
          </div>
          {lastError && (
            <p className="mt-2 flex items-center gap-2 px-3 text-xs text-docid-error">
              <AlertCircle className="h-3 w-3" /> A última sincronização teve um problema. Tente novamente.
            </p>
          )}
          </>)}
        </div>
      </aside>
      <div className="flex flex-1 flex-col overflow-hidden">
        <header className="flex h-16 items-center justify-between gap-4 border-b border-docid-border bg-docid-background px-6">
          <div className="flex items-center gap-3">
            <button type="button" onClick={toggleSidebar} aria-label={collapsed ? "Mostrar o menu" : "Recolher o menu"} aria-expanded={!collapsed} title={collapsed ? "Mostrar o menu" : "Recolher o menu"} className="rounded-lg p-2 text-docid-muted transition hover:bg-docid-surface-high hover:text-docid-text"><Menu className="h-4 w-4" /></button>
            <form role="search" onSubmit={submitSearch} className="hidden w-80 items-center gap-2 rounded-lg border border-docid-border bg-docid-surface-low px-3 py-1.5 focus-within:border-docid-primary md:flex">
              <Search className="h-4 w-4 shrink-0 text-docid-muted" />
              <input data-testid="global-search" value={globalQuery} onChange={e => setGlobalQuery(e.target.value)} aria-label="Pesquisar documentos" className="w-full border-none bg-transparent text-sm text-docid-text outline-none placeholder:text-docid-muted" placeholder="Pesquisar documentos, clientes, NIF…" />
            </form>
          </div>
          <div className="flex items-center gap-2">
            <OfflineQueueBadge /><WriteQueueBadge /><NotificationBell />
            <div ref={menuRef} className="relative">
              <button onClick={() => setMenuOpen(!menuOpen)} className="flex items-center gap-2 rounded-lg p-1.5 pr-3 transition hover:bg-docid-surface-high">
                {avatar ? <img src={avatar} alt="Avatar" className="h-8 w-8 rounded-full object-cover" /> : <div className="flex h-8 w-8 items-center justify-center rounded-full bg-docid-primary/15 text-xs font-semibold text-docid-primary-soft">{(user?.fullName || "AD").split(" ").map(p => p[0]).join("").slice(0, 2).toUpperCase()}</div>}
                <span className="text-sm font-medium text-docid-text">{user?.fullName}</span>
              </button>
              {menuOpen && (
                <div className="absolute right-0 top-full mt-1 w-48 rounded-lg border border-docid-border bg-docid-surface shadow-xl z-50 py-1">
                  <button onClick={() => { setMenuOpen(false); navigate("/perfil"); }} className="flex w-full items-center gap-2 px-4 py-2.5 text-sm text-docid-text hover:bg-docid-surface-high transition-colors"><User className="h-4 w-4" /> Perfil</button>
                  <button onClick={() => { setMenuOpen(false); setWhatsNew(CHANGELOG.slice(0, 3)); }} className="flex w-full items-center gap-2 px-4 py-2.5 text-sm text-docid-text hover:bg-docid-surface-high transition-colors" data-testid="menu-whats-new"><Sparkles className="h-4 w-4" /> Novidades</button>
                  <div className="border-t border-docid-border" />
                  <button onClick={() => { setMenuOpen(false); logout(); navigate("/login"); }} className="flex w-full items-center gap-2 px-4 py-2.5 text-sm text-docid-error hover:bg-docid-surface-high transition-colors"><LogOut className="h-4 w-4" /> Sair</button>
                </div>
              )}
            </div>
          </div>
        </header>
        <LicenseBanner />
        {whatsNew && whatsNew.length > 0 && <WhatsNewDialog notes={whatsNew} onClose={() => { markSeen(__APP_VERSION__); setWhatsNew(null); }} />}
        {/* Ecrãs de trabalho (lista + painel) usam a largura toda; os restantes ficam centrados. */}
        <main className="flex-1 overflow-y-auto bg-docid-background"><div className={fullWidth ? "px-6 py-7" : "mx-auto max-w-7xl px-6 py-7"}><Outlet /></div></main>
      </div>
      <OfflineQueuePanel />
      <WriteQueuePanel />
      <NativeNotificationsBridge />
      <ConfirmHost />
    </div>
  );
}
