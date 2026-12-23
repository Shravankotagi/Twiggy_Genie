'use client';

import { useChat } from '@ai-sdk/react';
import { DefaultChatTransport, getToolName, isTextUIPart, isToolUIPart, type UIMessage } from 'ai';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useCallback, useEffect, useMemo, useRef, useState, type SubmitEvent } from 'react';
import type {
  CartView,
  ChatMessageDto,
  ChatThreadDto,
  OrderResponse,
  ProfileResponse,
  ToolTraceEntryDto,
} from '@twiggy/contracts';
import { CartPanel } from '@/components/CartPanel';
import { OrderTracker } from '@/components/OrderTracker';
import { ToolTrace } from '@/components/ToolTrace';
import type { ConfirmAction } from '@/lib/confirmation-gate';

const STARTER_PROMPTS = [
  'Order something spicy under ₹300 that arrives in 30 minutes',
  'Show me vegetarian options nearby',
  'What desserts are safe for me?',
] as const;

function uiMessageToToolTrace(msg: UIMessage): ToolTraceEntryDto[] {
  const entries: ToolTraceEntryDto[] = [];
  for (const part of msg.parts) {
    if (!isToolUIPart(part)) {
      continue;
    }
    entries.push({
      toolCallId: part.toolCallId,
      toolName: getToolName(part),
      args:
        part.input && typeof part.input === 'object' ? (part.input as Record<string, unknown>) : {},
      ...(part.state === 'output-available' ? { result: part.output } : {}),
      ...(part.state === 'output-error' ? { error: part.errorText } : {}),
    });
  }
  return entries;
}

function dtoToUiMessage(dto: ChatMessageDto): UIMessage {
  return {
    id: dto.id,
    role: dto.role,
    parts: [{ type: 'text', text: dto.content }],
  };
}

export function ChatWorkspace() {
  const router = useRouter();
  const [booting, setBooting] = useState(true);
  const [csrfToken, setCsrfToken] = useState('');
  const [profile, setProfile] = useState<ProfileResponse | null>(null);
  const [cart, setCart] = useState<CartView | null>(null);
  const [cartBusy, setCartBusy] = useState(false);
  const [threads, setThreads] = useState<ChatThreadDto[]>([]);
  const [activeThread, setActiveThread] = useState<ChatThreadDto | null>(null);
  const [savedTraces, setSavedTraces] = useState<Record<string, ToolTraceEntryDto[]>>({});
  const [latestOrder, setLatestOrder] = useState<OrderResponse | null>(null);
  const [inputText, setInputText] = useState('');
  const threadIdRef = useRef<string | undefined>(undefined);

  const refreshSidebarState = useCallback(async (threadIdToLoad?: string) => {
    const [cartRes, ordersRes, threadsRes] = await Promise.all([
      fetch('/api/bff/cart'),
      fetch('/api/bff/orders'),
      fetch('/api/bff/chat/threads'),
    ]);
    if (cartRes.ok) {
      setCart((await cartRes.json()) as CartView);
    }
    if (ordersRes.ok) {
      const ordersData = (await ordersRes.json()) as { orders: OrderResponse[] };
      setLatestOrder(ordersData.orders[0] ?? null);
    }
    if (threadsRes.ok) {
      const threadsData = (await threadsRes.json()) as { threads: ChatThreadDto[] };
      setThreads(threadsData.threads);
      const targetId = threadIdToLoad ?? threadIdRef.current;
      if (targetId) {
        const match = threadsData.threads.find((t) => t.id === targetId);
        if (match) {
          setActiveThread(match);
        }
      }
    }
  }, []);

  const transport = useMemo(
    () =>
      new DefaultChatTransport({
        api: '/api/chat',
        fetch: async (url, init) => {
          const res = await fetch(url, init);
          const serverThreadId = res.headers.get('x-thread-id');
          if (serverThreadId) {
            threadIdRef.current = serverThreadId;
          }
          return res;
        },
      }),
    [],
  );

  const { messages, sendMessage, setMessages, status, error, stop } = useChat({
    transport,
    onFinish: () => {
      void refreshSidebarState(threadIdRef.current);
    },
  });

  useEffect(() => {
    async function bootstrap() {
      const meRes = await fetch('/api/bff/auth/me');
      if (!meRes.ok) {
        router.push('/login');
        return;
      }
      const me = (await meRes.json()) as { csrfToken: string | null };
      setCsrfToken(me.csrfToken ?? '');

      const profRes = await fetch('/api/bff/profile');
      if (profRes.ok) {
        setProfile((await profRes.json()) as ProfileResponse);
      }

      await refreshSidebarState();
      setBooting(false);
    }
    void bootstrap();
  }, [router, refreshSidebarState]);

  async function selectThread(threadId: string) {
    const res = await fetch(`/api/bff/chat/threads/${threadId}`);
    if (!res.ok) {
      return;
    }
    const data = (await res.json()) as { thread: ChatThreadDto; messages: ChatMessageDto[] };
    threadIdRef.current = data.thread.id;
    setActiveThread(data.thread);
    const traceMap: Record<string, ToolTraceEntryDto[]> = {};
    for (const m of data.messages) {
      if (m.toolTrace && m.toolTrace.length > 0) {
        traceMap[m.id] = m.toolTrace;
      }
    }
    setSavedTraces(traceMap);
    setMessages(data.messages.map(dtoToUiMessage));
  }

  function startNewChat() {
    threadIdRef.current = undefined;
    setActiveThread(null);
    setSavedTraces({});
    setMessages([]);
  }

  async function sendUserTurn(text: string, confirmAction?: ConfirmAction) {
    const trimmed = text.trim();
    if (!trimmed || status === 'streaming' || status === 'submitted') {
      return;
    }
    setInputText('');
    await sendMessage(
      { text: trimmed },
      {
        body: {
          ...(threadIdRef.current ? { threadId: threadIdRef.current } : {}),
          ...(confirmAction ? { confirmAction } : {}),
        },
      },
    );
  }

  async function handleFormSubmit(e: SubmitEvent<HTMLFormElement>) {
    e.preventDefault();
    await sendUserTurn(inputText);
  }

  async function handleUpdateQty(dishId: string, quantity: number) {
    setCartBusy(true);
    try {
      const res = await fetch('/api/bff/cart/items', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'x-csrf-token': csrfToken,
        },
        body: JSON.stringify({ dishId, quantity }),
      });
      if (res.ok) {
        setCart((await res.json()) as CartView);
        await refreshSidebarState(threadIdRef.current);
      }
    } finally {
      setCartBusy(false);
    }
  }

  async function handleClearCart() {
    setCartBusy(true);
    try {
      const res = await fetch('/api/bff/cart', {
        method: 'DELETE',
        headers: { 'x-csrf-token': csrfToken },
      });
      if (res.ok) {
        setCart((await res.json()) as CartView);
        await refreshSidebarState(threadIdRef.current);
      }
    } finally {
      setCartBusy(false);
    }
  }

  async function handleLogout() {
    await fetch('/api/bff/auth/logout', {
      method: 'POST',
      headers: { 'x-csrf-token': csrfToken },
    });
    router.push('/login');
  }

  if (booting) {
    return (
      <main className="mx-auto flex min-h-screen max-w-6xl items-center justify-center p-8 text-sm text-neutral-600">
        Loading Twiggy Genie…
      </main>
    );
  }

  const isBusy = status === 'streaming' || status === 'submitted';

  return (
    <div className="min-h-screen bg-neutral-50">
      <header className="border-b border-neutral-200 bg-white">
        <div className="mx-auto flex max-w-6xl flex-wrap items-center justify-between gap-3 px-4 py-3">
          <div className="flex items-center gap-3">
            <span className="rounded-lg bg-orange-600 px-2.5 py-1 text-sm font-bold text-white">
              Twiggy Genie
            </span>
            {profile && (
              <div className="flex flex-wrap items-center gap-1.5 text-xs text-neutral-600">
                <span className="rounded-full bg-neutral-100 px-2.5 py-0.5 font-medium text-neutral-800">
                  {profile.city}
                </span>
                <span className="rounded-full bg-emerald-50 px-2.5 py-0.5 font-medium text-emerald-700">
                  {profile.diet}
                </span>
                {profile.allergens.length > 0 && (
                  <span className="rounded-full bg-amber-50 px-2.5 py-0.5 font-medium text-amber-800">
                    no {profile.allergens.join(', ')}
                  </span>
                )}
              </div>
            )}
          </div>

          <div className="flex items-center gap-2 text-xs">
            <button
              type="button"
              onClick={startNewChat}
              className="rounded-lg border border-neutral-300 px-3 py-1.5 font-medium text-neutral-700 hover:bg-neutral-50"
            >
              New Chat
            </button>
            <Link
              href="/settings"
              className="rounded-lg border border-neutral-300 px-3 py-1.5 font-medium text-neutral-700 hover:bg-neutral-50"
            >
              Settings & MCP Tokens
            </Link>
            <button
              type="button"
              onClick={() => {
                void handleLogout();
              }}
              className="rounded-lg border border-neutral-200 px-3 py-1.5 font-medium text-neutral-600 hover:bg-neutral-100"
            >
              Sign out
            </button>
          </div>
        </div>
      </header>

      <main className="mx-auto grid max-w-6xl grid-cols-1 gap-6 px-4 py-6 lg:grid-cols-12">
        <section className="flex min-h-[75vh] flex-col rounded-2xl border border-neutral-200 bg-white shadow-sm lg:col-span-8">
          {threads.length > 0 && (
            <div className="flex items-center gap-2 overflow-x-auto border-b border-neutral-100 px-4 py-2 text-xs">
              <span className="shrink-0 font-medium text-neutral-500">Chats:</span>
              {threads.slice(0, 6).map((t) => (
                <button
                  key={t.id}
                  type="button"
                  onClick={() => {
                    void selectThread(t.id);
                  }}
                  className={`shrink-0 rounded-full px-3 py-1 ${
                    activeThread?.id === t.id
                      ? 'bg-orange-100 font-semibold text-orange-800'
                      : 'bg-neutral-100 text-neutral-600 hover:bg-neutral-200'
                  }`}
                >
                  {t.title.slice(0, 28)}
                </button>
              ))}
            </div>
          )}

          <div className="flex-1 space-y-4 overflow-y-auto p-5">
            {messages.length === 0 && (
              <div className="rounded-2xl border border-dashed border-neutral-200 bg-neutral-50 p-6">
                <h2 className="text-lg font-semibold text-neutral-900">
                  What are you craving today?
                </h2>
                <p className="mt-1 text-sm text-neutral-600">
                  Genie searches restaurants over MCP, filters out allergens and incompatible diets
                  in domain code, and never places an order until you say yes.
                </p>
                <div className="mt-4 flex flex-wrap gap-2">
                  {STARTER_PROMPTS.map((prompt) => (
                    <button
                      key={prompt}
                      type="button"
                      onClick={() => {
                        void sendUserTurn(prompt);
                      }}
                      className="rounded-xl border border-neutral-300 bg-white px-3 py-2 text-xs font-medium text-neutral-700 hover:border-orange-400 hover:text-orange-700"
                    >
                      {prompt}
                    </button>
                  ))}
                </div>
              </div>
            )}

            {messages.map((msg) => {
              const isUser = msg.role === 'user';
              const textContent = msg.parts
                .filter(isTextUIPart)
                .map((p) => p.text)
                .join('\n');
              const liveTraces = uiMessageToToolTrace(msg);
              const traceEntries = liveTraces.length > 0 ? liveTraces : (savedTraces[msg.id] ?? []);

              return (
                <div
                  key={msg.id}
                  className={`flex flex-col ${isUser ? 'items-end' : 'items-start'}`}
                >
                  <div
                    className={`max-w-[85%] rounded-2xl px-4 py-3 text-sm whitespace-pre-wrap ${
                      isUser
                        ? 'bg-orange-600 text-white'
                        : 'border border-neutral-200 bg-neutral-50 text-neutral-900'
                    }`}
                  >
                    {textContent || (isBusy ? 'Thinking…' : '')}
                    {!isUser && <ToolTrace entries={traceEntries} />}
                  </div>
                </div>
              );
            })}

            {error && (
              <div className="rounded-xl border border-red-200 bg-red-50 px-4 py-3 text-xs text-red-700">
                {error.message}
              </div>
            )}
          </div>

          {activeThread?.pendingConfirmationId && (
            <div className="border-t border-amber-200 bg-amber-50 px-4 py-3">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <p className="text-xs font-medium text-amber-900">
                  {activeThread.pendingHighValue && !activeThread.highValueConfirmed
                    ? 'Order exceeds ₹2,000. Step 1 of 2: give first confirmation or reply "yes".'
                    : activeThread.pendingHighValue && activeThread.highValueConfirmed
                      ? 'High-value order (>₹2,000). Step 2 of 2: click to place order.'
                      : 'Order preview ready. Confirm to place your order.'}
                </p>
                {activeThread.pendingHighValue && !activeThread.highValueConfirmed ? (
                  <button
                    type="button"
                    disabled={isBusy}
                    onClick={() => {
                      void sendUserTurn('Yes, first confirmation for this order.', 'confirm');
                    }}
                    className="rounded-lg bg-amber-700 px-3 py-1.5 text-xs font-semibold text-white hover:bg-amber-800 disabled:opacity-50"
                  >
                    Give 1st Confirmation (&gt;₹2,000)
                  </button>
                ) : activeThread.pendingHighValue && activeThread.highValueConfirmed ? (
                  <button
                    type="button"
                    disabled={isBusy}
                    onClick={() => {
                      void sendUserTurn(
                        'Yes, I confirm placing this order above ₹2,000.',
                        'confirm_high_value',
                      );
                    }}
                    className="rounded-lg bg-orange-600 px-3 py-1.5 text-xs font-semibold text-white hover:bg-orange-700 disabled:opacity-50"
                  >
                    Final Confirm &amp; Place Order (&gt;₹2,000)
                  </button>
                ) : (
                  <button
                    type="button"
                    disabled={isBusy}
                    onClick={() => {
                      void sendUserTurn('Yes, confirm and place the order.', 'confirm');
                    }}
                    className="rounded-lg bg-orange-600 px-3 py-1.5 text-xs font-semibold text-white hover:bg-orange-700 disabled:opacity-50"
                  >
                    Confirm &amp; Place Order
                  </button>
                )}
              </div>
            </div>
          )}

          <form
            onSubmit={(e) => {
              void handleFormSubmit(e);
            }}
            className="flex items-center gap-2 border-t border-neutral-200 p-3"
          >
            <input
              type="text"
              value={inputText}
              onChange={(e) => {
                setInputText(e.target.value);
              }}
              placeholder="Ask Genie to order, swap dishes, or check your order…"
              className="flex-1 rounded-xl border border-neutral-300 px-4 py-2.5 text-sm focus:border-orange-500 focus:outline-none"
            />
            {isBusy ? (
              <button
                type="button"
                onClick={() => {
                  void stop();
                }}
                className="rounded-xl border border-neutral-300 px-4 py-2.5 text-sm font-semibold text-neutral-700 hover:bg-neutral-100"
              >
                Stop
              </button>
            ) : (
              <button
                type="submit"
                disabled={!inputText.trim()}
                className="rounded-xl bg-orange-600 px-5 py-2.5 text-sm font-semibold text-white hover:bg-orange-700 disabled:opacity-50"
              >
                Send
              </button>
            )}
          </form>
        </section>

        <aside className="flex flex-col gap-5 lg:col-span-4">
          <CartPanel
            cart={cart}
            loading={cartBusy}
            onUpdateQty={handleUpdateQty}
            onClearCart={handleClearCart}
          />
          {latestOrder && (
            <OrderTracker
              order={latestOrder}
              csrfToken={csrfToken}
              onOrderUpdated={(updated) => {
                setLatestOrder(updated);
              }}
            />
          )}
        </aside>
      </main>
    </div>
  );
}
