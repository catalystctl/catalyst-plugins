/**
 * Rust Admin — живой игровой чат (WebRCON-кадры Type: Chat) и отправка
 * сообщений от имени администратора (`say "…"`).
 */
import { useEffect, useMemo, useRef, useState } from 'react';
import { MessageSquare, Send } from 'lucide-react';
import * as api from '../api';
import { Badge, Button, Card, CardTitle, Input, Spinner } from '../ui';
import { errMsg, formatClock } from '../format';

export interface ChatEntry {
  key: string;
  ts: string;
  channel: number;
  username: string;
  message: string;
  userId: string;
}

const MAX_VISIBLE = 150;

export function ChatPanel({
  serverId,
  chat,
  onChanged,
}: {
  serverId: string;
  chat: ChatEntry[];
  onChanged: () => void;
}) {
  const [message, setMessage] = useState('');
  const [filter, setFilter] = useState('');
  const [sending, setSending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [autoScroll, setAutoScroll] = useState(true);
  const listRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!autoScroll) return;
    const el = listRef.current;
    if (el) el.scrollTop = el.scrollHeight;
  }, [chat.length, autoScroll]);

  const visible = useMemo(() => {
    const q = filter.trim().toLowerCase();
    const list = q
      ? chat.filter(
          (c) =>
            c.username.toLowerCase().includes(q) ||
            c.message.toLowerCase().includes(q) ||
            c.userId.toLowerCase().includes(q),
        )
      : chat;
    return list.slice(-MAX_VISIBLE);
  }, [chat, filter]);

  const send = async () => {
    const text = message.trim();
    if (!text || sending) return;
    setSending(true);
    setError(null);
    setNotice(null);
    try {
      await api.sendSay(serverId, text);
      setMessage('');
      setNotice('Сообщение отправлено в игровой чат.');
      onChanged();
    } catch (e) {
      setError(errMsg(e, 'Не удалось отправить сообщение'));
    } finally {
      setSending(false);
    }
  };

  return (
    <Card className="flex flex-col">
      <div className="flex flex-wrap items-center justify-between gap-2 mb-3">
        <CardTitle>
          <span className="flex items-center gap-2 mb-0">
            <MessageSquare className="h-4 w-4" /> Чат сервера ({chat.length})
          </span>
        </CardTitle>
        <label className="flex items-center gap-1.5 text-xs text-muted-foreground cursor-pointer select-none">
          <input
            type="checkbox"
            className="accent-current"
            checked={autoScroll}
            onChange={(e) => setAutoScroll(e.target.checked)}
          />
          Автопрокрутка
        </label>
      </div>

      <div className="flex gap-2 mb-2">
        <Input placeholder="Фильтр по нику, SteamID или тексту…" value={filter} onChange={(e) => setFilter(e.target.value)} />
      </div>

      <div
        ref={listRef}
        className="min-h-[280px] max-h-[440px] overflow-y-auto rounded-md border border-border bg-black/30 p-3 space-y-1.5"
      >
        {visible.length === 0 ? (
          <p className="text-xs text-muted-foreground p-1">
            {chat.length === 0
              ? 'Сообщений пока нет. Игровой чат появляется здесь в реальном времени, пока открыто подключение WebRCON.'
              : 'Нет сообщений, подходящих под фильтр.'}
          </p>
        ) : (
          visible.map((c) => (
            <div key={c.key} className="text-[13px] leading-snug">
              <span className="font-mono text-[11px] text-muted-foreground mr-1.5">{formatClock(c.ts)}</span>
              <Badge tone={c.channel === 1 ? 'purple' : 'zinc'}>{c.channel === 1 ? 'Команда' : 'Общий'}</Badge>
              <span className="font-semibold ml-1.5">{c.username || 'Неизвестный'}</span>
              {c.userId ? <span className="font-mono text-[11px] text-muted-foreground ml-1">{c.userId}</span> : null}
              <span>: {c.message}</span>
            </div>
          ))
        )}
      </div>

      <div className="flex gap-2 mt-3">
        <Input
          placeholder="Сообщение всем игрокам (say)…"
          value={message}
          onChange={(e) => setMessage(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter') void send();
          }}
          maxLength={256}
        />
        <Button onClick={() => void send()} disabled={sending || !message.trim()}>
          {sending ? <Spinner /> : <Send className="h-3.5 w-3.5" />} Отправить
        </Button>
      </div>
      {error ? <p className="mt-2 text-xs text-red-300">{error}</p> : null}
      {notice ? <p className="mt-2 text-xs text-emerald-300">{notice}</p> : null}
      <p className="mt-2 text-[11px] text-muted-foreground">
        Сообщение отправляется командой <span className="font-mono">say &quot;текст&quot;</span> и видно всем игрокам.
        Канал определяется сервером: «Общий» — общий чат, «Команда» — командный.
      </p>
    </Card>
  );
}
