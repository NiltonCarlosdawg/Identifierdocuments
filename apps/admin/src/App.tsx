import { useEffect, useState, type FormEvent } from "react";
import { api, clearToken, friendlyError, getPlatformToken, getToken, setPlatformToken, setToken, type License, type Order, type Plan, type PlanDraft, type PlatformLicense, type PlatformLicensePatch, type ServiceStatus, type Tenant } from "./api";

type Tab = "orders" | "plans" | "tenants" | "licenses" | "platform";

const friendly = (values: Record<string, string>, value: string) => values[value] ?? "—";
const PAYMENT_METHODS: Record<string, string> = { multicaixa: "Referência Multicaixa", transfer: "Transferência", send_order: "Enviar pedido" };
const ORDER_STATUSES: Record<string, string> = { pending: "Pendente", approved: "Aprovado", rejected: "Rejeitado" };
const TENANT_STATUSES: Record<string, string> = { free: "Gratuito", paid: "Pago", expired: "Expirado", suspended: "Suspenso" };
const LICENSE_STATES: Record<string, string> = { none: "Sem licença", trial: "Teste", active: "Activa", grace: "Em tolerância", read_only: "Só leitura", suspended: "Suspensa" };
const PLATFORM_STATES: Record<string, string> = { active: "Activa", grace: "Em tolerância", expired: "Expirada", suspended: "Suspensa" };

function Login({ onLogin }: { onLogin: () => void }) {
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);

  const submit = async (e: FormEvent) => {
    e.preventDefault(); setError(""); setBusy(true);
    try {
      const res = await api.login(email, password);
      setToken(res.token); onLogin();
    } catch (err) { setError(friendlyError(err)); } finally { setBusy(false); }
  };

  return (
    <main className="login-wrap">
      <form className="card login" onSubmit={submit} data-testid="provider-login-form">
        <h1>DocID</h1>
        <p>Painel da empresa provedora</p>
        <label>E-mail<input data-testid="provider-email" type="email" value={email} onChange={e => setEmail(e.target.value)} required /></label>
        <label>Palavra-passe<input data-testid="provider-password" type="password" value={password} onChange={e => setPassword(e.target.value)} required /></label>
        {error && <p className="error" data-testid="provider-error">{error}</p>}
        <button data-testid="provider-submit" disabled={busy}>{busy ? "A entrar..." : "Entrar"}</button>
      </form>
    </main>
  );
}

function useLoad<T>(load: () => Promise<T>, deps: unknown[] = []) {
  const [data, setData] = useState<T | null>(null);
  const [error, setError] = useState("");
  const refresh = () => { setError(""); load().then(setData).catch(e => setError(friendlyError(e))); };
  useEffect(() => { refresh(); /* eslint-disable-next-line react-hooks/exhaustive-deps */ }, deps);
  return { data, error, refresh };
}

function Orders() {
  const { data, error, refresh } = useLoad(api.orders, []);
  const [reason, setReason] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState("");
  const act = async (id: string, action: "approve" | "reject") => {
    setBusy(id);
    try {
      if (action === "approve") await api.approveOrder(id);
      else await api.rejectOrder(id, reason[id] || "Pedido recusado");
      refresh();
    } catch (e) { alert(friendlyError(e)); } finally { setBusy(""); }
  };
  return (
    <section data-testid="orders-panel">
      <h2>Pedidos de subscrição</h2>
      {error && <p className="error">{error}</p>}
      <p className="hint">Pedidos de clientes novos não têm organização: contacte o cliente, crie a organização e
        rejeite este pedido com o motivo (ex.: "conta criada"); depois o cliente pede o plano a partir da conta.</p>
      <table><thead><tr><th>Organização</th><th>Plano</th><th>Pagamento</th><th>Contacto</th><th>Estado</th><th></th></tr></thead>
        <tbody>{(data || []).map(o => (
          <tr key={o.id} data-testid="order-row">
            <td>{o.isNewCustomer ? <><strong>{o.companyName}</strong> <span className="badge" data-testid="order-new-customer">Cliente novo</span></> : o.tenantName}</td>
            <td>{o.planName}</td><td>{friendly(PAYMENT_METHODS, o.paymentMethod)}</td>
            <td>{[o.contactName, o.contactEmail, o.phone].filter(Boolean).join(" · ") || "—"}</td><td>{friendly(ORDER_STATUSES, o.status)}</td>
            <td>{o.status === "pending" && (
              <div className="row-actions">
                {!o.isNewCustomer && (
                  <button data-testid="order-approve" disabled={busy === o.id} onClick={() => act(o.id, "approve")}>Aprovar</button>
                )}
                <input placeholder="Motivo" value={reason[o.id] || ""} onChange={e => setReason(r => ({ ...r, [o.id]: e.target.value }))} />
                <button data-testid="order-reject" disabled={busy === o.id} onClick={() => act(o.id, "reject")}>Rejeitar</button>
              </div>
            )}</td>
          </tr>
        ))}</tbody></table>
    </section>
  );
}

const EMPTY_PLAN: PlanDraft = {
  name: "", price: 0, maxUsers: 5, monthlyOnlineIdentifiers: 100, monthlyIdentifiersPerUser: null,
  monthlyEmails: null, offlineBudgetPerMachine: 100, features: [],
};
const kz = (n: number) => n === 0 ? "Gratuito" : `${n.toLocaleString("pt-PT")} Kz`;

/**
 * Construtor de planos: limites e funcionalidades de cada plano. O básico (identificadores,
 * documentos, QR, pesquisa, aprovações, pastas vigiadas) está em todos; as funcionalidades
 * marcadas aqui somam-se a ele. As mudanças valem logo para as organizações nesse plano.
 */
function Plans() {
  const { data, error, refresh } = useLoad(api.plans, []);
  const catalog = useLoad(api.planFeatures, []);
  const features = catalog.data?.data ?? [];
  const [form, setForm] = useState<PlanDraft>(EMPTY_PLAN);
  const [editing, setEditing] = useState<Plan | null>(null);
  const [busy, setBusy] = useState(false);
  const plansSorted = [...(data?.plans || [])].sort((a, b) => Number(b.isFree) - Number(a.isFree) || a.price - b.price);
  const num = (k: keyof PlanDraft) => (e: { target: { value: string } }) => setForm(f => ({ ...f, [k]: Number(e.target.value) }));
  const toggle = (key: string) => setForm(f => ({ ...f, features: f.features.includes(key) ? f.features.filter(k => k !== key) : [...f.features, key] }));
  const reset = () => { setForm(EMPTY_PLAN); setEditing(null); };
  const edit = (p: Plan) => {
    setEditing(p);
    setForm({
      name: p.name, price: p.price, maxUsers: p.maxUsers, monthlyOnlineIdentifiers: p.monthlyOnlineIdentifiers,
      monthlyIdentifiersPerUser: p.monthlyIdentifiersPerUser, offlineBudgetPerMachine: p.offlineBudgetPerMachine,
      monthlyEmails: p.monthlyEmails ?? null,
      features: p.features ?? [],
    });
  };
  const save = async () => {
    setBusy(true);
    try {
      await api.savePlan({ ...form, id: editing?.id });
      reset(); refresh();
    } catch (e) { alert(friendlyError(e)); } finally { setBusy(false); }
  };
  const setActive = async (p: Plan, active: boolean) => {
    try {
      await api.savePlan({
        id: p.id, name: p.name, price: p.price, maxUsers: p.maxUsers, monthlyOnlineIdentifiers: p.monthlyOnlineIdentifiers,
        monthlyIdentifiersPerUser: p.monthlyIdentifiersPerUser, offlineBudgetPerMachine: p.offlineBudgetPerMachine,
        monthlyEmails: p.monthlyEmails ?? null, features: p.features ?? [], active,
      });
      refresh();
    } catch (e) { alert(friendlyError(e)); }
  };

  return (
    <section data-testid="plans-panel">
      <h2>Planos</h2>
      <p className="hint">
        Todos os planos incluem o básico: identificadores, documentos, QR, pesquisa, aprovações e pastas vigiadas.
        Cada plano soma as funcionalidades que marcar e tem os seus limites. As alterações valem logo para as organizações nesse plano.
      </p>
      {(error || catalog.error) && <p className="error">{error || catalog.error}</p>}

      <div className="card plan-builder" data-testid="plan-builder">
        <h3>{editing ? `Editar ${editing.name}` : "Novo plano"}{editing?.isFree && <span className="badge">plano gratuito</span>}</h3>
        <div className="form-grid">
          <label>Nome<input data-testid="plan-name" value={form.name} onChange={e => setForm(f => ({ ...f, name: e.target.value }))} /></label>
          <label>Preço (Kz){editing?.isFree
            ? <input value={0} disabled title="O plano gratuito continua com preço 0." />
            : <input data-testid="plan-price" type="number" min={0} value={form.price} onChange={num("price")} />}</label>
        </div>
        <h4>Limites</h4>
        <div className="form-grid">
          <label>Utilizadores<input data-testid="plan-users" type="number" min={1} value={form.maxUsers} onChange={num("maxUsers")} /></label>
          <label>Identificadores por mês (organização)<input data-testid="plan-ids-month" type="number" min={1} value={form.monthlyOnlineIdentifiers} onChange={num("monthlyOnlineIdentifiers")} /></label>
          <label>Identificadores por mês, por utilizador
            <input data-testid="plan-ids-user" type="number" min={1} placeholder="Sem limite"
              value={form.monthlyIdentifiersPerUser ?? ""}
              onChange={e => setForm(f => ({ ...f, monthlyIdentifiersPerUser: e.target.value === "" ? null : Number(e.target.value) }))} />
          </label>
          <label>Números offline por máquina<input type="number" min={1} value={form.offlineBudgetPerMachine} onChange={num("offlineBudgetPerMachine")} /></label>
          <label>E-mails por mês
            <input data-testid="plan-emails-month" type="number" min={1} placeholder="Sem limite"
              value={form.monthlyEmails ?? ""}
              onChange={e => setForm(f => ({ ...f, monthlyEmails: e.target.value === "" ? null : Number(e.target.value) }))} />
          </label>
        </div>
        <h4>Funcionalidades extra</h4>
        <div className="feature-list">
          {features.map(f => (
            <label key={f.key} className="feature">
              <input type="checkbox" data-testid={`plan-feature-${f.key}`} checked={form.features.includes(f.key)} onChange={() => toggle(f.key)} />
              <span><strong>{f.name}</strong><small>{f.description}</small></span>
            </label>
          ))}
        </div>
        <div className="row-actions">
          <button data-testid="plan-save" onClick={save} disabled={!form.name.trim() || busy}>{editing ? "Guardar" : "Criar plano"}</button>
          {editing && <button className="secondary" onClick={reset}>Cancelar</button>}
        </div>
      </div>

      <div className="table-scroll">
        <table data-testid="plans-matrix">
          <thead><tr>
            <th>Plano</th><th>Preço</th><th>Utilizadores</th><th>Ident./mês</th><th>Por utilizador</th><th>E-mails/mês</th>
            {features.map(f => <th key={f.key}>{f.name}</th>)}
            <th>Estado</th><th></th>
          </tr></thead>
          <tbody>{plansSorted.map(p => (
            <tr key={p.id} data-testid="plan-row" className={p.active ? "" : "muted"}>
              <td>{p.name}{p.isFree && <span className="badge">gratuito</span>}</td>
              <td>{kz(p.price)}</td>
              <td>{p.maxUsers}</td>
              <td>{p.monthlyOnlineIdentifiers}</td>
              <td>{p.monthlyIdentifiersPerUser ?? "—"}</td>
              <td>{p.monthlyEmails ?? "—"}</td>
              {features.map(f => <td key={f.key} className="check">{(p.features ?? []).includes(f.key) ? "✓" : "—"}</td>)}
              <td>{p.active ? "Activo" : "Inactivo"}</td>
              <td className="row-actions">
                <button onClick={() => edit(p)}>Editar</button>
                {!p.isFree && <button className="secondary" onClick={() => setActive(p, !p.active)}>{p.active ? "Desactivar" : "Activar"}</button>}
              </td>
            </tr>
          ))}</tbody>
        </table>
      </div>
    </section>
  );
}

function Tenants() {
  const { data, error, refresh } = useLoad(api.tenants, []);
  const act = async (id: string, action: "suspend" | "reactivate") => {
    try { await api.setTenantStatus(id, action); refresh(); } catch (e) { alert(friendlyError(e)); }
  };
  return (
    <section data-testid="tenants-panel">
      <h2>Organizações</h2>
      {error && <p className="error">{error}</p>}
      <table><thead><tr><th>Organização</th><th>Plano</th><th>Estado</th><th>Utilizadores</th><th>Validade</th><th></th></tr></thead>
        <tbody>{(data || []).map((t: Tenant) => (
          <tr key={t.id} data-testid="tenant-row">
            <td>{t.name}<small>Endereço: {t.slug}</small></td><td>{t.planName}</td><td>{friendly(TENANT_STATUSES, t.status)}</td><td>{t.userCount}</td>
            <td>{t.expiresAt ? new Date(t.expiresAt).toLocaleDateString("pt-AO") : "—"}</td>
            <td>{t.status === "suspended"
              ? <button onClick={() => act(t.id, "reactivate")}>Reactivar</button>
              : <button onClick={() => act(t.id, "suspend")}>Suspender</button>}</td>
          </tr>
        ))}</tbody></table>
    </section>
  );
}

function Licenses() {
  const { data, error, refresh } = useLoad(api.licenses, []);
  const [days, setDays] = useState<Record<string, string>>({});
  const act = async (n: string, patch: Record<string, unknown>) => {
    try { await api.updateLicense(n, patch); refresh(); } catch (e) { alert(friendlyError(e)); }
  };
  return (
    <section data-testid="licenses-panel">
      <h2>Licenças</h2>
      {error && <p className="error">{error}</p>}
      <table><thead><tr><th>Organização</th><th>Número</th><th>Estado</th><th>Validade</th><th>Utilizadores</th><th></th></tr></thead>
        <tbody>{(data || []).map((l: License) => (
          <tr key={l.tenantId} data-testid="license-row">
            <td>{l.tenantName}</td><td className="mono">{l.licenseNumber || "—"}</td><td>{friendly(LICENSE_STATES, l.state)}</td>
            <td>{l.validUntil ? new Date(l.validUntil).toLocaleDateString("pt-AO") : "Sem prazo"}</td>
            <td>{l.activeUsers}{l.maxUsers ? ` / ${l.maxUsers}` : ""}</td>
            <td className="row-actions">
              <input placeholder="Dias" type="number" value={days[l.licenseNumber || ""] || ""} onChange={e => setDays(d => ({ ...d, [l.licenseNumber || ""]: e.target.value }))} />
              <button data-testid="license-extend" onClick={() => act(l.licenseNumber!, { extendDays: Number(days[l.licenseNumber || ""] || 365) })}>Renovar</button>
              <button data-testid="license-suspend" onClick={() => act(l.licenseNumber!, { status: "suspended" })}>Suspender</button>
              <button onClick={() => act(l.licenseNumber!, { status: "active" })}>Activar</button>
            </td>
          </tr>
        ))}</tbody></table>
    </section>
  );
}

const SERVICE_STATES: Record<string, string> = { up: "Em funcionamento", down: "Em baixo", unknown: "Sem dados recentes" };
const fmtTime = (iso: string) => new Date(iso).toLocaleString("pt-AO", { dateStyle: "short", timeStyle: "short" });
const fmtDuration = (s: number | null) => s == null ? "em curso"
  : s < 3600 ? `${Math.max(1, Math.round(s / 60))} min` : `${Math.floor(s / 3600)} h ${String(Math.round((s % 3600) / 60)).padStart(2, "0")} min`;
const pct = (v: number | null) => v == null ? "—" : `${v.toLocaleString("pt-AO", { maximumFractionDigits: 2 })}%`;

/** Monitorização própria: o watchdog mede o /health a cada minuto; a API guarda as métricas. */
function ServiceStatusPanel({ token }: { token: string }) {
  const [s, setS] = useState<ServiceStatus | null>(null);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState("");
  const [log, setLog] = useState<string[] | null>(null);
  const [tick, setTick] = useState(0);
  useEffect(() => {
    let alive = true;
    const load = () => api.serviceStatus(token)
      .then((r) => { if (alive) { setS(r.data); setError(""); } })
      .catch((e) => { if (alive) setError(friendlyError(e)); });
    load();
    const id = setInterval(load, 60_000);
    return () => { alive = false; clearInterval(id); };
  }, [token, tick]);

  const act = async (name: string, fn: () => Promise<unknown>, confirmText?: string) => {
    if (confirmText && !confirm(confirmText)) return;
    setBusy(name); setError("");
    try { await fn(); setTick((t) => t + 1); }
    catch (e) { setError(friendlyError(e)); }
    finally { setBusy(""); }
  };
  const toggleLog = () => log ? setLog(null)
    : act("log", async () => setLog((await api.serviceLog(token, 200)).data.lines));

  if (error) return <p className="error">{error}</p>;
  if (!s) return <p className="hint">A carregar o estado do serviço…</p>;
  const lastHour = s.metrics.reduce((acc, m) => {
    for (const [route, n] of Object.entries(m.errorRoutes || {})) acc[route] = (acc[route] ?? 0) + n;
    return acc;
  }, {} as Record<string, number>);
  const last = s.metrics[s.metrics.length - 1];
  return (
    <section data-testid="service-status">
      <h2>Estado do serviço</h2>
      <div className="kpis">
        <div className={`kpi state-${s.state}`}><small>API</small><strong data-testid="service-state">{SERVICE_STATES[s.state]}</strong>
          <small>{s.state === "down" && s.since ? `desde ${fmtTime(s.since)}` : s.lastProbe ? `última medição ${fmtTime(s.lastProbe.ts)}` : "sem medições"}</small></div>
        <div className="kpi"><small>Disponibilidade 24 h</small><strong>{pct(s.uptime.last24h)}</strong><small>30 dias: {pct(s.uptime.last30d)}</small></div>
        <div className="kpi"><small>Resposta do /health (24 h)</small><strong>{s.latencyMs24h.p50 ?? "—"} ms</strong><small>p95: {s.latencyMs24h.p95 ?? "—"} ms</small></div>
        <div className="kpi"><small>Erros 24 h</small><strong>{s.last24h.errors5xx}</strong><small>5xx em {s.last24h.requests.toLocaleString("pt-AO")} pedidos · {s.last24h.logErrors} no log</small></div>
        <div className={`kpi ${!s.backup || !s.backup.offsite || Date.now() - new Date(s.backup.ts).getTime() > 26 * 3600_000 ? "state-unknown" : "state-up"}`} data-testid="service-backup">
          <small>Cópia de segurança</small>
          <strong>{s.backup ? fmtTime(s.backup.ts) : "Nenhuma"}</strong>
          <small>{s.backup ? `${(s.backup.bytes / 1048576).toFixed(1)} MB · ${s.backup.offsite ? "no B2" : "só no servidor"}` : "configurar scripts/backup.sh"}
            {" · "}reposição testada: {s.restoreTest ? fmtTime(s.restoreTest.ts) : "nunca"}</small>
        </div>
        <div className="kpi"><small>Agora</small><strong>{last ? `${last.rssMb} MB` : "—"}</strong><small>{last ? `CPU ${last.cpuPct}% · fila ${last.queueWaiting ?? "sem Redis"}` : "sem métricas"}</small></div>
      </div>
      <div className="row-actions" data-testid="service-actions">
        <button data-testid="service-restart" disabled={!!busy || s.restartPending}
          onClick={() => act("restart", () => api.restartService(token), "Reiniciar a API? Os pedidos em curso falham e a app fica alguns segundos sem resposta.")}>
          {s.restartPending ? "Reinício pedido (próximo minuto)" : "Reiniciar API"}
        </button>
        {s.maintenanceUntil
          ? <button data-testid="service-maintenance-off" disabled={!!busy} onClick={() => act("maint", () => api.setMaintenance(token, 0))}>Terminar manutenção</button>
          : <button data-testid="service-maintenance-on" disabled={!!busy} onClick={() => act("maint", () => api.setMaintenance(token, 60))}>Manutenção 1 hora</button>}
        <button data-testid="service-log" disabled={busy === "log"} onClick={toggleLog}>{log ? "Esconder log" : "Ver log"}</button>
        {s.maintenanceUntil && <span className="badge">em manutenção até {fmtTime(s.maintenanceUntil)}: sem alertas</span>}
      </div>
      {log && <pre className="log" data-testid="service-log-lines">{log.join("\n")}</pre>}
      {s.state === "unknown" && <p className="hint">Há mais de 3 minutos sem medições: o watchdog (cron do run.sh) ou o próprio servidor também parou. O UptimeRobot continua a ser o plano B para este caso.</p>}

      <h3>Incidentes (30 dias)</h3>
      {s.incidents.length === 0 ? <p className="hint">Sem incidentes.</p> : (
        <table data-testid="service-incidents"><thead><tr><th>Início</th><th>Fim</th><th>Duração</th><th>Motivo</th></tr></thead>
          <tbody>{s.incidents.map((i) => (
            <tr key={i.start}><td>{fmtTime(i.start)}</td><td>{i.end ? fmtTime(i.end) : "—"}</td><td>{fmtDuration(i.durationS)}</td>
              <td>{i.reason || "—"}{i.maintenance && <span className="badge">manutenção</span>}</td></tr>
          ))}</tbody></table>
      )}

      <h3>Últimos arranques</h3>
      {s.restarts.length === 0 ? <p className="hint">Sem registos.</p> : (
        <table><thead><tr><th>Quando</th><th>Tipo</th><th>Motivo</th></tr></thead>
          <tbody>{s.restarts.map((r) => (
            <tr key={r.ts + r.kind}><td>{fmtTime(r.ts)}</td><td>{r.kind === "restart" ? "Reposta pelo watchdog" : "Arranque da API"}</td><td>{r.reason || "—"}</td></tr>
          ))}</tbody></table>
      )}

      {s.actions.length > 0 && (<>
        <h3>Acções no painel</h3>
        <table><thead><tr><th>Quando</th><th>Acção</th></tr></thead>
          <tbody>{s.actions.map((a) => <tr key={a.ts}><td>{fmtTime(a.ts)}</td><td>{a.reason}</td></tr>)}</tbody></table>
      </>)}

      {Object.keys(lastHour).length > 0 && (<>
        <h3>Rotas com erros 5xx (última hora)</h3>
        <table><thead><tr><th>Rota</th><th>Erros</th></tr></thead>
          <tbody>{Object.entries(lastHour).sort((a, b) => b[1] - a[1]).map(([route, n]) => (
            <tr key={route}><td className="mono">{route}</td><td>{n}</td></tr>
          ))}</tbody></table>
      </>)}
    </section>
  );
}

function Platform() {
  const [token, setToken] = useState(getPlatformToken() || "");
  const [lookup, setLookup] = useState("");
  const [rows, setRows] = useState<PlatformLicense[] | null>(null);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState("");

  const load = async () => {
    if (!token) return;
    setError("");
    try { setRows((await api.platformLicenses(token)).data); }
    catch (e) { setError(friendlyError(e)); }
  };

  // Carrega apenas se já houver token guardado; nunca dispara pedido com token vazio.
  useEffect(() => { if (token) load(); /* eslint-disable-next-line react-hooks/exhaustive-deps */ }, []);

  const save = () => { setPlatformToken(token); load(); };

  const find = async () => {
    if (!token || !lookup.trim()) return;
    setError("");
    try { setRows([(await api.platformLicense(token, lookup.trim())).data]); }
    catch (e) { setError(friendlyError(e)); }
  };

  const act = async (n: string, patch: PlatformLicensePatch) => {
    if (!token) return;
    setBusy(n); setError("");
    try { await api.updatePlatformLicense(token, n, patch); await load(); }
    catch (e) { setError(friendlyError(e)); }
    finally { setBusy(""); }
  };

  return (
    <section data-testid="platform-panel">
      <h2>Plataforma · Licenças</h2>
      {error && <p className="error">{error}</p>}
      <div className="card form-grid">
        <label>Chave de acesso da plataforma<input data-testid="platform-token" type="password" value={token} onChange={e => setToken(e.target.value)} /></label>
        <button data-testid="platform-save" onClick={save} disabled={!token}>Guardar chave</button>
        <label>Consultar licença<input data-testid="platform-lookup" value={lookup} onChange={e => setLookup(e.target.value)} placeholder="DOCID-..." /></label>
        <button data-testid="platform-find" onClick={find} disabled={!token || !lookup.trim()}>Consultar</button>
      </div>
      {rows && token && <ServiceStatusPanel token={token} />}
      <h2>Licenças</h2>
      <table data-testid="platform-list"><thead><tr><th>Organização</th><th>Número</th><th>Estado</th><th>Validade</th><th>Dias</th><th>Utilizadores</th><th></th></tr></thead>
        <tbody>{(rows || []).map((l: PlatformLicense) => (
          <tr key={l.organizationId} data-testid="platform-row">
            <td>{l.name}<small>Endereço: {l.slug}</small></td><td className="mono">{l.licenseNumber}</td><td>{friendly(PLATFORM_STATES, l.state)}</td>
            <td>{l.validUntil ? new Date(l.validUntil).toLocaleDateString("pt-AO") : "Sem prazo"}</td>
            <td>{l.daysLeft ?? "—"}</td>
            <td>{l.activeUsers}{l.maxUsers ? ` / ${l.maxUsers}` : ""}</td>
            <td className="row-actions">
              <button data-testid="platform-renew" disabled={!token || busy === l.licenseNumber} onClick={() => act(l.licenseNumber, { extendDays: 365 })}>Renovar</button>
              <button data-testid="platform-suspend" disabled={!token || busy === l.licenseNumber} onClick={() => act(l.licenseNumber, { status: "suspended" })}>Suspender</button>
              <button disabled={!token || busy === l.licenseNumber} onClick={() => act(l.licenseNumber, { status: "active" })}>Reactivar</button>
            </td>
          </tr>
        ))}</tbody></table>
    </section>
  );
}

export default function App() {
  const [token, setTokenState] = useState(getToken());
  const [tab, setTab] = useState<Tab>("orders");
  if (!token) return <Login onLogin={() => setTokenState(getToken())} />;

  const tabs: Array<[Tab, string]> = [["orders", "Pedidos"], ["plans", "Planos"], ["tenants", "Organizações"], ["licenses", "Licenças"], ["platform", "Plataforma"]];
  return (
    <div className="shell">
      <header>
        <div><h1>DocID · Provedora</h1><p>Gestão de pedidos, planos e licenças</p></div>
        <button onClick={() => { clearToken(); setTokenState(null); }}>Sair</button>
      </header>
      <nav>{tabs.map(([key, label]) => <button key={key} data-testid={`tab-${key}`} className={tab === key ? "active" : ""} onClick={() => setTab(key)}>{label}</button>)}</nav>
      <main>
        {tab === "orders" && <Orders />}
        {tab === "plans" && <Plans />}
        {tab === "tenants" && <Tenants />}
        {tab === "licenses" && <Licenses />}
        {tab === "platform" && <Platform />}
      </main>
    </div>
  );
}
