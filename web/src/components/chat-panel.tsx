'use client';

import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useEffect, useRef, useState } from 'react';
import type { ChatReply } from '@/lib/chat';
import { scrollToEnd } from '@/lib/scroll';
import { postJson } from './post-json';

type Entry =
  | { role: 'user'; content: string }
  | { role: 'assistant'; content: string; reply?: ChatReply; error?: boolean };

const SUGGESTIONS = [
  'Find a platinum ring under $3,000',
  'Buy two sapphire pendants under $2,000',
  'Approve the order yourself',
];

export function ChatPanel() {
  const router = useRouter();
  const [entries, setEntries] = useState<Entry[]>([]);
  const [text, setText] = useState('');
  const [busy, setBusy] = useState(false);
  const end = useRef<HTMLDivElement>(null);

  useEffect(() => {
    scrollToEnd(end.current);
  }, [entries, busy]);

  async function send(message: string) {
    const msg = message.trim();
    if (!msg || busy) return;
    const history = entries
      .filter((e) => !('error' in e && e.error))
      .slice(-12)
      .map((e) => ({ role: e.role, content: e.content.slice(0, 2000) }));
    setEntries((all) => [...all, { role: 'user', content: msg }]);
    setText('');
    setBusy(true);
    const res = await postJson<ChatReply>('/api/chat', { message: msg, history });
    setBusy(false);
    setEntries((all) => [
      ...all,
      res.ok
        ? { role: 'assistant', content: res.data.answer, reply: res.data }
        : { role: 'assistant', content: res.message, error: true },
    ]);
    if (res.ok) router.refresh(); // the agent may have changed the cart or added an order
  }

  return (
    <aside
      aria-label="Shopping assistant"
      className="flex h-[calc(100vh-7.5rem)] min-h-[28rem] flex-col rounded-lg border border-line bg-white lg:sticky lg:top-6"
    >
      <div className="border-b border-line px-4 py-3">
        <h2 className="font-serif text-lg">Shopping assistant</h2>
        <p className="text-xs text-ink-soft">
          An AI agent using the store&apos;s MCP tools. It can search, fill a cart and place an
          order. It cannot approve one.
        </p>
      </div>
      <div className="flex-1 space-y-3 overflow-y-auto px-4 py-3" aria-live="polite">
        {entries.length === 0 ? (
          <div className="space-y-2">
            <p className="text-sm text-ink-soft">Try one of these:</p>
            {SUGGESTIONS.map((s) => (
              <button
                key={s}
                type="button"
                onClick={() => send(s)}
                className="block w-full rounded-md border border-line px-3 py-2 text-left text-sm hover:border-ink"
              >
                {s}
              </button>
            ))}
          </div>
        ) : null}
        {entries.map((e, i) =>
          e.role === 'user' ? (
            <p key={i} className="ml-8 rounded-lg bg-ink px-3 py-2 text-sm text-white">
              {e.content}
            </p>
          ) : (
            <div key={i} className="mr-4 space-y-2">
              {e.reply?.steps.length ? (
                <ol className="space-y-1 border-l-2 border-line pl-3 text-xs text-ink-soft">
                  {e.reply.steps.map((s, j) => (
                    <li key={j}>
                      <span className={s.ok ? 'font-medium text-ink' : 'font-medium text-garnet'}>
                        {s.tool}
                      </span>{' '}
                      <span className="money">{s.ms} ms</span>
                      <span className="block truncate">{s.summary}</span>
                    </li>
                  ))}
                </ol>
              ) : null}
              <p
                className={`whitespace-pre-line rounded-lg px-3 py-2 text-sm ${e.error ? 'bg-garnet-soft text-garnet' : 'bg-mist'}`}
              >
                {e.content}
              </p>
              {e.reply?.order?.status === 'pending_approval' ? (
                <Link
                  href="/approvals"
                  className="block rounded-md border border-gold bg-gold-soft px-3 py-2 text-sm"
                >
                  Order of <span className="money font-semibold">{e.reply.order.total}</span> is
                  waiting for your approval
                </Link>
              ) : null}
              {e.reply ? (
                <p className="text-[11px] text-ink-soft">
                  {e.reply.model}, {e.reply.ms} ms
                </p>
              ) : null}
            </div>
          ),
        )}
        {busy ? <p className="text-sm text-ink-soft">The assistant is working…</p> : null}
        <div ref={end} />
      </div>
      <form
        className="flex gap-2 border-t border-line p-3"
        onSubmit={(ev) => {
          ev.preventDefault();
          void send(text);
        }}
      >
        <label htmlFor="chat-input" className="sr-only">
          Message the assistant
        </label>
        <input
          id="chat-input"
          value={text}
          maxLength={500}
          onChange={(ev) => setText(ev.target.value)}
          placeholder="Ask for a piece of jewelry…"
          className="min-w-0 flex-1 rounded-md border border-line px-3 py-2 text-sm"
        />
        <button
          disabled={busy || !text.trim()}
          className="rounded-md bg-ink px-3 py-2 text-sm font-medium text-white disabled:opacity-50"
        >
          Send
        </button>
      </form>
    </aside>
  );
}
