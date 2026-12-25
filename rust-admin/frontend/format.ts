/**
 * Rust Admin — formatting helpers and Russian labels shared by the panels.
 */

/** Достаёт читаемый текст ошибки из Error / ответа API. */
export function errMsg(e: unknown, fallback = 'Неизвестная ошибка'): string {
  if (e && typeof e === 'object' && 'message' in e) {
    const m = String((e as { message?: unknown }).message ?? '').trim();
    if (m) return m;
  }
  if (typeof e === 'string' && e.trim()) return e.trim();
  return fallback;
}

/** «5 мин назад» / «только что» / дата для старых записей. */
export function timeAgo(iso?: string | null, now: number = Date.now()): string {
  if (!iso) return '—';
  const t = Date.parse(iso);
  if (!Number.isFinite(t)) return '—';
  const s = Math.max(0, Math.floor((now - t) / 1000));
  if (s < 5) return 'только что';
  if (s < 60) return `${s} с назад`;
  const m = Math.floor(s / 60);
  if (m < 60) return `${m} мин назад`;
  const h = Math.floor(m / 60);
  if (h < 24) return `${h} ч назад`;
  const d = Math.floor(h / 24);
  if (d < 30) return `${d} дн назад`;
  return new Date(t).toLocaleDateString('ru-RU');
}

/** 25.12, 14:05:33 по локальному времени. */
export function formatDateTime(iso?: string | null): string {
  if (!iso) return '—';
  const t = Date.parse(iso);
  if (!Number.isFinite(t)) return String(iso);
  return new Date(t).toLocaleString('ru-RU', {
    day: '2-digit',
    month: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
  });
}

/** ЧЧ:ММ:СС по локальному времени. */
export function formatClock(iso?: string | null): string {
  const t = iso ? Date.parse(iso) : Date.now();
  if (!Number.isFinite(t)) return '';
  return new Date(t).toLocaleTimeString('ru-RU', { hour: '2-digit', minute: '2-digit', second: '2-digit' });
}

/** Аптайм сервера: «2 д 3 ч 15 мин». */
export function formatUptime(seconds: number): string {
  if (!Number.isFinite(seconds) || seconds <= 0) return '—';
  const s = Math.floor(seconds);
  const d = Math.floor(s / 86400);
  const h = Math.floor((s % 86400) / 3600);
  const m = Math.floor((s % 3600) / 60);
  if (d > 0) return `${d} д ${h} ч ${m} мин`;
  if (h > 0) return `${h} ч ${m} мин`;
  if (m > 0) return `${m} мин ${s % 60} с`;
  return `${s} с`;
}

/** Длительность подключения игрока: «12 мин», «3 ч 05 мин». */
export function formatDuration(seconds: number): string {
  if (!Number.isFinite(seconds) || seconds < 0) return '—';
  const s = Math.floor(seconds);
  if (s < 60) return `${s} с`;
  if (s < 3600) return `${Math.floor(s / 60)} мин`;
  if (s < 86400) return `${Math.floor(s / 3600)} ч ${String(Math.floor((s % 3600) / 60)).padStart(2, '0')} мин`;
  return `${Math.floor(s / 86400)} дн ${Math.floor((s % 86400) / 3600)} ч`;
}

export function formatNumber(n: number): string {
  if (!Number.isFinite(n)) return '—';
  return Math.round(n).toLocaleString('ru-RU');
}

export function formatMemory(mb: number): string {
  if (!Number.isFinite(mb) || mb <= 0) return '—';
  if (mb >= 1024) return `${(mb / 1024).toFixed(1)} ГБ`;
  return `${Math.round(mb)} МБ`;
}

export function clampNumber(raw: string, fallback: number): number {
  const n = Number(String(raw).replace(',', '.'));
  return Number.isFinite(n) ? n : fallback;
}

/** Русские названия типов записей журнала (совпадают с action в бэкенде). */
export const ACTION_LABELS: Record<string, string> = {
  command: 'команда',
  say: 'сообщение в чат',
  kick: 'кик',
  ban: 'бан',
  tempban: 'временный бан',
  unban: 'разбан',
  mute: 'мут',
  unmute: 'снятие мута',
  save: 'сохранение мира',
  writecfg: 'запись конфига',
  restart: 'перезапуск',
  time: 'время сервера',
  weather: 'погода',
  cvar: 'параметр сервера',
  oxide_reload: 'перезагрузка плагина',
  oxide_load: 'загрузка плагина',
  oxide_unload: 'выгрузка плагина',
  oxide_grant: 'выдача права',
  oxide_revoke: 'отзыв права',
  oxide_show: 'просмотр Oxide',
  oxide_group: 'группа Oxide',
  oxide_usergroup: 'группа игрока',
  'refresh-players': 'обновление игроков',
  settings: 'настройки',
  'rcon-test': 'проверка RCON',
  connect: 'подключение',
  'task-create': 'создание задачи',
  'task-update': 'изменение задачи',
  'task-delete': 'удаление задачи',
  'task-run': 'выполнение задачи',
};

/** Список действий для фильтра журнала. */
export const AUDIT_ACTIONS: string[] = [
  'command', 'say', 'kick', 'ban', 'tempban', 'unban', 'mute', 'unmute',
  'save', 'writecfg', 'restart', 'time', 'weather', 'cvar',
  'oxide_reload', 'oxide_load', 'oxide_unload', 'oxide_grant', 'oxide_revoke',
  'oxide_group', 'oxide_usergroup', 'refresh-players', 'settings', 'rcon-test',
  'task-create', 'task-update', 'task-delete', 'task-run',
];

export function actionLabel(action: string): string {
  return ACTION_LABELS[action] ?? action;
}

export const WEATHER_OPTIONS: Array<{ value: string; label: string }> = [
  { value: 'rain', label: 'Дождь (weather.rain)' },
  { value: 'fog', label: 'Туман (weather.fog)' },
  { value: 'clouds', label: 'Облака (weather.clouds)' },
  { value: 'wind', label: 'Ветер (weather.wind)' },
  { value: 'thunder', label: 'Гроза (weather.thunder)' },
];
