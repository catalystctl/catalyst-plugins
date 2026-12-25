/**
 * Rust Admin — управление сервером: сохранение, запись конфига, перезапуск,
 * время и погода, множители и параметры (cvars).
 */
import { useState } from 'react';
import { Clock, CloudRain, Save, Wrench } from 'lucide-react';
import * as api from '../api';
import { Badge, Button, Card, CardTitle, Input, Select, SelectItem, Spinner } from '../ui';
import { errMsg, WEATHER_OPTIONS } from '../format';

interface Notice {
  tone: 'ok' | 'err';
  text: string;
}

interface CvarDef {
  cvar: string;
  label: string;
  hint?: string;
  kind: 'bool' | 'number' | 'int' | 'string';
  min?: number;
  max?: number;
  maxLength?: number;
  defaultValue: string;
}

const CVAR_DEFS: CvarDef[] = [
  { cvar: 'server.pve', label: 'PvE-режим (без PvP)', kind: 'bool', defaultValue: 'false' },
  { cvar: 'server.radiation', label: 'Радиация', kind: 'bool', defaultValue: 'true' },
  { cvar: 'server.stability', label: 'Устойчивость построек вне зоны шкафа', kind: 'bool', defaultValue: 'true' },
  { cvar: 'decay.scale', label: 'Скорость гниения (множитель)', kind: 'number', min: 0, max: 100, defaultValue: '1' },
  { cvar: 'decay.upkeep', label: 'Обслуживание построек', hint: 'true — постройки требуют ресурсов, false — не требуют', kind: 'bool', defaultValue: 'true' },
  { cvar: 'decay.upkeep_period_minutes', label: 'Период обслуживания, минут', kind: 'int', min: 1, max: 10080, defaultValue: '1440' },
  { cvar: 'server.saveinterval', label: 'Интервал автосохранения, секунд', kind: 'int', min: 10, max: 3600, defaultValue: '300' },
  { cvar: 'server.tickrate', label: 'Частота тиков (Tickrate)', kind: 'int', min: 10, max: 100, defaultValue: '30' },
  { cvar: 'hackablelockedcrate.requiredhackseconds', label: 'Взлом запертых ящиков, секунд', kind: 'int', min: 1, max: 3600, defaultValue: '900' },
  { cvar: 'server.maxplayers', label: 'Максимум игроков', kind: 'int', min: 1, max: 1000, defaultValue: '100' },
  { cvar: 'server.hostname', label: 'Название сервера', kind: 'string', maxLength: 64, defaultValue: '' },
  { cvar: 'server.description', label: 'Описание сервера', kind: 'string', maxLength: 128, defaultValue: '' },
];

function firstOutputLine(output: string): string {
  return output.split(/\r?\n/).map((l) => l.trim()).filter(Boolean).slice(0, 2).join(' ');
}

export function ServerPanel({ serverId, onChanged }: { serverId: string; onChanged: () => void }) {
  const [busy, setBusy] = useState<string | null>(null);
  const [feedback, setFeedback] = useState<Notice | null>(null);
  const [seconds, setSeconds] = useState('10');
  const [time, setTime] = useState('12');
  const [progress, setProgress] = useState('');
  const [weatherType, setWeatherType] = useState('rain');
  const [weatherValue, setWeatherValue] = useState('0.5');
  const [cvarValues, setCvarValues] = useState<Record<string, string>>(() => {
    const init: Record<string, string> = {};
    for (const d of CVAR_DEFS) init[d.cvar] = d.defaultValue;
    return init;
  });

  const run = async (
    key: string,
    fn: () => Promise<api.RustSendResult>,
    okText: (res: api.RustSendResult) => string,
    confirmText?: string,
  ) => {
    if (confirmText && typeof window !== 'undefined' && !window.confirm(confirmText)) return;
    setBusy(key);
    setFeedback(null);
    try {
      const res = await fn();
      const out = firstOutputLine(res.output);
      setFeedback({ tone: 'ok', text: `${okText(res)}${out ? ` → ${out.slice(0, 200)}` : ''}` });
      onChanged();
    } catch (e) {
      setFeedback({ tone: 'err', text: errMsg(e, 'Команда не выполнена') });
    } finally {
      setBusy(null);
    }
  };

  const restart = () => {
    const n = Number(seconds.trim().replace(',', '.'));
    if (!Number.isFinite(n) || n < 0 || n > 3600) {
      setFeedback({ tone: 'err', text: 'Задержка перезапуска должна быть числом от 0 до 3600 секунд' });
      return;
    }
    const s = Math.floor(n);
    void run(
      'restart',
      () => api.restartServer(serverId, s),
      () => `Перезапуск запланирован через ${s} с`,
      `Перезапустить сервер через ${s} с? Игроки будут отключены.`,
    );
  };

  const applyTime = () => {
    const n = Number(time.trim().replace(',', '.'));
    if (!Number.isFinite(n) || n < 0 || n > 24) {
      setFeedback({ tone: 'err', text: 'Время сервера должно быть числом от 0 до 24 (например, 14.5 — 14:30)' });
      return;
    }
    const progressValue = progress === '' ? null : progress === 'true';
    void run(
      'time',
      () => api.setTime(serverId, n, progressValue),
      () =>
        `Время сервера установлено на ${n}` +
        (progressValue === null ? '' : progressValue ? ' (течение времени включено)' : ' (течение времени выключено)'),
    );
  };

  const applyWeather = () => {
    const v = Number(weatherValue.trim().replace(',', '.'));
    if (!Number.isFinite(v) || (v !== -1 && (v < 0 || v > 1))) {
      setFeedback({ tone: 'err', text: 'Значение погоды должно быть числом от 0 до 1 (или -1 — автоматически)' });
      return;
    }
    const label = WEATHER_OPTIONS.find((w) => w.value === weatherType)?.label ?? weatherType;
    void run(
      'weather',
      () => api.setWeather(serverId, weatherType, v),
      () => `Погода «${label}» = ${v}`,
    );
  };

  const applyCvar = async (def: CvarDef) => {
    const raw = (cvarValues[def.cvar] ?? '').trim();
    const value = def.kind === 'bool' || def.kind === 'string' ? raw : raw.replace(',', '.');
    if (def.kind === 'string' && !value) {
      setFeedback({ tone: 'err', text: `${def.label}: укажите значение` });
      return;
    }
    if (value === '') {
      setFeedback({ tone: 'err', text: `${def.label}: укажите значение` });
      return;
    }
    if (def.kind === 'number' || def.kind === 'int') {
      const n = Number(value);
      if (
        !Number.isFinite(n) ||
        (def.kind === 'int' && !Number.isInteger(n)) ||
        (def.min !== undefined && n < def.min) ||
        (def.max !== undefined && n > def.max)
      ) {
        const range = `${def.min ?? '—'}…${def.max ?? '—'}`;
        setFeedback({
          tone: 'err',
          text: `${def.label}: ожидается ${def.kind === 'int' ? 'целое число' : 'число'} в диапазоне ${range}`,
        });
        return;
      }
    }
    setBusy(`cvar-${def.cvar}`);
    setFeedback(null);
    try {
      const res = await api.setCvar(serverId, def.cvar, value);
      const out = firstOutputLine(res.output);
      setFeedback({
        tone: 'ok',
        text: `${def.cvar} = ${value} — отправлено${out ? ` → ${out.slice(0, 200)}` : ''}`,
      });
      onChanged();
    } catch (e) {
      setFeedback({ tone: 'err', text: errMsg(e, 'Не удалось изменить параметр') });
    } finally {
      setBusy(null);
    }
  };

  return (
    <div className="space-y-4">
      <div className="grid grid-cols-1 xl:grid-cols-2 gap-4">
        <Card>
          <CardTitle>
            <span className="flex items-center gap-2">
              <Save className="h-4 w-4" /> Управление сервером
            </span>
          </CardTitle>
          <p className="text-xs text-muted-foreground mb-3">
            Сохранение мира и запись конфигурации безопасны для игроков. Перезапуск отключает всех игроков через
            указанное число секунд.
          </p>
          <div className="flex flex-wrap gap-2 mb-3">
            <Button
              size="sm"
              variant="outline"
              disabled={busy != null}
              onClick={() => void run('save', () => api.saveServer(serverId), () => 'Мир сохранён (server.save)')}
            >
              {busy === 'save' ? <Spinner /> : <Save className="h-3.5 w-3.5" />} Сохранить мир
            </Button>
            <Button
              size="sm"
              variant="outline"
              disabled={busy != null}
              onClick={() =>
                void run('writecfg', () => api.writeCfg(serverId), () => 'Конфигурация записана (server.writecfg)')
              }
            >
              {busy === 'writecfg' ? <Spinner /> : <Save className="h-3.5 w-3.5" />} Записать конфиг
            </Button>
          </div>
          <div className="flex flex-wrap gap-2 items-center">
            <Input
              value={seconds}
              onChange={(e) => setSeconds(e.target.value)}
              inputMode="numeric"
              className="w-28 font-mono"
              aria-label="Задержка перезапуска в секундах"
            />
            <span className="text-xs text-muted-foreground">секунд до перезапуска</span>
            <Button size="sm" variant="danger" disabled={busy != null} onClick={() => restart()}>
              {busy === 'restart' ? <Spinner /> : null} Перезапустить сервер
            </Button>
          </div>
        </Card>

        <Card>
          <CardTitle>
            <span className="flex items-center gap-2">
              <Clock className="h-4 w-4" /> Время и погода
            </span>
          </CardTitle>
          <div className="text-xs font-semibold uppercase tracking-wide text-muted-foreground mb-1.5">Время сервера</div>
          <div className="grid grid-cols-1 sm:grid-cols-[120px_1fr_auto] gap-2 mb-3">
            <Input
              value={time}
              onChange={(e) => setTime(e.target.value)}
              inputMode="decimal"
              className="font-mono"
              aria-label="Время сервера (0–24)"
              placeholder="0–24"
            />
            <Select value={progress} onValueChange={setProgress} placeholder="Течение времени — не менять">
              <SelectItem value="true">Включить течение времени (env.progresstime true)</SelectItem>
              <SelectItem value="false">Выключить течение времени (env.progresstime false)</SelectItem>
            </Select>
            <Button size="sm" disabled={busy != null} onClick={() => applyTime()}>
              {busy === 'time' ? <Spinner /> : <Clock className="h-3.5 w-3.5" />} Установить
            </Button>
          </div>
          <div className="text-xs font-semibold uppercase tracking-wide text-muted-foreground mb-1.5">
            <CloudRain className="inline h-3.5 w-3.5 mr-1" /> Погода
          </div>
          <div className="grid grid-cols-1 sm:grid-cols-[1fr_120px_auto] gap-2">
            <Select value={weatherType} onValueChange={setWeatherType} placeholder="Тип погоды">
              {WEATHER_OPTIONS.map((w) => (
                <SelectItem key={w.value} value={w.value}>
                  {w.label}
                </SelectItem>
              ))}
            </Select>
            <Input
              value={weatherValue}
              onChange={(e) => setWeatherValue(e.target.value)}
              inputMode="decimal"
              className="font-mono"
              aria-label="Значение погоды от 0 до 1 или -1"
              placeholder="0…1 или -1"
            />
            <Button size="sm" disabled={busy != null} onClick={() => applyWeather()}>
              {busy === 'weather' ? <Spinner /> : <CloudRain className="h-3.5 w-3.5" />} Применить
            </Button>
          </div>
          <p className="mt-2 text-[11px] text-muted-foreground">
            Время: <span className="font-mono">env.time &lt;0–24&gt;</span> (например, 14.5 = 14:30). Погода:{' '}
            <span className="font-mono">0</span> — выключено, <span className="font-mono">1</span> — максимум,{' '}
            <span className="font-mono">-1</span> — автоматически.
          </p>
        </Card>
      </div>

      {feedback ? (
        <div
          className={`rounded-md border px-3 py-2 text-xs ${
            feedback.tone === 'ok'
              ? 'border-emerald-700/40 bg-emerald-950/30 text-emerald-300'
              : 'border-red-700/40 bg-red-950/30 text-red-300'
          }`}
        >
          {feedback.text}
        </div>
      ) : null}

      <Card>
        <CardTitle>
          <span className="flex items-center gap-2">
            <Wrench className="h-4 w-4" /> Множители и параметры сервера (cvars)
          </span>
        </CardTitle>
        <p className="text-xs text-muted-foreground mb-3">
          Значения применяются командой <span className="font-mono">cvar value</span> и сохраняются после{' '}
          <span className="font-mono">server.writecfg</span>. Доступны только проверенные параметры Rust.
        </p>
        <div className="space-y-2">
          {CVAR_DEFS.map((def) => {
            const value = cvarValues[def.cvar] ?? '';
            const isBusy = busy === `cvar-${def.cvar}`;
            return (
              <div key={def.cvar} className="flex flex-col lg:flex-row lg:items-center gap-1.5 lg:gap-3 border-t border-border pt-2 first:border-t-0 first:pt-0">
                <div className="lg:w-80 shrink-0">
                  <div className="text-sm font-medium">{def.label}</div>
                  <div className="font-mono text-[11px] text-muted-foreground">
                    {def.cvar}
                    {def.hint ? <span className="font-sans"> · {def.hint}</span> : null}
                  </div>
                </div>
                <div className="flex-1 flex gap-1.5">
                  {def.kind === 'bool' ? (
                    <Select
                      value={value}
                      onValueChange={(v) => setCvarValues((prev) => ({ ...prev, [def.cvar]: v }))}
                      placeholder="значение"
                      className="max-w-56 font-mono"
                    >
                      <SelectItem value="true">true — включено</SelectItem>
                      <SelectItem value="false">false — выключено</SelectItem>
                    </Select>
                  ) : (
                    <Input
                      value={value}
                      onChange={(e) => setCvarValues((prev) => ({ ...prev, [def.cvar]: e.target.value }))}
                      inputMode={def.kind === 'string' ? 'text' : def.kind === 'int' ? 'numeric' : 'decimal'}
                      maxLength={def.maxLength}
                      className={def.kind === 'string' ? '' : 'max-w-56 font-mono'}
                      placeholder={
                        def.kind === 'string'
                          ? def.cvar === 'server.hostname'
                            ? 'Название сервера в списке'
                            : 'Описание сервера'
                          : def.kind === 'int'
                            ? `${def.min}…${def.max}`
                            : `${def.min}…${def.max}`
                      }
                      aria-label={def.label}
                    />
                  )}
                  <Button size="sm" variant="outline" disabled={busy != null} onClick={() => void applyCvar(def)}>
                    {isBusy ? <Spinner /> : null} Задать
                  </Button>
                </div>
              </div>
            );
          })}
        </div>
        <div className="mt-3 flex flex-wrap gap-1.5">
          <Badge tone="zinc">bool: true / false</Badge>
          <Badge tone="zinc">int: целое число</Badge>
          <Badge tone="zinc">number: дробное число</Badge>
          <Badge tone="zinc">string: текст</Badge>
        </div>
      </Card>
    </div>
  );
}
