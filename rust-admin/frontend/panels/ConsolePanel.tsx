/**
 * Rust Admin — живая консоль WebRCON: вывод сервера, ввод проверенных команд.
 */
import { useCallback, useEffect, useRef, useState } from 'react';
import { Send, Terminal, Trash2 } from 'lucide-react';
import * as api from '../api';
import { Badge, Button, Card, CardTitle, Input, Spinner, cn } from '../ui';
import { errMsg, formatClock } from '../format';

export interface ConsoleEntry {
  key: string;
  ts: string;
  line: string;
  kind: 'out' | 'in' | 'err' | 'sys';
}

const QUICK_COMMANDS: Array<{ label: string; command: string; hint: string }> = [
  { label: 'serverinfo', command: 'serverinfo', hint: 'Сводка о сервере (JSON)' },
  { label: 'playerlist', command: 'playerlist', hint: 'Список игроков (JSON)' },
  { label: 'banlistex', command: 'banlistex', hint: 'Список активных банов' },
  { label: 'server.save', command: 'server.save', hint: 'Сохранить мир' },
  { label: 'server.writecfg', command: 'server.writecfg', hint: 'Записать конфиг' },
  { label: 'oxide.version', command: 'oxide.version', hint: 'Версия Oxide/uMod' },
  { label: 'oxide.plugins', command: 'oxide.plugins', hint: 'Список плагинов Oxide' },
  { label: 'oxide.reload *', command: 'oxide.reload *', hint: 'Перезагрузить все плагины Oxide' },
];

const MAX_OUTPUT_LINES = 120;

export function ConsolePanel({
  serverId,
  lines,
  connected,
  onAppend,
  onClear,
  onChanged,
}: {
  serverId: string;
  lines: ConsoleEntry[];
  connected: boolean;
  onAppend: (entries: Array<{ line: string; kind?: ConsoleEntry['kind'] }>) => void;
  onClear?: () => void;
  onChanged: () => void;
}) {
  const [input, setInput] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [autoScroll, setAutoScroll] = useState(true);
  const listRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!autoScroll) return;
    const el = listRef.current;
    if (el) el.scrollTop = el.scrollHeight;
  }, [lines, autoScroll]);

  const send = useCallback(async () => {
    const command = input.trim();
    if (!command || busy) return;
    setBusy(true);
    setError(null);
    onAppend([{ line: `> ${command}`, kind: 'in' }]);
    try {
      const res = await api.sendRawCommand(serverId, command);
      const outLines = res.output.split(/\r?\n/).filter((l) => l.length > 0);
      if (outLines.length === 0) {
        onAppend([{ line: '(команда выполнена, ответ пуст)', kind: 'sys' }]);
      } else if (outLines.length > MAX_OUTPUT_LINES) {
        onAppend([
          { line: `(показаны последние ${MAX_OUTPUT_LINES} из ${outLines.length} строк ответа)`, kind: 'sys' },
          ...outLines.slice(-MAX_OUTPUT_LINES).map((l) => ({ line: l, kind: 'out' as const })),
        ]);
      } else {
        onAppend(outLines.map((l) => ({ line: l, kind: 'out' as const })));
      }
      setInput('');
      onChanged();
    } catch (e) {
      const msg = errMsg(e, 'Не удалось выполнить команду');
      setError(msg);
      onAppend([{ line: `Ошибка: ${msg}`, kind: 'err' }]);
    } finally {
      setBusy(false);
    }
  }, [input, busy, serverId, onAppend, onChanged]);

  return (
    <Card>
      <div className="flex flex-wrap items-center justify-between gap-2 mb-3">
        <CardTitle>
          <span className="flex items-center gap-2 mb-0">
            <Terminal className="h-4 w-4" /> Живая консоль
            <Badge tone={connected ? 'green' : 'zinc'}>{connected ? 'RCON подключён' : 'RCON отключён'}</Badge>
          </span>
        </CardTitle>
        <div className="flex items-center gap-2">
          <label className="flex items-center gap-1.5 text-xs text-muted-foreground cursor-pointer select-none">
            <input
              type="checkbox"
              className="accent-current"
              checked={autoScroll}
              onChange={(e) => setAutoScroll(e.target.checked)}
            />
            Автопрокрутка
          </label>
          <Button
            size="xs"
            variant="ghost"
            onClick={() => (onClear ? onClear() : onAppend([{ line: '— консоль очищена —', kind: 'sys' }]))}
            title="Очистить буфер консоли на экране (история на сервере не затрагивается)"
          >
            <Trash2 className="h-3 w-3" /> Очистить
          </Button>
        </div>
      </div>

      <div
        ref={listRef}
        className="h-[420px] overflow-y-auto rounded-md border border-border bg-black/40 p-3 font-mono text-[12px] leading-relaxed"
      >
        {lines.length === 0 ? (
          <p className="text-xs font-sans text-muted-foreground p-2">
            Вывод сервера и ответы на команды появятся здесь. Введите команду ниже или нажмите одну из быстрых кнопок.
            Разрешены только проверенные команды Rust и Oxide/uMod.
          </p>
        ) : (
          lines.map((l) => (
            <div
              key={l.key}
              className={cn(
                'whitespace-pre-wrap break-words',
                l.kind === 'in' && 'text-sky-300 font-semibold',
                l.kind === 'err' && 'text-red-300',
                l.kind === 'sys' && 'text-amber-300/90',
                l.kind === 'out' && 'text-zinc-200',
              )}
            >
              <span className="text-zinc-500 select-none mr-2">{formatClock(l.ts)}</span>
              {l.line}
            </div>
          ))
        )}
      </div>

      <div className="flex flex-wrap gap-1.5 mt-3">
        {QUICK_COMMANDS.map((q) => (
          <Button
            key={q.command}
            size="xs"
            variant="outline"
            title={q.hint}
            disabled={busy}
            onClick={() => setInput(q.command)}
          >
            {q.label}
          </Button>
        ))}
      </div>

      <div className="flex gap-2 mt-3">
        <Input
          placeholder={'Команда: serverinfo, say Привет, kick 76561198011112222 "причина", oxide.reload Kits'}
          value={input}
          onChange={(e) => setInput(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter') void send();
          }}
          className="font-mono"
          maxLength={1024}
          spellCheck={false}
          autoComplete="off"
        />
        <Button onClick={() => void send()} disabled={busy || !input.trim()}>
          {busy ? <Spinner /> : <Send className="h-3.5 w-3.5" />} Отправить
        </Button>
      </div>
      {error ? <p className="mt-2 text-xs text-red-300">{error}</p> : null}
      <p className="mt-2 text-[11px] text-muted-foreground">
        Команды выполняются от имени администратора через WebRCON и записываются в журнал действий. Ответ сервера
        возвращается прямо в консоль.
      </p>
    </Card>
  );
}
