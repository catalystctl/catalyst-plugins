/**
 * Rust Admin — баны сервера: список из `banlistex`, выдача бана
 * (бессрочного или на срок в днях) и разбан по SteamID.
 */
import { useEffect, useState } from 'react';
import { Ban, RefreshCw, ShieldAlert } from 'lucide-react';
import * as api from '../api';
import type { RustBan } from '../api';
import { Badge, Button, Card, CardTitle, Input, Spinner } from '../ui';
import { errMsg, formatDateTime } from '../format';

interface Notice {
  tone: 'ok' | 'err';
  text: string;
}

const STEAM_ID_RE = /^\d{17}$/;

export function BansPanel({
  serverId,
  refreshKey,
  onChanged,
}: {
  serverId: string;
  refreshKey: number;
  onChanged: () => void;
}) {
  const [bans, setBans] = useState<RustBan[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [tick, setTick] = useState(0);
  const [busy, setBusy] = useState<string | null>(null);
  const [notice, setNotice] = useState<Notice | null>(null);

  const [steamId, setSteamId] = useState('');
  const [name, setName] = useState('');
  const [reason, setReason] = useState('');
  const [days, setDays] = useState('');
  const [unbanId, setUnbanId] = useState('');

  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    api
      .fetchBans(serverId)
      .then((list) => {
        if (cancelled) return;
        setBans(list);
        setError(null);
      })
      .catch((e) => {
        if (!cancelled) setError(errMsg(e, 'Не удалось получить список банов'));
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [serverId, refreshKey, tick]);

  useEffect(() => {
    setBans([]);
    setNotice(null);
    setError(null);
  }, [serverId]);

  const submitBan = async () => {
    const id = steamId.trim();
    if (!STEAM_ID_RE.test(id)) {
      setNotice({ tone: 'err', text: 'SteamID должен состоять из 17 цифр (например, 76561198011112222)' });
      return;
    }
    let durationDays: number | undefined;
    if (days.trim() !== '') {
      const n = Number(days.trim());
      if (!Number.isInteger(n) || n < 1 || n > 3650) {
        setNotice({ tone: 'err', text: 'Срок бана должен быть целым числом от 1 до 3650 дней (пусто — бессрочно)' });
        return;
      }
      durationDays = n;
    }
    setBusy('ban');
    setNotice(null);
    try {
      const payload: api.RustBanPayload = {
        steamId: id,
        name: name.trim() || undefined,
        reason: reason.trim() || undefined,
        days: durationDays,
      };
      const res = durationDays ? await api.tempbanPlayer(serverId, { ...payload, days: durationDays }) : await api.banPlayer(serverId, payload);
      const out = res.output.split(/\r?\n/).map((l) => l.trim()).filter(Boolean)[0];
      setNotice({
        tone: 'ok',
        text: `Бан выдан: ${res.sent}${out ? ` → ${out.slice(0, 200)}` : ''}`,
      });
      setSteamId('');
      setReason('');
      setDays('');
      setTick((t) => t + 1);
      onChanged();
    } catch (e) {
      setNotice({ tone: 'err', text: errMsg(e, 'Не удалось выдать бан') });
    } finally {
      setBusy(null);
    }
  };

  const unban = async (rawId: string) => {
    const id = rawId.trim();
    if (!STEAM_ID_RE.test(id)) {
      setNotice({ tone: 'err', text: 'SteamID должен состоять из 17 цифр' });
      return;
    }
    setBusy(`unban-${id}`);
    setNotice(null);
    try {
      await api.unbanPlayer(serverId, id);
      setNotice({ tone: 'ok', text: `Игрок ${id} разбанен (unban + server.writecfg)` });
      setUnbanId('');
      setTick((t) => t + 1);
      onChanged();
    } catch (e) {
      setNotice({ tone: 'err', text: errMsg(e, 'Не удалось разбанить игрока') });
    } finally {
      setBusy(null);
    }
  };

  return (
    <div className="space-y-4">
      <Card>
        <CardTitle>
          <span className="flex items-center gap-2">
            <ShieldAlert className="h-4 w-4" /> Забанить игрока
          </span>
        </CardTitle>
        <div className="grid grid-cols-1 md:grid-cols-[1fr_1fr_1fr_150px_auto] gap-2 mb-3">
          <Input
            placeholder="SteamID (17 цифр)"
            value={steamId}
            onChange={(e) => setSteamId(e.target.value)}
            className="font-mono"
            inputMode="numeric"
            maxLength={17}
            spellCheck={false}
            autoComplete="off"
          />
          <Input placeholder="Имя игрока (необязательно)" value={name} onChange={(e) => setName(e.target.value)} maxLength={64} />
          <Input placeholder="Причина (необязательно)" value={reason} onChange={(e) => setReason(e.target.value)} maxLength={128} />
          <Input
            placeholder="Дней (пусто = навсегда)"
            value={days}
            onChange={(e) => setDays(e.target.value)}
            inputMode="numeric"
          />
          <Button size="sm" variant="danger" disabled={busy != null || !steamId.trim()} onClick={() => void submitBan()}>
            {busy === 'ban' ? <Spinner /> : <Ban className="h-3.5 w-3.5" />} Забанить
          </Button>
        </div>
        <p className="text-[11px] text-muted-foreground">
          Выполняется <span className="font-mono">banid &lt;SteamID&gt; &quot;имя&quot; &quot;причина&quot;</span> (для
          срочного бана добавляется срок в днях), затем кик игрока и{' '}
          <span className="font-mono">server.writecfg</span>, чтобы бан сохранился после перезапуска.
        </p>
      </Card>

      <Card>
        <div className="flex flex-wrap items-center justify-between gap-2 mb-3">
          <CardTitle>
            <span className="flex items-center gap-2 mb-0">
              <Ban className="h-4 w-4" /> Активные баны ({bans.length})
              {loading ? <Spinner className="h-3.5 w-3.5 text-muted-foreground" /> : null}
            </span>
          </CardTitle>
          <div className="flex flex-wrap gap-2">
            <Input
              placeholder="Разбанить по SteamID…"
              value={unbanId}
              onChange={(e) => setUnbanId(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter') void unban(unbanId);
              }}
              className="w-56 font-mono"
              maxLength={17}
              spellCheck={false}
              autoComplete="off"
            />
            <Button size="sm" variant="outline" disabled={busy != null || !unbanId.trim()} onClick={() => void unban(unbanId)}>
              {busy && busy.startsWith('unban-') ? <Spinner /> : null} Разбанить
            </Button>
            <Button size="sm" variant="outline" disabled={loading} onClick={() => setTick((t) => t + 1)}>
              <RefreshCw className="h-3.5 w-3.5" /> Обновить
            </Button>
          </div>
        </div>

        {error ? (
          <div className="mb-3 rounded-md border border-amber-700/40 bg-amber-950/30 px-3 py-2 text-xs text-amber-300">
            Не удалось получить список банов: {error}
          </div>
        ) : null}

        {loading && bans.length === 0 ? (
          <p className="text-sm text-muted-foreground">Загрузка списка банов…</p>
        ) : bans.length === 0 ? (
          <p className="text-sm text-muted-foreground">
            {error ? 'Список банов недоступен.' : 'Забаненных игроков нет — команда banlistex вернула пустой список.'}
          </p>
        ) : (
          <div className="max-h-[420px] overflow-y-auto rounded-md border border-border">
            <table className="w-full text-sm">
              <thead>
                <tr className="text-left text-xs uppercase tracking-wide text-muted-foreground">
                  <th className="px-3 py-2">Игрок</th>
                  <th className="px-3 py-2 hidden md:table-cell">Причина</th>
                  <th className="px-3 py-2">Срок</th>
                  <th className="px-3 py-2 text-right">Действия</th>
                </tr>
              </thead>
              <tbody>
                {bans.map((b) => (
                  <tr key={`${b.steamId}-${b.expiresAt ?? 'perm'}`} className="border-t border-border">
                    <td className="px-3 py-2">
                      <div className="font-medium">{b.name || '—'}</div>
                      <div className="font-mono text-[11px] text-muted-foreground">{b.steamId}</div>
                    </td>
                    <td className="px-3 py-2 hidden md:table-cell text-xs text-muted-foreground">{b.reason || '—'}</td>
                    <td className="px-3 py-2 text-xs">
                      {b.permanent ? (
                        <Badge tone="red">бессрочно</Badge>
                      ) : (
                        <span className="text-muted-foreground">до {formatDateTime(b.expiresAt)}</span>
                      )}
                    </td>
                    <td className="px-3 py-2 text-right">
                      <Button size="xs" variant="outline" disabled={busy != null} onClick={() => void unban(b.steamId)}>
                        {busy === `unban-${b.steamId}` ? <Spinner className="h-3 w-3" /> : null} Разбанить
                      </Button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}

        {notice ? (
          <p className={`mt-3 text-xs ${notice.tone === 'ok' ? 'text-emerald-300' : 'text-red-300'}`}>{notice.text}</p>
        ) : null}
        <p className="mt-2 text-[11px] text-muted-foreground">
          Список читается командой <span className="font-mono">banlistex</span>. Разбан работает для любого бана на
          сервере, в том числе выданного вне панели: <span className="font-mono">unban &lt;SteamID&gt;</span> +{' '}
          <span className="font-mono">server.writecfg</span>.
        </p>
      </Card>
    </div>
  );
}
