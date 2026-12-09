import { useState, useRef, useEffect } from "react";
import OfflineSessionBanner from "./OfflineSessionBanner";
import { IS_WEB } from "../../shared/platform";
import { Outlet, NavLink, useNavigate, useLocation } from "react-router-dom";
import { useAuthStore } from "../stores/authStore";
import { useAppConfigStore } from "../stores/configStore";
import { LayoutDashboard, FileText, Fingerprint, CheckSquare, Users, UserPlus, Cog, History, Scan, CloudOff, Search, Menu, LogOut, User, Shield, RefreshCw, Loader2, CheckCircle2, AlertCircle, Sparkles, ShieldCheck, MessageSquareText, X, MoreHorizontal, Lock } from "lucide-react";
import OfflineQueuePanel, { OfflineQueueBadge } from "./OfflineQueuePanel";
import WriteQueuePanel, { WriteQueueBadge } from "./WriteQueuePanel";
import NotificationBell from "./NotificationBell";
import NativeNotificationsBridge from "./NativeNotificationsBridge";
import FolderImportBridge from "./FolderImportBridge";
import LicenseBanner from "./LicenseBanner";
import { ConfirmHost } from "./docid-ui";
import CommandPalette from "./CommandPalette";
import docidMark from "../../assets/docid-mark.png";
import WhatsNewDialog from "./WhatsNewDialog";
import { markSeen, notesToShow, readLastSeen } from "../../shared/whatsNew";
import { CHANGELOG, type ReleaseNotes } from "../../content/changelog";
import { refreshTrust } from "../../infrastructure/qr/qrTrust";
import { startOcrSweeper } from "../../infrastructure/ocr/ocrSweeper";
import { useSyncStatus, syncStatusLabel } from "../hooks/useSyncStatus";
import { useQueueStore } from "../stores/queueStore";
import { planHas, usePlanStore, type PlanFeature } from "../stores/planStore";

type NavItem = { to: string; label: string; icon: typeof LayoutDashboard; roles?: string[]; desktopOnly?: boolean; feature?: PlanFeature };
// Menu em dois grupos: o trabalho de todos os dias primeiro, a gestão da organização depois.
const navGroups: { label: string | null; items: NavItem[] }[] = [
  { label: null, items: [
    { to: "/", label: "Dashboard", icon: LayoutDashboard },
    { to: "/identificadores", label: "Identificadores", icon: Fingerprint },
    { to: "/documentos", label: "Documentos", icon: FileText },
    { to: "/digitalizar", label: "Digitalizar", icon: Scan, desktopOnly: true },
    { to: "/verificar", label: "Verificar QR", icon: ShieldCheck },
    { to: "/assistente", label: "Assistente", icon: MessageSquareText, feature: "assistant" },
    { to: "/aprovacoes", label: "Aprovações", icon: CheckSquare, roles: ["ORG_ADMIN", "SECTOR_SUPERVISOR"] },
    { to: "/fluxos", label: "Fluxos", icon: CheckSquare, roles: ["ORG_ADMIN", "SECTOR_SUPERVISOR"] },
  ] },
  { label: "Administração", items: [
    { to: "/sectores", label: "Setores", icon: Users, roles: ["ORG_ADMIN"] },
    { to: "/utilizadores", label: "Utilizadores", icon: UserPlus, roles: ["ORG_ADMIN", "SECTOR_SUPERVISOR"] },
    { to: "/roles", label: "Permissões", icon: Shield, roles: ["ORG_ADMIN"] },
    { to: "/auditoria", label: "Auditoria", icon: History, roles: ["ORG_ADMIN"], feature: "audit" },
  ] },
  { label: null, items: [
    { to: "/configuracoes", label: "Configurações", icon: Cog },
  ] },
];

// Barra de baixo no telemóvel (< 768 px): o que se faz de pé, com o polegar. O resto está em "Mais";
// o início é o logotipo do cabeçalho.
const bottomNav = [
  { to: "/documentos", label: "Documentos", icon: FileText },
  { to: "/identificadores", label: "Identificadores", icon: Fingerprint },
  { to: "/verificar", label: "Verificar", icon: ShieldCheck },
];

function useWideScreen(query = "(min-width: 1024px)") {
  const [wide, setWide] = useState(() => typeof window === "undefined" || window.matchMedia(query).matches);
  useEffect(() => {
    const mq = window.matchMedia(query);
    const on = () => setWide(mq.matches);
    mq.addEventListener("change", on);
    return () => mq.removeEventListener("change", on);
  }, [query]);
  return wide;
}

export default function Layout() {
  const location = useLocation();
  const fullWidth = location.pathname.startsWith("/documentos");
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
    .map(g => ({ ...g, items: g.items.filter(item => !(IS_WEB && item.desktopOnly) && (!item.roles || item.roles.some(r => user?.roles.includes(r)))) }))
    .filter(g => g.items.length > 0);
  const [menuOpen, setMenuOpen] = useState(false);
  // Menu lateral recolhido (só ícones): o botão ☰ alterna e a escolha fica guardada.
  const [collapsed, setCollapsed] = useState(() => localStorage.getItem("docid.sidebarCollapsed") === "1");
  const toggleSidebar = () => setCollapsed(c => { localStorage.setItem("docid.sidebarCollapsed", c ? "0" : "1"); return !c; });
  // Ecrãs estreitos (< 1024 px): o menu é uma gaveta por cima da página; fecha ao navegar, com Esc ou fora dela.
  const wide = useWideScreen();
  const [drawerOpen, setDrawerOpen] = useState(false);
  const sidebarCollapsed = wide && collapsed;
  useEffect(() => { setDrawerOpen(false); }, [location.pathname, location.search]);
  useEffect(() => { if (wide) setDrawerOpen(false); }, [wide]);
  useEffect(() => {
    if (!drawerOpen) return;
    const onKey = (e: KeyboardEvent) => { if (e.key === "Escape") setDrawerOpen(false); };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [drawerOpen]);
  // Pesquisa global (Ctrl+K / ⌘K, o campo do cabeçalho ou a lupa no telemóvel).
  const [paletteOpen, setPaletteOpen] = useState(false);
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && !e.altKey && e.key.toLowerCase() === "k") { e.preventDefault(); setPaletteOpen(o => !o); }
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, []);
  useEffect(() => { setPaletteOpen(false); }, [location.pathname, location.search]);
  const paletteActions = [
    { to: "/identificadores?novo=1", label: "Gerar identificador", icon: Fingerprint, hint: "Número único para um documento" },
    { to: "/documentos?anexar=1", label: "Anexar documento", icon: FileText, hint: "PDF, Word ou imagem" },
    ...(IS_WEB ? [] : [{ to: "/digitalizar", label: "Digitalizar", icon: Scan, hint: "Do scanner deste computador" }]),
    { to: "/verificar", label: "Verificar um QR", icon: ShieldCheck, hint: "Confirmar se um documento é autêntico" },
  ];
  const palettePages = visibleGroups.flatMap(g => g.items).map(({ to, label, icon }) => ({ to, label, icon }));
  // Chaves e revogados dos QR guardados para verificar sem rede (Verificar QR).
  useEffect(() => { void refreshTrust(); }, []);
  // O que o plano inclui: tranca no menu e nos ecrãs o que fica de fora. Revê de 10 em 10 min.
  const planFeatures = usePlanStore(s => s.features);
  useEffect(() => {
    const { load, reset } = usePlanStore.getState();
    void load();
    const t = setInterval(() => { void load(); }, 10 * 60_000);
    return () => { clearInterval(t); reset(); };
  }, []);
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
      {!wide && drawerOpen && <div className="fixed inset-0 z-40 bg-black/50" onClick={() => setDrawerOpen(false)} aria-hidden="true" />}
      <aside data-testid="sidebar" data-collapsed={sidebarCollapsed ? "true" : "false"} aria-hidden={!wide && !drawerOpen ? true : undefined}
        className={`flex shrink-0 flex-col border-r border-docid-border bg-docid-surface ${wide
          ? `transition-[width] duration-200 ${sidebarCollapsed ? "w-[72px]" : "w-[260px]"}`
          : `fixed inset-y-0 left-0 z-50 w-[280px] max-w-[85vw] shadow-2xl transition-[transform,visibility] duration-200 ${drawerOpen ? "visible translate-x-0" : "invisible -translate-x-full"}`}`}>
        <div className={`flex items-center gap-3 py-5 ${sidebarCollapsed ? "justify-center px-3" : "px-6"}`}>
          <img src={docidMark} alt={sidebarCollapsed ? "DocID" : ""} width={36} height={36} className="h-9 w-9 shrink-0 select-none" draggable={false} />
          {!sidebarCollapsed && <div className="min-w-0 flex-1"><p className="text-lg font-bold text-docid-primary-soft">DocID</p><p className="truncate text-xs text-docid-muted">{user?.organization || "Organização"}</p></div>}
          {!wide && <button type="button" onClick={() => setDrawerOpen(false)} aria-label="Fechar o menu" className="-mr-2 rounded-lg p-2.5 text-docid-muted hover:bg-docid-surface-high hover:text-docid-text"><X className="h-5 w-5" /></button>}
        </div>
        <nav className="flex-1 overflow-y-auto px-3 py-2" aria-label="Menu principal">
          {visibleGroups.map((group, gi) => (
            <div key={gi} className={gi > 0 ? "mt-3 border-t border-docid-border pt-3" : ""}>
              {group.label && !sidebarCollapsed && <p className="px-3 pb-1.5 text-xs font-medium text-docid-muted">{group.label}</p>}
              <div className="space-y-0.5">
                {group.items.map(({ to, label, icon: Icon, feature }) => (
                  <NavLink key={to} to={to} end={to === "/"} title={sidebarCollapsed ? label : undefined} className={({ isActive }) => `flex items-center gap-3 rounded-lg px-3 py-2 text-sm font-medium transition-colors max-lg:py-2.5 ${sidebarCollapsed ? "justify-center" : ""} ${isActive ? "bg-docid-primary text-white" : "text-docid-muted hover:bg-docid-surface-high hover:text-docid-text"}`}>
                    <Icon className="h-4 w-4 shrink-0" /><span className={sidebarCollapsed ? "sr-only" : ""}>{label}</span>
                    {feature && !planHas(planFeatures, feature) && !sidebarCollapsed && <Lock className="ml-auto h-3 w-3 opacity-60" aria-label="Fora do plano" />}
                  </NavLink>
                ))}
              </div>
            </div>
          ))}
        </nav>
        {!IS_WEB && <div className="border-t border-docid-border px-3 py-4">
          {sidebarCollapsed ? (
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
        </div>}
      </aside>
      <div className="flex flex-1 flex-col overflow-hidden">
        <header className="flex h-16 items-center justify-between gap-2 border-b border-docid-border bg-docid-background px-3 sm:gap-4 sm:px-6">
          <div className="flex items-center gap-1 sm:gap-3">
            {wide
              ? <button type="button" onClick={toggleSidebar} aria-label={collapsed ? "Mostrar o menu" : "Recolher o menu"} aria-expanded={!collapsed} title={collapsed ? "Mostrar o menu" : "Recolher o menu"} className="rounded-lg p-2 text-docid-muted transition hover:bg-docid-surface-high hover:text-docid-text"><Menu className="h-4 w-4" /></button>
              : <button type="button" onClick={() => setDrawerOpen(true)} aria-label="Abrir o menu" aria-expanded={drawerOpen} className="rounded-lg p-2.5 text-docid-muted transition hover:bg-docid-surface-high hover:text-docid-text"><Menu className="h-5 w-5" /></button>}
            {!wide && <NavLink to="/" aria-label="Início" className="rounded-lg p-1.5 md:hidden"><img src={docidMark} alt="" width={28} height={28} className="h-7 w-7" /></NavLink>}
            <button type="button" onClick={() => setPaletteOpen(true)} aria-label="Pesquisar" data-testid="open-search-mobile" className="rounded-lg p-2.5 text-docid-muted transition hover:bg-docid-surface-high hover:text-docid-text md:hidden"><Search className="h-5 w-5" /></button>
            <button type="button" onClick={() => setPaletteOpen(true)} data-testid="open-search" aria-label="Pesquisar (Ctrl+K)" className="hidden w-80 items-center gap-2 rounded-lg border border-docid-border bg-docid-surface-low px-3 py-1.5 text-left text-sm text-docid-muted transition hover:border-docid-outline md:flex">
              <Search className="h-4 w-4 shrink-0" />
              <span className="flex-1 truncate">Pesquisar identificadores, documentos…</span>
              <kbd className="shrink-0 rounded border border-docid-border px-1.5 text-xs">Ctrl K</kbd>
            </button>
          </div>
          <div className="flex items-center gap-2">
            {!IS_WEB && <><OfflineQueueBadge /><WriteQueueBadge /></>}<NotificationBell />
            <div ref={menuRef} className="relative">
              <button onClick={() => setMenuOpen(!menuOpen)} aria-label={user?.fullName ? `Conta de ${user.fullName}` : "Conta"} className="flex items-center gap-2 rounded-lg p-1.5 transition hover:bg-docid-surface-high sm:pr-3">
                {avatar ? <img src={avatar} alt="Avatar" className="h-8 w-8 rounded-full object-cover" /> : <div className="flex h-8 w-8 items-center justify-center rounded-full bg-docid-primary/15 text-xs font-semibold text-docid-primary-soft">{(user?.fullName || "AD").split(" ").map(p => p[0]).join("").slice(0, 2).toUpperCase()}</div>}
                <span className="hidden text-sm font-medium text-docid-text sm:inline">{user?.fullName}</span>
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
        <OfflineSessionBanner />
        <main className="flex-1 overflow-y-auto bg-docid-background"><div className={fullWidth ? "px-4 py-5 sm:px-6 sm:py-7" : "mx-auto max-w-7xl px-4 py-5 sm:px-6 sm:py-7"}><Outlet /></div></main>
        <nav aria-label="Navegação rápida" data-testid="bottom-nav" className="flex shrink-0 border-t border-docid-border bg-docid-surface pb-[env(safe-area-inset-bottom)] md:hidden">
          {bottomNav.map(({ to, label, icon: Icon }) => (
            <NavLink key={to} to={to} end={to === "/"} className={({ isActive }) => `flex min-h-14 flex-1 flex-col items-center justify-center gap-0.5 text-xs font-medium ${isActive ? "text-docid-link" : "text-docid-muted"}`}>
              <Icon className="h-5 w-5" /><span className="max-w-full truncate px-0.5">{label}</span>
            </NavLink>
          ))}
          <button type="button" onClick={() => setDrawerOpen(true)} aria-label="Mais opções do menu" className="flex min-h-14 flex-1 flex-col items-center justify-center gap-0.5 text-xs font-medium text-docid-muted">
            <MoreHorizontal className="h-5 w-5" /><span>Mais</span>
          </button>
        </nav>
      </div>
      {!IS_WEB && <><OfflineQueuePanel /><WriteQueuePanel /><NativeNotificationsBridge /><FolderImportBridge /></>}
      <ConfirmHost />
      {paletteOpen && <CommandPalette onClose={() => setPaletteOpen(false)} actions={paletteActions} pages={palettePages} />}
    </div>
  );
}
