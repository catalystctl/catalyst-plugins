/**
 * Rust Admin — настройки вкладки: включение для сервера, ручной RCON
 * (адрес/порт/пароль — пароль только на запись), проверка RCON, подключение.
 */
import { useEffect, useState } from 'react';
import { Activity, KeyRound, PlugZap, RefreshCw, Save, Settings, ShieldCheck } from 'lucide-react';
import * as api from '../api';
import type { RustConnection, RustSettings, RustTestResult, RustTransport } from '../api';
import { Badge, Button, Card, CardTitle, Input, Spinner } from '../ui';
import { errMsg } from '../format';

interface Notice {
  tone: 'ok' | 'err';
  text: string;
}

export function SettingsPanel({
  serverId,
  settings,
  transport,
  connection,
  onUpdated,
  onTransport,
  onConnection,
  onChanged,
}: {
  serverId: string;
  settings: RustSettings;
  transport: RustTransport | null;
  connection: RustConnection;
  onUpdated: (s: RustSettings) => void;
  onTransport: (t: RustTransport) => void;
  onConnection: (c: RustConnection) => void;
  onChanged: () => void;
}) {
  const [enabled, setEnabled] = useState(settings.enabled);
  const [host, setHost] = useState(settings.rconHost);
  const [port, setPort] = useState(settings.rconPort ? String(settings.rconPort) : '');
  const [password, setPassword] = useState('');
  const [busy, setBusy] = useState<string | null>(null);
  const [notice, setNotice] = useState<Notice | null>(null);
  const [testResult, setTestResult] = useState<RustTestResult | null>(null);
  const [transportLoading, setTransportLoading] = useState(false);

  // Синхронизация с сервером при смене сервера или после сохранения.
  useEffect(() => {
    setEnabled(settings.enabled);
    setHost(settings.rconHost);
    setPort(settings.rconPort ? String(settings.rconPort) : '');
    setPassword('');
  }, [settings.serverId, settings.enabled, settings.rconHost, settings.rconPort, settings.rconConfigured]);

  useEffect(() => {
    setTestResult(null);
    setNotice(null);
    setPassword('');
  }, [serverId]);

  const reloadTransport = async () => {
    setTransportLoading(true);
    try {
      onTransport(await api.fetchTransport(serverId));
    } catch (e) {
      setNotice({ tone: 'err', text: errMsg(e, 'Не удалось определить параметры RCON') });
    } finally {
      setTransportLoading(false);
    }
  };

  /** Сохраняет форму; возвращает true при успехе. */
  const save = async (key: string, withPassword: boolean): Promise<boolean> => {
    const rawPort = port.trim();
    let portValue = 0;
    if (rawPort !== '') {
      const n = Number(rawPort);
      if (!Number.isInteger(n) || n < 1 || n > 65535) {
        setNotice({ tone: 'err', text: 'Порт RCON должен быть целым числом от 1 до 65535 (пусто — автоопределение)' });
        return false;
      }
      portValue = n;
    }
    const hostValue = host.trim();
    if (hostValue.length > 253 || /[\s/?#@]/.test(hostValue)) {
      setNotice({
        tone: 'err',
        text: 'Некорректный адрес RCON: укажите IP или домен без протокола, пути и пробелов (пусто — основной IP сервера)',
      });
      return false;
    }
    setBusy(key);
    setNotice(null);
    try {
      const patch: Partial<RustSettings> & { rconPassword?: string } = {
        enabled,
        rconHost: hostValue,
        rconPort: portValue,
      };
      if (withPassword && password) patch.rconPassword = password;
      const updated = await api.updateSettings(serverId, patch);
      onUpdated(updated);
      setPassword('');
      onChanged();
      return true;
    } catch (e) {
      setNotice({ tone: 'err', text: errMsg(e, 'Не удалось сохранить настройки') });
      return false;
    } finally {
      setBusy(null);
    }
  };

  const submit = async () => {
    const ok = await save('save', true);
    if (ok) {
      setNotice({ tone: 'ok', text: 'Настройки сохранены' });
      await reloadTransport();
      // Если вкладку только что включили — сразу устанавливаем соединение WebRCON.
      if (enabled && !connection.connected) await connect();
    }
  };

  const clearPassword = async () => {
    if (typeof window !== 'undefined' && !window.confirm('Удалить сохранённый вручную пароль RCON для этого сервера?')) return;
    setBusy('clear-pass');
    setNotice(null);
    try {
      const updated = await api.updateSettings(serverId, { rconPassword: '' });
      onUpdated(updated);
      onChanged();
      setNotice({ tone: 'ok', text: 'Сохранённый пароль RCON удалён — используется автоопределение' });
    } catch (e) {
      setNotice({ tone: 'err', text: errMsg(e, 'Не удалось удалить пароль') });
    } finally {
      setBusy(null);
    }
  };

  const runTest = async () => {
    setTestResult(null);
    // Сначала сохраняем форму (если есть изменения), чтобы проверка шла по актуальным параметрам.
    if (!(await save('test', true))) return;
    setBusy('test');
    setNotice(null);
    try {
      const res = await api.testRcon(serverId);
      setTestResult(res);
      setNotice({
        tone: 'ok',
        text: `RCON доступен: ${res.host}:${res.port} · ${res.sourceLabel || res.source} · ответ ${res.latencyMs} мс`,
      });
      await reloadTransport();
      onChanged();
    } catch (e) {
      setNotice({ tone: 'err', text: errMsg(e, 'Не удалось подключиться к RCON') });
    } finally {
      setBusy(null);
    }
  };

  const connect = async () => {
    setBusy('connect');
    setNotice(null);
    try {
      const res = await api.connectRcon(serverId);
      onConnection(res.connection);
      if (res.transport) onTransport(res.transport);
      if (!res.available) {
        setNotice({ tone: 'err', text: res.reason || 'RCON недоступен' });
      } else {
        setNotice({ tone: 'ok', text: 'Подключение к RCON установлено — консоль и чат обновляются в реальном времени' });
      }
    } catch (e) {
      setNotice({ tone: 'err', text: errMsg(e, 'Не удалось подключиться к RCON') });
    } finally {
      setBusy(null);
    }
  };

  const disconnect = async () => {
    setBusy('disconnect');
    setNotice(null);
    try {
      const conn = await api.disconnectRcon(serverId);
      onConnection(conn);
      setNotice({ tone: 'ok', text: 'Соединение RCON закрыто' });
    } catch (e) {
      setNotice({ tone: 'err', text: errMsg(e, 'Не удалось отключиться') });
    } finally {
      setBusy(null);
    }
  };

  const t = transport;

  return (
    <div className="space-y-4">
      {!settings.enabled ? (
        <div className="rounded-md border border-amber-700/40 bg-amber-950/30 px-3 py-2 text-xs text-amber-300">
          Rust Admin выключен для этого сервера: консоль, игроки, чат, баны, задачи и Oxide недоступны до включения.
          Включите его ниже и сохраните настройки.
        </div>
      ) : null}

      <div className="grid grid-cols-1 xl:grid-cols-2 gap-4">
        <Card>
          <CardTitle>
            <span className="flex items-center gap-2">
              <Settings className="h-4 w-4" /> Включение и доступ
            </span>
          </CardTitle>
          <label className="flex items-start gap-2.5 cursor-pointer select-none mb-3">
            <input
              type="checkbox"
              className="mt-0.5 accent-current"
              checked={enabled}
              onChange={(e) => setEnabled(e.target.checked)}
            />
            <span>
              <span className="block text-sm font-medium">Rust Admin включён для этого сервера</span>
              <span className="block text-xs text-muted-foreground mt-0.5">
                Пока флажок снят, вкладка не отправляет команды на сервер и не открывает WebRCON. Включение требует права
                на изменение сервера (server.write / console.write / admin.write).
              </span>
            </span>
          </label>
          <div className="flex flex-wrap gap-2">
            <Button size="sm" disabled={busy != null} onClick={() => void submit()}>
              {busy === 'save' ? <Spinner /> : <Save className="h-3.5 w-3.5" />} Сохранить настройки
            </Button>
            <Button size="sm" variant="outline" disabled={busy != null} onClick={() => void runTest()}>
              {busy === 'test' ? <Spinner /> : <ShieldCheck className="h-3.5 w-3.5" />} Проверить RCON
            </Button>
            {connection.connected || connection.connecting ? (
              <Button size="sm" variant="outline" disabled={busy != null} onClick={() => void disconnect()}>
                {busy === 'disconnect' ? <Spinner /> : null} Отключиться
              </Button>
            ) : (
              <Button size="sm" variant="outline" disabled={busy != null || !settings.enabled} onClick={() => void connect()}>
                {busy === 'connect' ? <Spinner /> : <PlugZap className="h-3.5 w-3.5" />} Подключиться
              </Button>
            )}
          </div>
          <p className="mt-2 text-[11px] text-muted-foreground">
            «Проверить RCON» отправляет безвредную команду <span className="font-mono">serverinfo</span> на отдельном
            соединении, а затем оставляет постоянное подключение для консоли и чата. Результат проверки записывается в
            журнал.
          </p>
          {notice ? (
            <div
              className={`mt-3 rounded-md border px-3 py-2 text-xs ${
                notice.tone === 'ok'
                  ? 'border-emerald-700/40 bg-emerald-950/30 text-emerald-300'
                  : 'border-red-700/40 bg-red-950/30 text-red-300'
              }`}
            >
              {notice.text}
            </div>
          ) : null}
          {testResult ? (
            <div className="mt-3 rounded-md border border-border bg-black/20 px-3 py-2 text-xs space-y-1">
              <div className="flex flex-wrap items-center gap-2">
                <Badge tone="green">RCON OK</Badge>
                <span className="font-mono">
                  {testResult.host}:{testResult.port}
                </span>
                <Badge tone="blue">{testResult.sourceLabel || testResult.source}</Badge>
                <span className="text-muted-foreground">ответ {testResult.latencyMs} мс</span>
              </div>
              {testResult.output ? <div className="font-mono text-[11px] text-muted-foreground break-words">{testResult.output}</div> : null}
            </div>
          ) : null}
        </Card>

        <Card>
          <div className="flex flex-wrap items-center justify-between gap-2 mb-3">
            <CardTitle>
              <span className="flex items-center gap-2 mb-0">
                <Activity className="h-4 w-4" /> Параметры подключения
              </span>
            </CardTitle>
            <Button size="xs" variant="outline" disabled={transportLoading} onClick={() => void reloadTransport()}>
              {transportLoading ? <Spinner className="h-3 w-3" /> : <RefreshCw className="h-3 w-3" />} Определить заново
            </Button>
          </div>

          <div className="mb-4 rounded-md border border-border p-3 space-y-1.5 text-xs">
            <div className="flex flex-wrap items-center gap-2">
              <Badge tone={t?.available ? 'green' : t ? 'amber' : 'zinc'}>
                {t ? (t.available ? 'WebRCON доступен' : 'WebRCON недоступен') : 'Проверка…'}
              </Badge>
              <Badge tone={connection.connected ? 'green' : connection.connecting ? 'amber' : 'zinc'}>
                {connection.connected ? 'Подключён' : connection.connecting ? 'Подключение…' : 'Отключён'}
              </Badge>
              {t?.sourceLabel ? <Badge tone="blue">источник: {t.sourceLabel}</Badge> : null}
            </div>
            {t?.available ? (
              <>
                <div>
                  Адрес: <span className="font-mono">{t.host}:{t.port}</span>
                  {t.portSourceLabel ? (
                    <span className="text-muted-foreground"> · порт: {t.portSourceLabel}</span>
                  ) : null}
                </div>
                {t.cfgPath ? (
                  <div className="text-muted-foreground">
                    Конфиг: <span className="font-mono break-all">{t.cfgPath}</span>
                  </div>
                ) : null}
              </>
            ) : t?.reason ? (
              <div className="text-amber-300">{t.reason}</div>
            ) : null}
            {connection.lastError ? (
              <div className="text-red-300 break-words">Последняя ошибка соединения: {connection.lastError}</div>
            ) : null}
          </div>

          <div className="space-y-2">
            <div>
              <label className="block text-xs font-medium text-muted-foreground mb-1" htmlFor="rust-rcon-host">
                Адрес RCON (необязательно)
              </label>
              <Input
                id="rust-rcon-host"
                value={host}
                onChange={(e) => setHost(e.target.value)}
                placeholder="Пусто — основной IP сервера из панели"
                className="font-mono"
                maxLength={253}
                spellCheck={false}
                autoComplete="off"
              />
            </div>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
              <div>
                <label className="block text-xs font-medium text-muted-foreground mb-1" htmlFor="rust-rcon-port">
                  Порт RCON (необязательно)
                </label>
                <Input
                  id="rust-rcon-port"
                  value={port}
                  onChange={(e) => setPort(e.target.value)}
                  placeholder="Пусто — автоопределение (28016)"
                  inputMode="numeric"
                  className="font-mono"
                  maxLength={5}
                  spellCheck={false}
                  autoComplete="off"
                />
              </div>
              <div>
                <label className="block text-xs font-medium text-muted-foreground mb-1" htmlFor="rust-rcon-pass">
                  <KeyRound className="inline h-3 w-3 mr-1" />
                  Пароль RCON {settings.rconConfigured ? <Badge tone="green">сохранён</Badge> : <Badge tone="zinc">не задан</Badge>}
                </label>
                <Input
                  id="rust-rcon-pass"
                  type="password"
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                  placeholder={settings.rconConfigured ? 'Оставьте пустым, чтобы не менять' : 'Пусто — из server.cfg / +rcon.password'}
                  className="font-mono"
                  maxLength={128}
                  spellCheck={false}
                  autoComplete="new-password"
                />
              </div>
            </div>
            {settings.rconConfigured ? (
              <Button size="xs" variant="ghost" disabled={busy != null} onClick={() => void clearPassword()}>
                {busy === 'clear-pass' ? <Spinner className="h-3 w-3" /> : null} Удалить сохранённый пароль
              </Button>
            ) : null}
          </div>

          <p className="mt-3 text-[11px] text-muted-foreground">
            Пароль RCON хранится на сервере панели только для записи и никогда не возвращается в ответах API — вкладка
            знает лишь, задан ли он. Ручные значения имеют приоритет над автоопределением. Источники автоопределения:
            команда запуска (<span className="font-mono">+rcon.port</span>, <span className="font-mono">+rcon.password</span>,{' '}
            <span className="font-mono">+rcon.web true</span>, <span className="font-mono">+server.identity</span>),
            переменные окружения (<span className="font-mono">RCON_PORT</span>, <span className="font-mono">RCON_PASS</span> /{' '}
            <span className="font-mono">RCON_PASSWORD</span>) и конфиг сервера{' '}
            <span className="font-mono">server/&lt;identity&gt;/cfg/server.cfg</span> / <span className="font-mono">rustserver.cfg</span>.
          </p>
        </Card>
      </div>
    </div>
  );
}
