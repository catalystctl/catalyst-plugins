/**
 * Rust Admin — главная вкладка сервера: шапка со статусами, сводные
 * показатели и внутренние разделы (консоль, игроки, чат, сервер, Oxide,
 * баны, задачи, журнал, настройки).
 */
import { useCallback, useEffect, useRef, useState } from 'react';
import {
  AlertTriangle,
  Ban,
  Crosshair,
  ListChecks,
  MessageSquare,
  Puzzle,
  Radio,
  RefreshCw,
  ScrollText,
  Server as ServerIcon,
  Settings,
  Terminal,
  Users,
} from 'lucide-react';
import * as api from './api';
import type {
  RustChatMessage,
  RustConnection,
  RustInfo,
  RustPlayer,
  RustServerInfoResponse,
  RustSettings,
  RustTransport,
} from './api';
import { Badge, Button, Card, CardTitle, Skeleton, Spinner, StatsCard, cn } from './ui';
import { errMsg, formatClock, formatDateTime, formatMemory, formatNumber, formatUptime, timeAgo } from './format';
import { ConsolePanel } from './panels/ConsolePanel';
import type { ConsoleEntry } from './panels/ConsolePanel';
import { PlayersPanel } from './panels/PlayersPanel';
import { ChatPanel } from './panels/ChatPanel';
import type { ChatEntry } from './panels/ChatPanel';
import { ServerPanel } from './panels/ServerPanel';
import { OxidePanel } from './panels/OxidePanel';
import { BansPanel } from './panels/BansPanel';
import { TasksPanel } from './panels/TasksPanel';
import { AuditPanel } from './panels/AuditPanel';
import { SettingsPanel } from './panels/SettingsPanel';

type TabId = 'console' | 'players' | 'chat' | 'server' | 'oxide' | 'bans' | 'tasks' | 'audit' | 'settings';

const EMPTY_CONNECTION: RustConnection = {
  connected: false,
  connecting: false,
  host: null,
  port: null,
  source: null,
  lastError: null,
};

const TABS: Array<{ id: TabId; label: string; icon: typeof Terminal }> = [
  { id: 'console', label: 'Консоль', icon: Terminal },
  { id: 'players', label: 'Игроки', icon: Users },
  { id: 'chat', label: 'Чат', icon: MessageSquare },
  { id: 'server', label: 'Сервер', icon: ServerIcon },
  { id: 'oxide', label: 'Oxide/uMod', icon: Puzzle },
  { id: 'bans', label: 'Баны', icon: Ban },
  { id: 'tasks', label: 'Задачи', icon: ListChecks },
  { id: 'audit', label: 'Журнал', icon: ScrollText },
  { id: 'settings', label: 'Настройки', icon: Settings },
];

const MAX_CONSOLE_LINES = 600;
const MAX_CHAT_ENTRIES = 400;

function toChatEntry(chat: RustChatMessage): ChatEntry {
  return {
    key: `${chat.ts ?? ''}-${chat.userId}-${chat.time ?? ''}-${Math.random().toString(36).slice(2, 8)}`,
    ts: chat.ts ?? new Date().toISOString(),
    channel: Number(chat.channel ?? 0),
    username: chat.username || 'Неизвестный',
    message: chat.message ?? '',
    userId: chat.userId ?? '',
  };
}

export function RustAdminTab({ serverId }: { serverId: string; [key: string]: unknown }) {
  const [tab, setTab] = useState<TabId>('console');
  const [loadTick, setLoadTick] = useState(0);
  const [info, setInfo] = useState<RustInfo | null>(null);
  const [transport, setTransport] = useState<RustTransport | null>(null);
  const [connection, setConnection] = useState<RustConnection>(EMPTY_CONNECTION);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [refreshing, setRefreshing] = useState(false);

  const [snapshot, setSnapshot] = useState<RustServerInfoResponse | null>(null);
  const [snapshotAt, setSnapshotAt] = useState<string | null>(null);
  const [players, setPlayers] = useState<RustPlayer[]>([]);
  const [playersAt, setPlayersAt] = useState<string | null>(null);
  const [liveError, setLiveError] = useState<string | null>(null);
  const [oxide, setOxide] = useState<boolean | null>(null);
  const [oxideVersion, setOxideVersion] = useState<string | null>(null);

  const [consoleLines, setConsoleLines] = useState<ConsoleEntry[]>([]);
  const [chat, setChat] = useState<ChatEntry[]>([]);
  const [wsLive, setWsLive] = useState(false);
  const [refreshKey, setRefreshKey] = useState(0);
  const [now, setNow] = useState(() => Date.now());

  const seqRef = useRef(0);
  const historyLoadedRef = useRef(false);
  const enabledRef = useRef(false);
  const connectionRef = useRef(connection);
  connectionRef.current = connection;
  const serverIdRef = useRef(serverId);
  serverIdRef.current = serverId;

  const nextKey = () => `${Date.now()}-${++seqRef.current}`;

  const bumpChanged = useCallback(() => setRefreshKey((k) => k + 1), []);

  const appendConsole = useCallback(
    (entries: Array<{ line: string; kind?: ConsoleEntry['kind']; ts?: string }>) => {
      if (!entries.length) return;
      setConsoleLines((prev) => {
        const added = entries.map((e) => ({
          key: nextKey(),
          ts: e.ts ?? new Date().toISOString(),
          line: e.line,
          kind: e.kind ?? ('out' as const),
        }));
        const next = [...prev, ...added];
        return next.length > MAX_CONSOLE_LINES ? next.slice(-MAX_CONSOLE_LINES) : next;
      });
    },
    [],
  );

  const clearConsole = useCallback(() => setConsoleLines([]), []);

  // ── Загрузка данных ──────────────────────────────────────────────────────

  const loadSnapshot = useCallback(async (silent = false) => {
    const sid = serverIdRef.current;
    try {
      const res = await api.fetchServerInfo(sid);
      if (serverIdRef.current !== sid) return;
      setSnapshot(res);
      setSnapshotAt(res.fetchedAt);
      if (res.oxide !== null && res.oxide !== undefined) {
        setOxide(res.oxide);
        setOxideVersion(res.oxideVersion);
      }
      if (res.connection) setConnection(res.connection);
      setLiveError(null);
    } catch (e) {
      if (!silent && serverIdRef.current === sid) setLiveError(errMsg(e, 'Не удалось получить serverinfo'));
    }
  }, []);

  const loadPlayers = useCallback(async (silent = false) => {
    const sid = serverIdRef.current;
    try {
      const list = await api.fetchPlayers(sid);
      if (serverIdRef.current !== sid) return;
      setPlayers(list);
      setPlayersAt(new Date().toISOString());
      if (!silent) setLiveError(null);
    } catch (e) {
      if (!silent && serverIdRef.current === sid) setLiveError(errMsg(e, 'Не удалось получить playerlist'));
    }
  }, []);

  // Ручное обновление списка игроков (в том числе после кика/бана/мута).
  // Для пользователей только с правом чтения POST недоступен — тогда просто читаем playerlist.
  const refreshPlayersManual = useCallback(async () => {
    const sid = serverIdRef.current;
    try {
      const res = await api.refreshPlayers(sid);
      if (serverIdRef.current !== sid) return;
      setPlayers(res.players);
      setPlayersAt(new Date().toISOString());
      setLiveError(null);
      bumpChanged();
    } catch (e) {
      try {
        await loadPlayers(false);
      } catch {
        setLiveError(errMsg(e, 'Не удалось обновить список игроков'));
      }
    }
  }, [bumpChanged, loadPlayers]);

  // Инициализация / смена сервера.
  useEffect(() => {
    let cancelled = false;
    enabledRef.current = false;
    historyLoadedRef.current = false;
    setTab('console');
    setInfo(null);
    setTransport(null);
    setConnection(EMPTY_CONNECTION);
    setLoading(true);
    setError(null);
    setSnapshot(null);
    setSnapshotAt(null);
    setPlayers([]);
    setPlayersAt(null);
    setLiveError(null);
    setOxide(null);
    setOxideVersion(null);
    setConsoleLines([]);
    setChat([]);
    setRefreshKey(0);

    (async () => {
      try {
        const [inf, tr] = await Promise.all([
          api.fetchInfo(serverId),
          api.fetchTransport(serverId).catch(() => null),
        ]);
        if (cancelled) return;
        setInfo(inf);
        setConnection(inf.connection);
        enabledRef.current = inf.settings.enabled;
        if (tr) setTransport(tr);
        setLoading(false);
        if (inf.settings.enabled) {
          try {
            const res = await api.connectRcon(serverId);
            if (cancelled) return;
            setConnection(res.connection);
            if (res.transport) setTransport(res.transport);
            if (res.available) {
              // Не ждём WS-события о подключении: sendRcon внутри этих
              // запросов сам дождётся установки соединения.
              void loadSnapshot(false);
              void loadPlayers(false);
            } else if (res.reason) {
              setLiveError(res.reason);
            }
          } catch (e) {
            if (!cancelled) setLiveError(errMsg(e, 'Не удалось подключиться к RCON'));
          }
        }
      } catch (e) {
        if (cancelled) return;
        setError(errMsg(e, 'Не удалось загрузить данные Rust Admin'));
        setLoading(false);
      }
    })();

    return () => {
      cancelled = true;
    };
  }, [serverId, loadTick, loadSnapshot, loadPlayers]);

  // Живые события через WebSocket панели.
  useEffect(() => {
    const off = api.subscribePluginEvents(
      serverId,
      (ev) => {
        if (serverIdRef.current !== serverId) return;
        switch (ev.type) {
          case 'console':
            appendConsole([{ line: ev.line, kind: 'out', ts: ev.ts }]);
            break;
          case 'chat':
            setChat((prev) => {
              const next = [...prev, toChatEntry(ev.chat)];
              return next.length > MAX_CHAT_ENTRIES ? next.slice(-MAX_CHAT_ENTRIES) : next;
            });
            break;
          case 'connection':
            setConnection(ev.connection);
            break;
          case 'changed':
            setRefreshKey((k) => k + 1);
            break;
          default:
            break;
        }
      },
      (live) => {
        if (serverIdRef.current === serverId) setWsLive(live);
      },
    );
    return () => {
      off();
      setWsLive(false);
    };
  }, [serverId, appendConsole]);

  // История консоли и чата при первом подключении RCON.
  useEffect(() => {
    if (!connection.connected || historyLoadedRef.current) return;
    historyLoadedRef.current = true;
    const sid = serverId;
    let cancelled = false;
    api
      .fetchHistory(sid)
      .then((h) => {
        if (cancelled || serverIdRef.current !== sid) return;
        if (h.lines.length > 0) {
          setConsoleLines((prev) =>
            prev.length > 0
              ? prev
              : h.lines.slice(-MAX_CONSOLE_LINES).map((l) => ({
                  key: nextKey(),
                  ts: l.ts,
                  line: l.line,
                  kind: 'out' as const,
                })),
          );
        }
        if (h.chats.length > 0) {
          setChat((prev) => (prev.length > 0 ? prev : h.chats.slice(-200).map(toChatEntry)));
        }
        if (h.connection) setConnection(h.connection);
      })
      .catch(() => {
        historyLoadedRef.current = false;
      });
    return () => {
      cancelled = true;
    };
  }, [connection.connected, serverId]);

  // После установки соединения — первичная загрузка serverinfo и игроков.
  useEffect(() => {
    if (!connection.connected || !enabledRef.current) return;
    void loadSnapshot(false);
    void loadPlayers(false);
  }, [connection.connected, loadSnapshot, loadPlayers]);

  // Периодическое обновление сводки и игроков, пока вкладка открыта.
  // Работает и без WebSocket: если соединение RCON ещё не установлено,
  // уточняет его состояние через /transport (без обращения к самому RCON).
  useEffect(() => {
    if (!info?.settings.enabled) return;
    let cancelled = false;
    const tick = async () => {
      if (cancelled) return;
      if (typeof document !== 'undefined' && document.visibilityState === 'hidden') return;
      if (!connectionRef.current.connected) {
        try {
          const tr = await api.fetchTransport(serverId);
          if (cancelled) return;
          setTransport(tr);
          setConnection(tr.connection);
        } catch {
          /* следующий тик повторит */
        }
        return;
      }
      void loadSnapshot(true);
      void loadPlayers(true);
    };
    const id = setInterval(() => void tick(), 15_000);
    return () => {
      cancelled = true;
      clearInterval(id);
    };
  }, [serverId, info?.settings.enabled, loadSnapshot, loadPlayers]);

  // Обновление относительного времени («обновлено 5 с назад»).
  useEffect(() => {
    const id = setInterval(() => setNow(Date.now()), 20_000);
    return () => clearInterval(id);
  }, []);

  const fullRefresh = async () => {
    setRefreshing(true);
    try {
      const [inf, tr] = await Promise.all([
        api.fetchInfo(serverId).catch(() => null),
        api.fetchTransport(serverId).catch(() => null),
      ]);
      if (inf) {
        setInfo(inf);
        setConnection(inf.connection);
        enabledRef.current = inf.settings.enabled;
      }
      if (tr) setTransport(tr);
      if (enabledRef.current) {
        if (connection.connected) {
          await Promise.all([loadSnapshot(false), loadPlayers(false)]);
        } else {
          try {
            const res = await api.connectRcon(serverId);
            setConnection(res.connection);
            if (res.transport) setTransport(res.transport);
            if (res.available) {
              await Promise.all([loadSnapshot(false), loadPlayers(false)]);
            } else if (res.reason) {
              setLiveError(res.reason);
            }
          } catch (e) {
            setLiveError(errMsg(e, 'Не удалось подключиться к RCON'));
          }
        }
        setRefreshKey((k) => k + 1);
      }
    } finally {
      setRefreshing(false);
    }
  };

  const handleSettingsUpdated = useCallback((s: RustSettings) => {
    enabledRef.current = s.enabled;
    setInfo((prev) => (prev ? { ...prev, settings: s } : prev));
    if (!s.enabled) {
      setSnapshot(null);
      setSnapshotAt(null);
      setPlayers([]);
      setPlayersAt(null);
      setLiveError(null);
      historyLoadedRef.current = false;
    }
  }, []);

  const handleConnection = useCallback((c: RustConnection) => setConnection(c), []);

  const handleDetected = useCallback((present: boolean) => {
    setOxide(present);
    if (!present) setOxideVersion(null);
  }, []);

  // ── Рендер ───────────────────────────────────────────────────────────────

  if (loading && !info) {
    return (
      <div className="space-y-4">
        <Skeleton className="h-24 w-full" />
        <Skeleton className="h-9 w-full max-w-3xl" />
        <div className="grid grid-cols-2 lg:grid-cols-4 gap-3">
          <Skeleton className="h-24 w-full" />
          <Skeleton className="h-24 w-full" />
          <Skeleton className="h-24 w-full" />
          <Skeleton className="h-24 w-full" />
        </div>
        <Skeleton className="h-96 w-full" />
      </div>
    );
  }

  if (error && !info) {
    return (
      <Card>
        <div className="flex items-start gap-2 text-sm text-red-300">
          <AlertTriangle className="h-4 w-4 mt-0.5 shrink-0" />
          <div>
            <div className="font-medium">Не удалось открыть Rust Admin</div>
            <div className="text-xs mt-1 text-muted-foreground">{error}</div>
          </div>
        </div>
        <Button size="sm" variant="outline" className="mt-3" onClick={() => setLoadTick((t) => t + 1)}>
          <RefreshCw className="h-3.5 w-3.5" /> Повторить
        </Button>
      </Card>
    );
  }

  if (!info) return null;

  const enabled = info.settings.enabled;
  const sInfo = snapshot?.info ?? null;
  const liveBlocked = Boolean(liveError) && !connection.connected;

  return (
    <div className="space-y-4">
      {/* Шапка */}
      <Card>
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div className="min-w-0">
            <div className="flex flex-wrap items-center gap-2">
              <Crosshair className="h-5 w-5 text-primary shrink-0" />
              <h2 className="text-lg font-semibold">Rust Admin</h2>
              {info.server.name ? (
                <span className="text-sm text-muted-foreground truncate">· {info.server.name}</span>
              ) : null}
              {info.server.status ? <Badge tone="zinc">сервер: {info.server.status}</Badge> : null}
            </div>
            <div className="mt-2 flex flex-wrap items-center gap-1.5">
              {!enabled ? (
                <Badge tone="amber">не включён</Badge>
              ) : connection.connected ? (
                <Badge tone="green" title={connection.host ? `${connection.host}:${connection.port}` : undefined}>
                  RCON подключён{connection.port ? ` :${connection.port}` : ''}
                </Badge>
              ) : connection.connecting ? (
                <Badge tone="amber">RCON: подключение…</Badge>
              ) : (
                <Badge tone="red" title={connection.lastError ?? undefined}>
                  RCON отключён
                </Badge>
              )}
              {oxide === true ? (
                <Badge tone="purple">Oxide/uMod{oxideVersion ? ` ${oxideVersion}` : ''}</Badge>
              ) : oxide === false ? (
                <Badge tone="zinc" title="Команды oxide.* на этом сервере недоступны">
                  Oxide/uMod не обнаружен
                </Badge>
              ) : (
                <Badge tone="zinc">Oxide/uMod: неизвестно</Badge>
              )}
              <Badge
                tone={wsLive ? 'blue' : 'zinc'}
                title="Живые обновления вкладки через WebSocket панели"
              >
                <Radio className="h-3 w-3 mr-1" /> {wsLive ? 'живые события' : 'WS переподключается'}
              </Badge>
              <Badge tone="zinc">записей в журнале: {info.actionCount}</Badge>
              <Badge tone="zinc">задач: {info.taskCount}</Badge>
            </div>
          </div>
          <div className="flex items-center gap-2">
            {snapshotAt ? (
              <span className="text-[11px] text-muted-foreground hidden sm:inline" title={formatDateTime(snapshotAt)}>
                обновлено {timeAgo(snapshotAt, now)}
              </span>
            ) : null}
            <Button size="sm" variant="outline" disabled={refreshing} onClick={() => void fullRefresh()}>
              {refreshing ? <Spinner /> : <RefreshCw className="h-3.5 w-3.5" />} Обновить
            </Button>
          </div>
        </div>

        {!enabled ? (
          <div className="mt-3 rounded-md border border-amber-700/40 bg-amber-950/30 px-3 py-2 text-xs text-amber-300">
            Rust Admin выключен для этого сервера. Откройте раздел «Настройки», включите вкладку и сохраните — после
            этого станут доступны консоль, игроки, чат, баны, задачи и Oxide/uMod.
          </div>
        ) : null}
        {enabled && liveError && tab !== 'players' ? (
          <div className="mt-3 rounded-md border border-amber-700/40 bg-amber-950/30 px-3 py-2 text-xs text-amber-300">
            {liveError}
          </div>
        ) : null}
      </Card>

      {/* Сводные показатели сервера */}
      {enabled ? (
        <div className="grid grid-cols-2 lg:grid-cols-4 gap-3">
          <StatsCard
            label="Игроки"
            value={sInfo ? `${sInfo.players}/${sInfo.maxPlayers}` : '—'}
            sub={
              sInfo
                ? sInfo.queued > 0
                  ? `в очереди: ${sInfo.queued}`
                  : sInfo.joining > 0
                    ? `подключаются: ${sInfo.joining}`
                    : snapshotAt
                      ? `обновлено ${formatClock(snapshotAt)}`
                      : undefined
                : connection.connected
                  ? 'загрузка…'
                  : 'нет соединения RCON'
            }
          />
          <StatsCard
            label="FPS"
            value={sInfo ? formatNumber(sInfo.framerate) : '—'}
            sub={sInfo ? `память: ${formatMemory(sInfo.memory)}` : undefined}
          />
          <StatsCard
            label="Сущности"
            value={sInfo ? formatNumber(sInfo.entityCount) : '—'}
            sub={sInfo ? `коллекций: ${formatNumber(sInfo.collections)}` : undefined}
          />
          <StatsCard
            label="Аптайм"
            value={sInfo ? formatUptime(sInfo.uptime) : '—'}
            sub={sInfo ? `карта: ${sInfo.map || '—'}${sInfo.gameTime ? ` · ${sInfo.gameTime}` : ''}` : undefined}
          />
        </div>
      ) : null}

      {/* Вкладки разделов */}
      <div className="flex flex-wrap gap-1 rounded-lg border border-border bg-card p-1" role="tablist" aria-label="Разделы Rust Admin">
        {TABS.map((t) => {
          const Icon = t.icon;
          const active = tab === t.id;
          return (
            <button
              key={t.id}
              type="button"
              role="tab"
              aria-selected={active}
              onClick={() => setTab(t.id)}
              className={cn(
                'inline-flex items-center gap-1.5 rounded-md px-3 py-1.5 text-xs font-medium transition-colors',
                active
                  ? 'bg-primary text-primary-foreground shadow'
                  : 'text-muted-foreground hover:bg-accent hover:text-accent-foreground',
              )}
            >
              <Icon className="h-3.5 w-3.5" />
              {t.label}
              {t.id === 'players' && players.length > 0 ? (
                <span className={cn('rounded px-1 text-[10px] font-mono', active ? 'bg-black/20' : 'bg-muted')}>
                  {players.length}
                </span>
              ) : null}
              {t.id === 'chat' && chat.length > 0 ? (
                <span className={cn('rounded px-1 text-[10px] font-mono', active ? 'bg-black/20' : 'bg-muted')}>
                  {chat.length}
                </span>
              ) : null}
            </button>
          );
        })}
      </div>

      {/* Содержимое раздела */}
      {!enabled && tab !== 'settings' ? (
        <Card>
          <CardTitle>
            <span className="flex items-center gap-2">
              <Crosshair className="h-4 w-4" /> Включите Rust Admin для этого сервера
            </span>
          </CardTitle>
          <p className="text-sm text-muted-foreground mb-3">
            Вкладка работает по принципу явного согласия: пока Rust Admin не включён в настройках, плагин не отправляет
            команды на сервер, не открывает WebRCON и не читает конфигурацию. Параметры RCON определяются автоматически
            из команды запуска, окружения или <span className="font-mono">server.cfg</span>; при необходимости их можно
            задать вручную.
          </p>
          <div className="flex flex-wrap gap-2">
            <Button size="sm" onClick={() => setTab('settings')}>
              <Settings className="h-3.5 w-3.5" /> Перейти в настройки
            </Button>
          </div>
        </Card>
      ) : tab === 'console' ? (
        <ConsolePanel
          serverId={serverId}
          lines={consoleLines}
          connected={connection.connected}
          onAppend={appendConsole}
          onClear={clearConsole}
          onChanged={bumpChanged}
        />
      ) : tab === 'players' ? (
        <div className="space-y-4">
          <PlayersPanel
            serverId={serverId}
            players={players}
            playersAt={playersAt}
            connected={connection.connected}
            liveError={liveError}
            onRefresh={refreshPlayersManual}
            onChanged={bumpChanged}
          />
        </div>
      ) : tab === 'chat' ? (
        <ChatPanel serverId={serverId} chat={chat} onChanged={bumpChanged} />
      ) : tab === 'server' ? (
        <ServerPanel serverId={serverId} onChanged={bumpChanged} />
      ) : tab === 'oxide' ? (
        <OxidePanel
          serverId={serverId}
          available={oxide}
          version={oxideVersion}
          refreshKey={refreshKey}
          onDetected={handleDetected}
          onChanged={bumpChanged}
        />
      ) : tab === 'bans' ? (
        <BansPanel serverId={serverId} refreshKey={refreshKey} onChanged={bumpChanged} />
      ) : tab === 'tasks' ? (
        <TasksPanel serverId={serverId} refreshKey={refreshKey} onChanged={bumpChanged} />
      ) : tab === 'audit' ? (
        <AuditPanel serverId={serverId} refreshKey={refreshKey} />
      ) : (
        <SettingsPanel
          serverId={serverId}
          settings={info.settings}
          transport={transport}
          connection={connection}
          onUpdated={handleSettingsUpdated}
          onTransport={setTransport}
          onConnection={handleConnection}
          onChanged={bumpChanged}
        />
      )}
    </div>
  );
}
