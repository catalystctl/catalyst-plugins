/**
 * Rust Admin — typed API client for the plugin backend + live WebSocket
 * subscription. No panel-internal imports: only the public frontend SDK.
 */

import { createPluginApi } from '@catalyst/plugin-sdk/frontend';

const PLUGIN = 'rust-admin';
const api = createPluginApi(PLUGIN);

// ── Types (mirror the backend JSON) ────────────────────────────────────────

export interface RustServer {
  id: string;
  name: string;
  uuid: string;
  status: string;
  nodeId: string;
  primaryIp?: string | null;
  primaryPort?: number | null;
}

export interface RustSettings {
  serverId: string;
  /** Включён ли Rust Admin для этого сервера (по умолчанию выключен). */
  enabled: boolean;
  /** Ручной адрес RCON; пусто — берётся основной IP сервера. */
  rconHost: string;
  /** Ручной порт RCON; 0 — автоопределение. */
  rconPort: number;
  /** Сохранён ли ручной пароль. Сам пароль никогда не возвращается. */
  rconConfigured: boolean;
}

export interface RustConnection {
  connected: boolean;
  connecting: boolean;
  host: string | null;
  port: number | null;
  source: string | null;
  lastError: string | null;
}

export interface RustInfo {
  server: RustServer;
  settings: RustSettings;
  connection: RustConnection;
  actionCount: number;
  taskCount: number;
}

export interface RustTransport {
  available: boolean;
  reason: string | null;
  source: string | null;
  sourceLabel: string | null;
  host: string | null;
  port: number | null;
  portSource: string | null;
  portSourceLabel: string | null;
  cfgPath: string | null;
  connection: RustConnection;
}

export interface RustServerSnapshot {
  hostname: string;
  maxPlayers: number;
  players: number;
  queued: number;
  joining: number;
  entityCount: number;
  gameTime: string;
  uptime: number;
  map: string;
  framerate: number;
  memory: number;
  memoryUsageSystem: number;
  collections: number;
  networkIn: number;
  networkOut: number;
  restarting: boolean;
  saveCreatedTime: string;
  version: number;
  protocol: string;
}

export interface RustServerInfoResponse {
  info: RustServerSnapshot;
  oxide: boolean | null;
  oxideVersion: string | null;
  connection: RustConnection;
  fetchedAt: string;
}

export interface RustPlayer {
  steamId: string;
  ownerSteamId: string;
  name: string;
  ping: number;
  address: string;
  connectedSeconds: number;
  health: number;
}

export interface RustChatMessage {
  channel: number;
  message: string;
  userId: string;
  username: string;
  color: string | null;
  time: number | null;
  /** ISO-время получения сообщения бэкендом. */
  ts?: string;
}

export interface RustConsoleLine {
  ts: string;
  line: string;
}

export interface RustHistory {
  lines: RustConsoleLine[];
  chats: RustChatMessage[];
  connection: RustConnection;
}

export interface RustBan {
  steamId: string;
  name: string;
  reason: string;
  permanent: boolean;
  expiresAt: string | null;
  raw: string;
}

export interface RustOxidePlugin {
  index: number;
  name: string;
  title: string;
  version: string;
  author: string;
  durationSeconds: number | null;
  file: string;
}

export interface RustOxidePluginsResponse {
  oxide: boolean;
  plugins: RustOxidePlugin[];
  raw?: string | null;
}

export interface RustOxidePermissions {
  oxide: boolean;
  groups: string[];
  permissions: string[];
  raw?: string | null;
}

export interface RustAction {
  id?: string;
  _id?: string;
  serverId: string;
  action: string;
  command: string;
  target?: string | null;
  detail?: string | null;
  createdAt?: string;
  createdBy?: string | null;
  createdByName?: string | null;
}

export interface RustActionFilters {
  user?: string;
  action?: string;
  search?: string;
  from?: string;
  to?: string;
  page?: number;
  pageSize?: number;
}

export interface RustAuditPage {
  actions: RustAction[];
  total: number;
  page: number;
  pageSize: number;
  users: Array<{ id: string; name: string }>;
}

export type RustTaskAction = 'say' | 'save' | 'writecfg' | 'restart' | 'oxide_reload';

export interface RustTask {
  id: string;
  serverId: string;
  name: string;
  cron: string;
  action: RustTaskAction;
  message: string | null;
  seconds: number | null;
  enabled: boolean;
  createdBy: string | null;
  createdByName: string | null;
  createdAt: string | null;
  updatedAt: string | null;
  lastRunAt: string | null;
  lastResult: string | null;
  lastStatus: string | null;
}

export interface RustTaskInput {
  name: string;
  cron: string;
  action: RustTaskAction;
  message?: string;
  seconds?: number;
  enabled?: boolean;
}

export interface RustSendResult {
  sent: string;
  transport: string;
  output: string;
}

export interface RustTestResult {
  host: string;
  port: number;
  source: string;
  sourceLabel: string;
  latencyMs: number;
  output: string;
  serverInfo: RustServerSnapshot | null;
}

export interface RustConnectResult {
  available: boolean;
  reason: string | null;
  connection: RustConnection;
  transport?: RustTransport;
}

export interface RustTaskRunResult {
  sent: string;
  output: string;
  summary: string;
  ranAt: string;
  startedAt: string;
}

// ── Helpers ────────────────────────────────────────────────────────────────

async function unwrap<T = any>(promise: Promise<any>): Promise<T> {
  const res: any = await promise;
  if (res && typeof res === 'object' && 'success' in res && res.success === false) {
    throw new Error(res.error || 'Ошибка запроса');
  }
  return res as T;
}

const sid = (serverId: string) => `/servers/${encodeURIComponent(serverId)}`;

async function send(promise: Promise<any>): Promise<RustSendResult> {
  const res: any = await unwrap<any>(promise);
  return { sent: String(res.sent ?? ''), transport: String(res.transport ?? 'rcon'), output: String(res.output ?? '') };
}

// ── Server meta, settings, transport ───────────────────────────────────────

export async function fetchInfo(serverId: string): Promise<RustInfo> {
  return unwrap<RustInfo>(api.get(`${sid(serverId)}/info`));
}

export async function fetchSettings(serverId: string): Promise<RustSettings> {
  const res = await unwrap<{ settings: RustSettings }>(api.get(`${sid(serverId)}/settings`));
  return res.settings;
}

export async function updateSettings(serverId: string, patch: Partial<RustSettings> & { rconPassword?: string }): Promise<RustSettings> {
  const res = await unwrap<{ settings: RustSettings }>(api.put(`${sid(serverId)}/settings`, patch));
  return res.settings;
}

export async function fetchTransport(serverId: string): Promise<RustTransport> {
  const res = await unwrap<{ transport: RustTransport }>(api.get(`${sid(serverId)}/transport`));
  return res.transport;
}

export async function testRcon(serverId: string): Promise<RustTestResult> {
  const res = await unwrap<any>(api.post(`${sid(serverId)}/rcon-test`, {}));
  return {
    host: String(res.host ?? ''),
    port: Number(res.port ?? 0),
    source: String(res.source ?? ''),
    sourceLabel: String(res.sourceLabel ?? res.source ?? ''),
    latencyMs: Number(res.latencyMs ?? 0),
    output: String(res.output ?? ''),
    serverInfo: res.serverInfo ?? null,
  };
}

export async function connectRcon(serverId: string): Promise<RustConnectResult> {
  const res = await unwrap<any>(api.post(`${sid(serverId)}/rcon/connect`, {}));
  return {
    available: Boolean(res.available),
    reason: res.reason ?? null,
    connection: res.connection,
    transport: res.transport,
  };
}

export async function disconnectRcon(serverId: string): Promise<RustConnection> {
  const res = await unwrap<any>(api.post(`${sid(serverId)}/rcon/disconnect`, {}));
  return res.connection;
}

export async function fetchHistory(serverId: string): Promise<RustHistory> {
  const res = await unwrap<any>(api.get(`${sid(serverId)}/console/history`));
  return {
    lines: Array.isArray(res.lines) ? res.lines : [],
    chats: Array.isArray(res.chats) ? res.chats : [],
    connection: res.connection,
  };
}

// ── Live server data ───────────────────────────────────────────────────────

export async function fetchServerInfo(serverId: string): Promise<RustServerInfoResponse> {
  const res = await unwrap<any>(api.get(`${sid(serverId)}/serverinfo`));
  return {
    info: res.info,
    oxide: res.oxide === undefined ? null : res.oxide,
    oxideVersion: res.oxideVersion ?? null,
    connection: res.connection,
    fetchedAt: String(res.fetchedAt ?? new Date().toISOString()),
  };
}

export async function fetchPlayers(serverId: string): Promise<RustPlayer[]> {
  const res = await unwrap<any>(api.get(`${sid(serverId)}/players`));
  return Array.isArray(res.players) ? res.players : [];
}

export interface RustRefreshResult {
  players: RustPlayer[];
  count: number;
}

export async function refreshPlayers(serverId: string, opts: { silent?: boolean } = {}): Promise<RustRefreshResult> {
  const res = await unwrap<any>(api.post(`${sid(serverId)}/refresh-players`, opts.silent ? { silent: true } : {}));
  return {
    players: Array.isArray(res.players) ? res.players : [],
    count: Number(res.count ?? 0),
  };
}

export async function fetchBans(serverId: string): Promise<RustBan[]> {
  const res = await unwrap<any>(api.get(`${sid(serverId)}/bans`));
  return Array.isArray(res.bans) ? res.bans : [];
}

// ── Console, chat, moderation ──────────────────────────────────────────────

export async function sendRawCommand(serverId: string, command: string): Promise<RustSendResult> {
  return send(api.post(`${sid(serverId)}/command`, { command }));
}

export async function sendSay(serverId: string, message: string): Promise<RustSendResult> {
  return send(api.post(`${sid(serverId)}/say`, { message }));
}

export async function kickPlayer(serverId: string, payload: { steamId: string; reason?: string }): Promise<RustSendResult> {
  return send(api.post(`${sid(serverId)}/kick`, payload));
}

export interface RustBanPayload {
  steamId: string;
  name?: string;
  reason?: string;
  days?: number;
}

export async function banPlayer(serverId: string, payload: RustBanPayload): Promise<RustSendResult> {
  return send(api.post(`${sid(serverId)}/ban`, payload));
}

export async function tempbanPlayer(serverId: string, payload: RustBanPayload & { days: number }): Promise<RustSendResult> {
  return send(api.post(`${sid(serverId)}/tempban`, payload));
}

export async function unbanPlayer(serverId: string, steamId: string): Promise<RustSendResult> {
  return send(api.post(`${sid(serverId)}/unban`, { steamId }));
}

export async function mutePlayer(serverId: string, steamId: string, muted: boolean): Promise<RustSendResult & { muted: boolean }> {
  const res: any = await unwrap<any>(api.post(`${sid(serverId)}/mute`, { steamId, muted }));
  return { sent: String(res.sent ?? ''), transport: String(res.transport ?? 'rcon'), output: String(res.output ?? ''), muted: Boolean(res.muted) };
}

// ── Server actions ─────────────────────────────────────────────────────────

export async function saveServer(serverId: string): Promise<RustSendResult> {
  return send(api.post(`${sid(serverId)}/save`, {}));
}

export async function writeCfg(serverId: string): Promise<RustSendResult> {
  return send(api.post(`${sid(serverId)}/writecfg`, {}));
}

export async function restartServer(serverId: string, seconds: number): Promise<RustSendResult & { seconds: number }> {
  const res: any = await unwrap<any>(api.post(`${sid(serverId)}/restart`, { seconds }));
  return { sent: String(res.sent ?? ''), transport: String(res.transport ?? 'rcon'), output: String(res.output ?? ''), seconds: Number(res.seconds ?? seconds) };
}

export async function setTime(serverId: string, time: number, progress?: boolean | null): Promise<RustSendResult> {
  const body: Record<string, unknown> = { time };
  if (progress !== undefined && progress !== null) body.progress = progress;
  return send(api.post(`${sid(serverId)}/time`, body));
}

export async function setWeather(serverId: string, type: string, value: number): Promise<RustSendResult> {
  return send(api.post(`${sid(serverId)}/weather`, { type, value }));
}

export async function setCvar(serverId: string, cvar: string, value: string | number | boolean): Promise<RustSendResult> {
  return send(api.post(`${sid(serverId)}/cvar`, { cvar, value: String(value) }));
}

// ── Oxide / uMod ───────────────────────────────────────────────────────────

export async function fetchOxidePlugins(serverId: string): Promise<RustOxidePluginsResponse> {
  const res = await unwrap<any>(api.get(`${sid(serverId)}/oxide/plugins`));
  return {
    oxide: Boolean(res.oxide),
    plugins: Array.isArray(res.plugins) ? res.plugins : [],
    raw: res.raw ?? null,
  };
}

export async function fetchOxidePermissions(serverId: string): Promise<RustOxidePermissions> {
  const res = await unwrap<any>(api.get(`${sid(serverId)}/oxide/permissions`));
  return {
    oxide: Boolean(res.oxide),
    groups: Array.isArray(res.groups) ? res.groups : [],
    permissions: Array.isArray(res.permissions) ? res.permissions : [],
    raw: res.raw ?? null,
  };
}

export async function oxideReload(serverId: string, name: string): Promise<RustSendResult & { name: string }> {
  const res: any = await unwrap<any>(api.post(`${sid(serverId)}/oxide/reload`, { name }));
  return { sent: String(res.sent ?? ''), transport: String(res.transport ?? 'rcon'), output: String(res.output ?? ''), name: String(res.name ?? name) };
}

export async function oxideLoad(serverId: string, name: string): Promise<RustSendResult & { name: string }> {
  const res: any = await unwrap<any>(api.post(`${sid(serverId)}/oxide/load`, { name }));
  return { sent: String(res.sent ?? ''), transport: String(res.transport ?? 'rcon'), output: String(res.output ?? ''), name: String(res.name ?? name) };
}

export async function oxideUnload(serverId: string, name: string): Promise<RustSendResult & { name: string }> {
  const res: any = await unwrap<any>(api.post(`${sid(serverId)}/oxide/unload`, { name }));
  return { sent: String(res.sent ?? ''), transport: String(res.transport ?? 'rcon'), output: String(res.output ?? ''), name: String(res.name ?? name) };
}

export async function oxidePermission(
  serverId: string,
  payload: { op: 'grant' | 'revoke'; kind: 'user' | 'group'; target: string; permission: string },
): Promise<RustSendResult> {
  return send(api.post(`${sid(serverId)}/oxide/permission`, payload));
}

export async function oxideGroup(serverId: string, op: 'add' | 'remove', name: string): Promise<RustSendResult> {
  return send(api.post(`${sid(serverId)}/oxide/group`, { op, name }));
}

export async function oxideUserGroup(serverId: string, payload: { op: 'add' | 'remove'; userId: string; group: string }): Promise<RustSendResult> {
  return send(api.post(`${sid(serverId)}/oxide/usergroup`, payload));
}

// ── Audit log ──────────────────────────────────────────────────────────────

function filterParams(filters: RustActionFilters, withPages: boolean): URLSearchParams {
  const params = new URLSearchParams();
  if (filters.user) params.set('user', filters.user);
  if (filters.action) params.set('action', filters.action);
  if (filters.search) params.set('search', filters.search);
  if (filters.from) params.set('from', filters.from);
  if (filters.to) params.set('to', filters.to);
  if (withPages) {
    params.set('page', String(filters.page ?? 1));
    params.set('pageSize', String(filters.pageSize ?? 20));
  }
  return params;
}

export async function fetchActions(serverId: string, filters: RustActionFilters = {}): Promise<RustAuditPage> {
  const qs = filterParams(filters, true).toString();
  const res: any = await unwrap<any>(api.get(`${sid(serverId)}/actions?${qs}`));
  return {
    actions: Array.isArray(res.actions) ? res.actions : [],
    total: Number(res.total ?? 0),
    page: Number(res.page ?? 1),
    pageSize: Number(res.pageSize ?? 20),
    users: Array.isArray(res.users) ? res.users : [],
  };
}

export function auditCsvUrl(serverId: string, filters: RustActionFilters = {}): string {
  const qs = filterParams(filters, false).toString();
  return `/api/plugins/${PLUGIN}${sid(serverId)}/actions.csv?${qs}`;
}

// ── Scheduled tasks ────────────────────────────────────────────────────────

export async function fetchTasks(serverId: string): Promise<RustTask[]> {
  const res = await unwrap<any>(api.get(`${sid(serverId)}/tasks`));
  return Array.isArray(res.tasks) ? res.tasks : [];
}

export async function createTask(serverId: string, input: RustTaskInput): Promise<RustTask> {
  const res = await unwrap<any>(api.post(`${sid(serverId)}/tasks`, input));
  return res.task;
}

export async function updateTask(serverId: string, taskId: string, input: Partial<RustTaskInput>): Promise<RustTask> {
  const res = await unwrap<any>(api.put(`${sid(serverId)}/tasks/${encodeURIComponent(taskId)}`, input));
  return res.task;
}

export async function deleteTask(serverId: string, taskId: string): Promise<void> {
  await unwrap(api.del(`${sid(serverId)}/tasks/${encodeURIComponent(taskId)}`));
}

export async function runTask(serverId: string, taskId: string): Promise<RustTaskRunResult> {
  const res = await unwrap<any>(api.post(`${sid(serverId)}/tasks/${encodeURIComponent(taskId)}/run`, {}));
  return {
    sent: String(res.sent ?? ''),
    output: String(res.output ?? ''),
    summary: String(res.summary ?? ''),
    ranAt: String(res.ranAt ?? ''),
    startedAt: String(res.startedAt ?? ''),
  };
}

// ── Live updates over the panel WebSocket gateway ──────────────────────────

export type RustLiveEvent =
  | { type: 'changed'; kinds: string[] }
  | { type: 'console'; line: string; ts: string }
  | { type: 'chat'; chat: RustChatMessage }
  | { type: 'connection'; connection: RustConnection }
  | { type: 'command-sent'; command: string }
  | { type: 'player-kicked'; steamId: string }
  | { type: 'player-banned'; steamId: string; days: number | null }
  | { type: 'player-unbanned'; steamId: string }
  | { type: 'player-muted'; steamId: string; muted: boolean }
  | { type: 'server-action'; action: string }
  | { type: 'other'; event: string; data: any };

const PREFIX = `plugin:${PLUGIN}:`;

function toLiveEvent(event: string, data: any): RustLiveEvent {
  switch (event) {
    case 'changed':
      return { type: 'changed', kinds: Array.isArray(data?.kinds) ? data.kinds.map(String) : [] };
    case 'console':
      return { type: 'console', line: String(data?.line ?? ''), ts: String(data?.ts ?? new Date().toISOString()) };
    case 'chat':
      return {
        type: 'chat',
        chat: {
          channel: Number(data?.chat?.channel ?? 0),
          message: String(data?.chat?.message ?? ''),
          userId: String(data?.chat?.userId ?? ''),
          username: String(data?.chat?.username ?? ''),
          color: data?.chat?.color != null ? String(data.chat.color) : null,
          time: data?.chat?.time != null ? Number(data.chat.time) : null,
          ts: data?.chat?.ts ?? data?.ts ?? new Date().toISOString(),
        },
      };
    case 'connection':
      return {
        type: 'connection',
        connection: {
          connected: Boolean(data?.connection?.connected),
          connecting: Boolean(data?.connection?.connecting),
          host: data?.connection?.host ?? null,
          port: data?.connection?.port ?? null,
          source: data?.connection?.source ?? null,
          lastError: data?.connection?.lastError ?? null,
        },
      };
    case 'command-sent':
      return { type: 'command-sent', command: String(data?.command ?? '') };
    case 'player-kicked':
      return { type: 'player-kicked', steamId: String(data?.steamId ?? '') };
    case 'player-banned':
      return { type: 'player-banned', steamId: String(data?.steamId ?? ''), days: data?.days != null ? Number(data.days) : null };
    case 'player-unbanned':
      return { type: 'player-unbanned', steamId: String(data?.steamId ?? '') };
    case 'player-muted':
      return { type: 'player-muted', steamId: String(data?.steamId ?? ''), muted: Boolean(data?.muted) };
    case 'server-action':
      return { type: 'server-action', action: String(data?.action ?? '') };
    default:
      return { type: 'other', event, data };
  }
}

/**
 * Подписка на живые события Rust Admin для одного сервера через общий `/ws`
 * панели. Автопереподключение с экспоненциальной задержкой (до 30 с).
 */
export function subscribePluginEvents(
  serverId: string,
  onEvent: (ev: RustLiveEvent) => void,
  onStatus?: (connected: boolean) => void,
): () => void {
  let closed = false;
  let ws: WebSocket | null = null;
  let timer: ReturnType<typeof setTimeout> | null = null;
  let attempt = 0;

  const scheduleReconnect = () => {
    if (closed) return;
    try {
      ws?.close();
    } catch {
      /* ignore */
    }
    ws = null;
    const delay = Math.min(30_000, 1000 * Math.pow(1.6, Math.min(attempt, 8)));
    attempt += 1;
    if (timer) clearTimeout(timer);
    timer = setTimeout(connect, delay);
  };

  const connect = () => {
    if (closed) return;
    let url: string;
    try {
      const proto = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
      url = `${proto}//${window.location.host}/ws`;
    } catch {
      return;
    }
    let socket: WebSocket;
    try {
      socket = new WebSocket(url);
    } catch {
      scheduleReconnect();
      return;
    }
    ws = socket;

    socket.onopen = () => {
      if (closed || ws !== socket) return;
      attempt = 0;
      onStatus?.(true);
    };

    socket.onmessage = (ev) => {
      if (closed || ws !== socket) return;
      try {
        const msg = JSON.parse(String(ev.data));
        const type = typeof msg?.type === 'string' ? msg.type : '';
        if (!type.startsWith(PREFIX)) return;
        const data = msg.data ?? {};
        // Серверные события с serverId адресованы только своему серверу;
        // оповещения о подключении без serverId игнорируем.
        if (data.serverId && String(data.serverId) !== serverId) return;
        if (!data.serverId) return;
        onEvent(toLiveEvent(type.slice(PREFIX.length), data));
      } catch {
        /* ignore malformed frames */
      }
    };

    const down = () => {
      if (closed || ws !== socket) return;
      onStatus?.(false);
      scheduleReconnect();
    };
    socket.onclose = down;
    socket.onerror = down;
  };

  connect();
  return () => {
    closed = true;
    if (timer) clearTimeout(timer);
    timer = null;
    try {
      ws?.close();
    } catch {
      /* ignore */
    }
    ws = null;
  };
}
