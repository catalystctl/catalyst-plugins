/**
 * Rust Admin — журнал действий администраторов с фильтрами, постраничным
 * выводом и экспортом в CSV.
 */
import { useCallback, useEffect, useMemo, useState } from 'react';
import { ChevronLeft, ChevronRight, Download, Filter, RefreshCw, ScrollText, X } from 'lucide-react';
import * as api from '../api';
import type { RustActionFilters, RustAuditPage } from '../api';
import { Badge, Button, Card, CardTitle, Input, Select, SelectItem, Spinner } from '../ui';
import { actionLabel, AUDIT_ACTIONS, errMsg, formatDateTime } from '../format';

const PAGE_SIZES = [20, 50, 100];
const EMPTY_PAGE: RustAuditPage = { actions: [], total: 0, page: 1, pageSize: 20, users: [] };

interface Draft {
  user: string;
  action: string;
  search: string;
  from: string;
  to: string;
  pageSize: number;
}

const EMPTY_DRAFT: Draft = { user: '', action: '', search: '', from: '', to: '', pageSize: 20 };

export function AuditPanel({ serverId, refreshKey }: { serverId: string; refreshKey: number }) {
  const [draft, setDraft] = useState<Draft>(EMPTY_DRAFT);
  const [applied, setApplied] = useState<Draft>(EMPTY_DRAFT);
  const [page, setPage] = useState(1);
  const [data, setData] = useState<RustAuditPage>(EMPTY_PAGE);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [tick, setTick] = useState(0);

  useEffect(() => {
    setDraft(EMPTY_DRAFT);
    setApplied(EMPTY_DRAFT);
    setPage(1);
    setData(EMPTY_PAGE);
  }, [serverId]);

  const filters: RustActionFilters = useMemo(
    () => ({
      user: applied.user || undefined,
      action: applied.action || undefined,
      search: applied.search.trim() || undefined,
      from: applied.from || undefined,
      to: applied.to || undefined,
      page,
      pageSize: applied.pageSize,
    }),
    [applied, page],
  );

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const res = await api.fetchActions(serverId, filters);
      setData(res);
      // Если после удаления/фильтрации страница оказалась за пределами — вернуться на последнюю.
      const totalPages = Math.max(1, Math.ceil(res.total / res.pageSize));
      if (res.page > totalPages) setPage(totalPages);
    } catch (e) {
      setError(errMsg(e, 'Не удалось загрузить журнал действий'));
    } finally {
      setLoading(false);
    }
  }, [serverId, filters]);

  useEffect(() => {
    void load();
  }, [load, refreshKey, tick]);

  const totalPages = Math.max(1, Math.ceil(data.total / Math.max(1, data.pageSize)));
  const hasFilters = Boolean(applied.user || applied.action || applied.search || applied.from || applied.to);

  const apply = () => {
    const clean = (v: string) => (v === '__all__' ? '' : v);
    setPage(1);
    setApplied({ ...draft, user: clean(draft.user), action: clean(draft.action), search: draft.search.trim() });
  };

  const reset = () => {
    setDraft(EMPTY_DRAFT);
    setApplied(EMPTY_DRAFT);
    setPage(1);
  };

  const csvHref = api.auditCsvUrl(serverId, {
    user: applied.user || undefined,
    action: applied.action || undefined,
    search: applied.search.trim() || undefined,
    from: applied.from || undefined,
    to: applied.to || undefined,
  });

  return (
    <div className="space-y-4">
      <Card>
        <div className="flex flex-wrap items-center justify-between gap-2 mb-3">
          <CardTitle>
            <span className="flex items-center gap-2 mb-0">
              <Filter className="h-4 w-4" /> Фильтры журнала
            </span>
          </CardTitle>
          <div className="flex flex-wrap gap-2">
            <Button size="sm" variant="outline" disabled={loading} onClick={() => setTick((t) => t + 1)}>
              <RefreshCw className="h-3.5 w-3.5" /> Обновить
            </Button>
            <a
              href={csvHref}
              download
              className="inline-flex items-center justify-center gap-1.5 whitespace-nowrap rounded-md border border-border bg-transparent h-7 px-2.5 text-xs font-medium shadow-sm transition-colors hover:bg-accent hover:text-accent-foreground"
              title="Скачать отфильтрованный журнал в CSV (Excel)"
            >
              <Download className="h-3.5 w-3.5" /> Экспорт CSV
            </a>
          </div>
        </div>

        <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-[1fr_1fr_1fr_150px_150px_120px] gap-2 mb-3">
          <Select value={draft.user} onValueChange={(v) => setDraft((d) => ({ ...d, user: v }))} placeholder="Все администраторы">
            <SelectItem value="__all__">Все администраторы</SelectItem>
            {data.users.map((u) => (
              <SelectItem key={u.id} value={u.id}>
                {u.name || u.id}
              </SelectItem>
            ))}
          </Select>
          <Select value={draft.action} onValueChange={(v) => setDraft((d) => ({ ...d, action: v }))} placeholder="Все действия">
            <SelectItem value="__all__">Все действия</SelectItem>
            {AUDIT_ACTIONS.map((a) => (
              <SelectItem key={a} value={a}>
                {actionLabel(a)} ({a})
              </SelectItem>
            ))}
          </Select>
          <Input
            placeholder="Поиск по команде, цели, деталям…"
            value={draft.search}
            onChange={(e) => setDraft((d) => ({ ...d, search: e.target.value }))}
            onKeyDown={(e) => {
              if (e.key === 'Enter') apply();
            }}
          />
          <Input
            type="date"
            value={draft.from}
            onChange={(e) => setDraft((d) => ({ ...d, from: e.target.value }))}
            aria-label="Дата с"
            title="Дата с (включительно)"
          />
          <Input
            type="date"
            value={draft.to}
            onChange={(e) => setDraft((d) => ({ ...d, to: e.target.value }))}
            aria-label="Дата по"
            title="Дата по (включительно)"
          />
          <Select
            value={String(draft.pageSize)}
            onValueChange={(v) => setDraft((d) => ({ ...d, pageSize: Number(v) || 20 }))}
            placeholder="На странице"
          >
            {PAGE_SIZES.map((n) => (
              <SelectItem key={n} value={String(n)}>
                По {n}
              </SelectItem>
            ))}
          </Select>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <Button size="sm" disabled={loading} onClick={apply}>
            Применить фильтры
          </Button>
          <Button size="sm" variant="ghost" disabled={loading} onClick={reset}>
            <X className="h-3.5 w-3.5" /> Сбросить
          </Button>
          <span className="text-xs text-muted-foreground">
            Найдено записей: <span className="font-mono">{data.total}</span>
            {hasFilters ? ' (с учётом фильтров)' : ''}
          </span>
        </div>
      </Card>

      <Card>
        <div className="flex flex-wrap items-center justify-between gap-2 mb-3">
          <CardTitle>
            <span className="flex items-center gap-2 mb-0">
              <ScrollText className="h-4 w-4" /> Журнал действий
              {loading ? <Spinner className="h-3.5 w-3.5 text-muted-foreground" /> : null}
            </span>
          </CardTitle>
          <div className="flex items-center gap-2 text-xs">
            <Button size="xs" variant="outline" disabled={loading || page <= 1} onClick={() => setPage((p) => Math.max(1, p - 1))}>
              <ChevronLeft className="h-3 w-3" /> Назад
            </Button>
            <span className="text-muted-foreground">
              Стр. <span className="font-mono">{Math.min(page, totalPages)}</span> из{' '}
              <span className="font-mono">{totalPages}</span>
            </span>
            <Button
              size="xs"
              variant="outline"
              disabled={loading || page >= totalPages}
              onClick={() => setPage((p) => Math.min(totalPages, p + 1))}
            >
              Вперёд <ChevronRight className="h-3 w-3" />
            </Button>
          </div>
        </div>

        {error ? (
          <div className="mb-3 rounded-md border border-red-700/40 bg-red-950/30 px-3 py-2 text-xs text-red-300">{error}</div>
        ) : null}

        {!loading && data.actions.length === 0 && !error ? (
          <p className="text-sm text-muted-foreground">
            {hasFilters
              ? 'По выбранным фильтрам записей нет. Попробуйте сбросить фильтры или изменить период.'
              : 'Журнал пока пуст: действия администраторов (команды, кики, баны, настройки, задачи) появятся здесь.'}
          </p>
        ) : null}

        {data.actions.length > 0 ? (
          <div className="overflow-x-auto rounded-md border border-border">
            <table className="w-full text-sm">
              <thead>
                <tr className="text-left text-xs uppercase tracking-wide text-muted-foreground">
                  <th className="px-3 py-2 whitespace-nowrap">Время</th>
                  <th className="px-3 py-2">Администратор</th>
                  <th className="px-3 py-2">Действие</th>
                  <th className="px-3 py-2">Команда</th>
                  <th className="px-3 py-2 hidden lg:table-cell">Цель</th>
                  <th className="px-3 py-2 hidden xl:table-cell">Детали</th>
                </tr>
              </thead>
              <tbody>
                {data.actions.map((a, i) => (
                  <tr key={a.id ?? a._id ?? `${a.createdAt ?? ''}-${i}`} className="border-t border-border align-top">
                    <td className="px-3 py-2 whitespace-nowrap font-mono text-[11px] text-muted-foreground">
                      {formatDateTime(a.createdAt)}
                    </td>
                    <td className="px-3 py-2 text-xs">
                      {a.createdByName || a.createdBy || <span className="text-muted-foreground">система</span>}
                    </td>
                    <td className="px-3 py-2">
                      <Badge tone={actionTone(a.action)} title={a.action}>
                        {actionLabel(a.action)}
                      </Badge>
                    </td>
                    <td className="px-3 py-2 font-mono text-[12px] break-all max-w-[420px]">{a.command || '—'}</td>
                    <td className="px-3 py-2 hidden lg:table-cell font-mono text-[11px] break-all max-w-[220px]">
                      {a.target || '—'}
                    </td>
                    <td className="px-3 py-2 hidden xl:table-cell text-xs text-muted-foreground break-words max-w-[320px]">
                      {a.detail || '—'}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        ) : null}

        <p className="mt-2 text-[11px] text-muted-foreground">
          Журнал хранит последние действия администраторов (до 1000 записей на сервер). Экспорт CSV учитывает выбранные
          фильтры и открывается в Excel; время указано в локальном формате.
        </p>
      </Card>
    </div>
  );
}

function actionTone(action: string): 'zinc' | 'green' | 'red' | 'amber' | 'blue' | 'purple' {
  if (['kick', 'ban', 'tempban', 'restart', 'unban'].includes(action)) return 'red';
  if (['mute', 'unmute', 'settings', 'task-delete', 'oxide_unload'].includes(action)) return 'amber';
  if (action.startsWith('oxide')) return 'purple';
  if (['save', 'writecfg', 'say', 'time', 'weather', 'cvar'].includes(action)) return 'green';
  if (['task-create', 'task-update', 'task-run', 'command', 'refresh-players', 'rcon-test'].includes(action)) return 'blue';
  return 'zinc';
}
