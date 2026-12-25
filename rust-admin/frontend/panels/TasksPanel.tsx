/**
 * Rust Admin — задачи по расписанию: cron-выражение + действие
 * (сообщение в чат, сохранение, запись конфига, перезапуск, перезагрузка Oxide).
 */
import { useCallback, useEffect, useRef, useState } from 'react';
import { ListChecks, Pencil, Play, Plus, RefreshCw, Trash2 } from 'lucide-react';
import * as api from '../api';
import type { RustTask, RustTaskAction, RustTaskInput } from '../api';
import { Badge, Button, Card, CardTitle, Input, Select, SelectItem, Spinner } from '../ui';
import { errMsg, formatDateTime, timeAgo } from '../format';

export const TASK_ACTION_LABELS: Record<string, string> = {
  say: 'Сообщение в чат (say)',
  save: 'Сохранить мир (server.save)',
  writecfg: 'Записать конфиг (server.writecfg)',
  restart: 'Перезапуск сервера (restart)',
  oxide_reload: 'Перезагрузить плагины Oxide (oxide.reload *)',
};

const TASK_ACTIONS: RustTaskAction[] = ['say', 'save', 'writecfg', 'restart', 'oxide_reload'];

interface Notice {
  tone: 'ok' | 'err';
  text: string;
}

interface TaskForm {
  name: string;
  cron: string;
  action: RustTaskAction;
  message: string;
  seconds: string;
  enabled: boolean;
}

const EMPTY_FORM: TaskForm = {
  name: '',
  cron: '*/5 * * * *',
  action: 'say',
  message: '',
  seconds: '10',
  enabled: true,
};

const CRON_EXAMPLES: Array<{ cron: string; label: string }> = [
  { cron: '*/5 * * * *', label: 'каждые 5 минут' },
  { cron: '0 * * * *', label: 'каждый час' },
  { cron: '0 4 * * *', label: 'ежедневно в 04:00' },
  { cron: '0 */6 * * *', label: 'каждые 6 часов' },
];

export function TasksPanel({
  serverId,
  refreshKey,
  onChanged,
}: {
  serverId: string;
  refreshKey: number;
  onChanged: () => void;
}) {
  const [tasks, setTasks] = useState<RustTask[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [notice, setNotice] = useState<Notice | null>(null);
  const [form, setForm] = useState<TaskForm>(EMPTY_FORM);
  const [editingId, setEditingId] = useState<string | null>(null);
  const formRef = useRef<HTMLDivElement>(null);

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      setTasks(await api.fetchTasks(serverId));
    } catch (e) {
      setError(errMsg(e, 'Не удалось загрузить задачи'));
    } finally {
      setLoading(false);
    }
  }, [serverId]);

  useEffect(() => {
    void load();
  }, [load, refreshKey]);

  useEffect(() => {
    setTasks([]);
    setEditingId(null);
    setForm(EMPTY_FORM);
    setNotice(null);
  }, [serverId]);

  const patchForm = (patch: Partial<TaskForm>) => setForm((f) => ({ ...f, ...patch }));

  const resetForm = () => {
    setForm(EMPTY_FORM);
    setEditingId(null);
  };

  const startEdit = (t: RustTask) => {
    setEditingId(t.id);
    setForm({
      name: t.name,
      cron: t.cron,
      action: (TASK_ACTIONS.includes(t.action) ? t.action : 'say') as RustTaskAction,
      message: t.message ?? '',
      seconds: t.seconds != null ? String(t.seconds) : '10',
      enabled: t.enabled,
    });
    setNotice(null);
    try {
      formRef.current?.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
    } catch {
      /* older browsers */
    }
  };

  const submit = async () => {
    const name = form.name.trim();
    if (!name) {
      setNotice({ tone: 'err', text: 'Укажите название задачи' });
      return;
    }
    const cron = form.cron.trim();
    if (!cron) {
      setNotice({ tone: 'err', text: 'Укажите cron-выражение, например */5 * * * *' });
      return;
    }
    const input: RustTaskInput = { name, cron, action: form.action, enabled: form.enabled };
    if (form.action === 'say') {
      const message = form.message.trim();
      if (!message) {
        setNotice({ tone: 'err', text: 'Укажите текст сообщения для отправки в чат' });
        return;
      }
      input.message = message;
    }
    if (form.action === 'restart') {
      const s = Number(form.seconds.trim().replace(',', '.'));
      if (!Number.isFinite(s) || s < 0 || s > 3600) {
        setNotice({ tone: 'err', text: 'Задержка перезапуска должна быть числом от 0 до 3600 секунд' });
        return;
      }
      input.seconds = Math.floor(s);
    }
    setBusy('save');
    setNotice(null);
    try {
      if (editingId) {
        await api.updateTask(serverId, editingId, input);
        setNotice({ tone: 'ok', text: `Задача «${name}» обновлена` });
      } else {
        await api.createTask(serverId, input);
        setNotice({ tone: 'ok', text: `Задача «${name}» создана` });
      }
      resetForm();
      await load();
      onChanged();
    } catch (e) {
      setNotice({ tone: 'err', text: errMsg(e, 'Не удалось сохранить задачу') });
    } finally {
      setBusy(null);
    }
  };

  const toggle = async (t: RustTask) => {
    setBusy(`toggle-${t.id}`);
    setNotice(null);
    try {
      await api.updateTask(serverId, t.id, { enabled: !t.enabled });
      await load();
      onChanged();
    } catch (e) {
      setNotice({ tone: 'err', text: errMsg(e, 'Не удалось изменить задачу') });
    } finally {
      setBusy(null);
    }
  };

  const remove = async (t: RustTask) => {
    if (typeof window !== 'undefined' && !window.confirm(`Удалить задачу «${t.name}»?`)) return;
    setBusy(`delete-${t.id}`);
    setNotice(null);
    try {
      await api.deleteTask(serverId, t.id);
      setNotice({ tone: 'ok', text: `Задача «${t.name}» удалена` });
      if (editingId === t.id) resetForm();
      await load();
      onChanged();
    } catch (e) {
      setNotice({ tone: 'err', text: errMsg(e, 'Не удалось удалить задачу') });
    } finally {
      setBusy(null);
    }
  };

  const runNow = async (t: RustTask) => {
    setBusy(`run-${t.id}`);
    setNotice(null);
    try {
      const res = await api.runTask(serverId, t.id);
      setNotice({ tone: 'ok', text: `Задача «${t.name}» выполнена: ${res.summary || res.sent}` });
      await load();
      onChanged();
    } catch (e) {
      setNotice({ tone: 'err', text: errMsg(e, 'Не удалось выполнить задачу') });
      await load().catch(() => undefined);
    } finally {
      setBusy(null);
    }
  };

  return (
    <div className="space-y-4">
      <div ref={formRef}>
        <Card>
          <CardTitle>
            <span className="flex items-center gap-2">
              {editingId ? <Pencil className="h-4 w-4" /> : <Plus className="h-4 w-4" />}
              {editingId ? 'Изменение задачи' : 'Новая задача по расписанию'}
            </span>
          </CardTitle>
          <div className="grid grid-cols-1 lg:grid-cols-3 gap-2 mb-2">
            <Input
              placeholder="Название, например: Анонс перезапуска"
              value={form.name}
              onChange={(e) => patchForm({ name: e.target.value })}
              maxLength={64}
            />
            <Input
              placeholder="Cron-выражение, например */5 * * * *"
              value={form.cron}
              onChange={(e) => patchForm({ cron: e.target.value })}
              className="font-mono"
              maxLength={100}
              spellCheck={false}
              autoComplete="off"
            />
            <Select
              value={form.action}
              onValueChange={(v) => patchForm({ action: (TASK_ACTIONS.includes(v as RustTaskAction) ? v : 'say') as RustTaskAction })}
              placeholder="Действие"
            >
              {TASK_ACTIONS.map((a) => (
                <SelectItem key={a} value={a}>
                  {TASK_ACTION_LABELS[a]}
                </SelectItem>
              ))}
            </Select>
          </div>
          <div className="grid grid-cols-1 lg:grid-cols-3 gap-2 mb-2">
            {form.action === 'say' ? (
              <Input
                placeholder="Текст сообщения в чат (say)"
                value={form.message}
                onChange={(e) => patchForm({ message: e.target.value })}
                maxLength={256}
                className="lg:col-span-2"
              />
            ) : null}
            {form.action === 'restart' ? (
              <Input
                placeholder="Через сколько секунд перезапустить (0–3600)"
                value={form.seconds}
                onChange={(e) => patchForm({ seconds: e.target.value })}
                inputMode="numeric"
                className="font-mono lg:col-span-2"
              />
            ) : null}
            <label className="flex items-center gap-2 text-sm cursor-pointer select-none lg:col-span-1">
              <input
                type="checkbox"
                className="accent-current"
                checked={form.enabled}
                onChange={(e) => patchForm({ enabled: e.target.checked })}
              />
              Задача включена
            </label>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <Button size="sm" disabled={busy != null} onClick={() => void submit()}>
              {busy === 'save' ? <Spinner /> : editingId ? <Pencil className="h-3.5 w-3.5" /> : <Plus className="h-3.5 w-3.5" />}{' '}
              {editingId ? 'Сохранить изменения' : 'Создать задачу'}
            </Button>
            {editingId ? (
              <Button size="sm" variant="ghost" disabled={busy != null} onClick={resetForm}>
                Отмена
              </Button>
            ) : null}
          </div>
          <div className="mt-3 flex flex-wrap items-center gap-1.5">
            <span className="text-[11px] text-muted-foreground">Примеры cron:</span>
            {CRON_EXAMPLES.map((ex) => (
              <Button
                key={ex.cron}
                size="xs"
                variant="outline"
                title={ex.label}
                onClick={() => patchForm({ cron: ex.cron })}
              >
                <span className="font-mono">{ex.cron}</span>
                <span className="text-muted-foreground"> — {ex.label}</span>
              </Button>
            ))}
          </div>
          <p className="mt-2 text-[11px] text-muted-foreground">
            Cron-выражение из 5 полей: минуты (0–59), часы (0–23), день месяца (1–31), месяц (1–12), день недели (0–7).
            Например, <span className="font-mono">*/5 * * * *</span> — каждые 5 минут. Задачи выполняются планировщиком
            панели, пока плагин включён.
          </p>
        </Card>
      </div>

      {notice ? (
        <div
          className={`rounded-md border px-3 py-2 text-xs ${
            notice.tone === 'ok'
              ? 'border-emerald-700/40 bg-emerald-950/30 text-emerald-300'
              : 'border-red-700/40 bg-red-950/30 text-red-300'
          }`}
        >
          {notice.text}
        </div>
      ) : null}

      <Card>
        <div className="flex flex-wrap items-center justify-between gap-2 mb-3">
          <CardTitle>
            <span className="flex items-center gap-2 mb-0">
              <ListChecks className="h-4 w-4" /> Задачи сервера ({tasks.length})
              {loading ? <Spinner className="h-3.5 w-3.5 text-muted-foreground" /> : null}
            </span>
          </CardTitle>
          <Button size="sm" variant="outline" disabled={loading || busy != null} onClick={() => void load()}>
            <RefreshCw className="h-3.5 w-3.5" /> Обновить
          </Button>
        </div>

        {error ? <p className="mb-3 text-xs text-red-300">{error}</p> : null}

        {!loading && tasks.length === 0 && !error ? (
          <p className="text-sm text-muted-foreground">
            Задач пока нет. Создайте первую задачу в форме выше — например, регулярное сообщение в чат или перезапуск
            сервера по ночам.
          </p>
        ) : null}

        <div className="space-y-2">
          {tasks.map((t) => {
            const rowBusy = busy != null;
            const detail =
              t.action === 'say'
                ? t.message ?? ''
                : t.action === 'restart'
                  ? `задержка ${t.seconds ?? 10} с`
                  : t.action === 'oxide_reload'
                    ? 'все плагины Oxide (требуется Oxide/uMod)'
                    : '';
            return (
              <div
                key={t.id}
                className={`rounded-md border border-border p-3 ${editingId === t.id ? 'bg-accent/30' : ''}`}
              >
                <div className="flex flex-wrap items-start justify-between gap-3">
                  <div className="min-w-0 flex-1">
                    <div className="flex flex-wrap items-center gap-1.5">
                      <span className="font-semibold text-sm">{t.name}</span>
                      <Badge tone={t.enabled ? 'green' : 'zinc'}>{t.enabled ? 'включена' : 'выключена'}</Badge>
                      <Badge tone="blue">
                        <span className="font-mono">{t.cron}</span>
                      </Badge>
                      <Badge tone="purple">{TASK_ACTION_LABELS[t.action] ?? t.action}</Badge>
                    </div>
                    {detail ? <div className="mt-1 text-xs text-muted-foreground break-words">{detail}</div> : null}
                    <div className="mt-1 text-[11px] text-muted-foreground">
                      {t.lastRunAt ? (
                        <>
                          Последний запуск: {formatDateTime(t.lastRunAt)} ({timeAgo(t.lastRunAt)})
                          {t.lastStatus ? (
                            <Badge tone={t.lastStatus === 'ok' ? 'green' : 'red'}>{t.lastStatus === 'ok' ? 'успешно' : 'ошибка'}</Badge>
                          ) : (
                            <Badge tone="zinc">нет данных</Badge>
                          )}
                        </>
                      ) : (
                        'Ещё не запускалась'
                      )}
                    </div>
                    {t.lastRunAt && t.lastResult ? (
                      <div className="mt-1 font-mono text-[11px] text-muted-foreground break-words">{t.lastResult}</div>
                    ) : null}
                  </div>
                  <div className="flex flex-wrap gap-1.5 justify-end">
                    <Button
                      size="xs"
                      variant="outline"
                      disabled={rowBusy}
                      onClick={() => void runNow(t)}
                      title="Выполнить задачу сейчас"
                    >
                      {busy === `run-${t.id}` ? <Spinner className="h-3 w-3" /> : <Play className="h-3 w-3" />} Выполнить
                    </Button>
                    <Button size="xs" variant="outline" disabled={rowBusy} onClick={() => void toggle(t)}>
                      {busy === `toggle-${t.id}` ? <Spinner className="h-3 w-3" /> : null} {t.enabled ? 'Выключить' : 'Включить'}
                    </Button>
                    <Button size="xs" variant="outline" disabled={rowBusy} onClick={() => startEdit(t)}>
                      <Pencil className="h-3 w-3" /> Изменить
                    </Button>
                    <Button size="xs" variant="danger" disabled={rowBusy} onClick={() => void remove(t)}>
                      {busy === `delete-${t.id}` ? <Spinner className="h-3 w-3" /> : <Trash2 className="h-3 w-3" />} Удалить
                    </Button>
                  </div>
                </div>
              </div>
            );
          })}
        </div>
        <p className="mt-3 text-[11px] text-muted-foreground">
          Время последнего запуска и результат сохраняются в задаче; каждое выполнение (по расписанию или вручную)
          записывается в журнал действий как <span className="font-mono">task-run</span>.
        </p>
      </Card>
    </div>
  );
}
