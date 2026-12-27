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
  ConfirmAction,
  GroupActiveOrderResponse,
  GroupOrderHostView,
  GroupSessionStatus,
  OrderResponse,
  ProfileResponse,
  ToolTraceEntryDto,
  WeatherSuggestionsResponse,
} from '@/lib/contracts';
import { formatRupees, readApiError } from '@/lib/client-api';
import {
  isTerminalOrderStatus,
  resolveTrackedOrder,
  shouldClearDismissal,
} from '@/lib/new-order';
import { ALLERGEN_LABELS, ORDER_STATUS_LABELS } from '@/lib/ui-labels';
import { CartPanel } from '@/components/CartPanel';
import { ChatFoodCards } from '@/components/ChatFoodCards';
import { DietBadge } from '@/components/FoodBadges';
import { MarkdownText } from '@/components/MarkdownText';
import { OrderTracker } from '@/components/OrderTracker';
import { ToolTrace } from '@/components/ToolTrace';
import {
  isSpeechRecognitionSupported,
  isSpeechSynthesisSupported,
  speakText,
  startVoiceRecognition,
  stopSpeaking,
  type VoiceCaptureController,
} from '@/lib/voice';

const STARTER_PROMPTS: readonly { icon: string; label: string; prompt: string }[] = [
  {
    icon: '🌶️',
    label: 'Spicy under ₹300 · ≤30m',
    prompt: 'Order something spicy under ₹300 that arrives in 30 minutes',
  },
  {
    icon: '🥗',
    label: 'Top-rated nearby picks',
    prompt: 'Show me popular vegetarian options nearby',
  },
  {
    icon: '⚡',
    label: 'Order my usual',
    prompt: 'What did I order recently? Suggest my usual or a great repeat!',
  },
  {
    icon: '🍮',
    label: 'Safe desserts under ₹150',
    prompt: 'What desserts under ₹150 are safe for me?',
  },
];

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
  const [slowBoot, setSlowBoot] = useState(false);
  const [csrfToken, setCsrfToken] = useState('');
  const [profile, setProfile] = useState<ProfileResponse | null>(null);
  const [cart, setCart] = useState<CartView | null>(null);
  const [cartBusy, setCartBusy] = useState(false);
  const [cartError, setCartError] = useState<string | null>(null);
  const [threads, setThreads] = useState<ChatThreadDto[]>([]);
  const [activeThread, setActiveThread] = useState<ChatThreadDto | null>(null);
  const [savedTraces, setSavedTraces] = useState<Record<string, ToolTraceEntryDto[]>>({});
  const [latestOrder, setLatestOrder] = useState<OrderResponse | null>(null);
  const [inputText, setInputText] = useState('');
  const [mobileSheetOpen, setMobileSheetOpen] = useState(false);
  const [voiceCaps, setVoiceCaps] = useState({ stt: false, tts: false });
  const [listening, setListening] = useState(false);
  const [voiceRepliesEnabled, setVoiceRepliesEnabled] = useState(false);
  const [speakingMsgId, setSpeakingMsgId] = useState<string | null>(null);
  const [voiceNotice, setVoiceNotice] = useState<string | null>(null);
  const [weather, setWeather] = useState<WeatherSuggestionsResponse | null>(null);
  const [showWeatherBar, setShowWeatherBar] = useState(false);
  const [groupSession, setGroupSession] = useState<GroupOrderHostView | null>(null);
  const [groupShareUrl, setGroupShareUrl] = useState<string | null>(null);
  const [groupBusy, setGroupBusy] = useState(false);
  const [groupCopied, setGroupCopied] = useState(false);
  const threadIdRef = useRef<string | undefined>(undefined);
  const csrfRef = useRef('');
  const messagesEndRef = useRef<HTMLDivElement | null>(null);
  const recognitionRef = useRef<VoiceCaptureController | null>(null);
  const lastSpokenMsgIdRef = useRef<string | null>(null);
  const manualMuteRef = useRef(false);
  const cartRef = useRef<CartView | null>(null);
  const lastConfirmedCartRef = useRef<CartView | null>(null);
  const latestOrderRef = useRef<OrderResponse | null>(null);
  const dismissedTerminalOrderIdRef = useRef<string | null>(null);
  const cartSeqRef = useRef(0);
  const cartInFlightRef = useRef(0);
  const pendingQtyByDishRef = useRef<Map<string, number>>(new Map());
  const cartQueueRef = useRef<Promise<void>>(Promise.resolve());

  useEffect(() => {
    cartRef.current = cart;
  }, [cart]);

  useEffect(() => {
    latestOrderRef.current = latestOrder;
  }, [latestOrder]);

  useEffect(() => {
    csrfRef.current = csrfToken;
  }, [csrfToken]);

  const refreshSidebarState = useCallback(async (threadIdToLoad?: string) => {
    const [cartRes, ordersRes, threadsRes, groupRes] = await Promise.all([
      fetch('/api/bff/cart'),
      fetch('/api/bff/orders'),
      fetch('/api/bff/chat/threads'),
      fetch('/api/bff/group-orders/active'),
    ]);
    if (cartRes.ok && cartInFlightRef.current === 0) {
      const freshCart = (await cartRes.json()) as CartView;
      lastConfirmedCartRef.current = freshCart;
      cartRef.current = freshCart;
      setCart(freshCart);
    }
    if (ordersRes.ok) {
      const ordersData = (await ordersRes.json()) as { orders: OrderResponse[] };
      const newest = ordersData.orders[0] ?? null;
      if (shouldClearDismissal(newest, dismissedTerminalOrderIdRef.current)) {
        dismissedTerminalOrderIdRef.current = null;
      }
      setLatestOrder(resolveTrackedOrder(newest, dismissedTerminalOrderIdRef.current));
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
    if (groupRes.ok) {
      const gData = (await groupRes.json()) as GroupActiveOrderResponse;
      setGroupSession(gData.session);
      if (!gData.session) {
        setGroupShareUrl(null);
      } else if (typeof window !== 'undefined') {
        const savedUrl = window.localStorage.getItem(`tg_group_link_${gData.session.sessionId}`);
        if (savedUrl) {
          setGroupShareUrl(savedUrl);
        }
      }
    }
  }, []);

  const transport = useMemo(
    () =>
      new DefaultChatTransport({
        api: '/api/chat',
        fetch: async (url, init) => {
          const headers = new Headers(init?.headers);
          if (csrfRef.current) {
            headers.set('x-csrf-token', csrfRef.current);
          }
          const res = await fetch(url, { ...init, headers });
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
    const slowTimer = setTimeout(() => {
      setSlowBoot(true);
    }, 3500);

    async function bootstrap() {
      try {
        const meRes = await fetch('/api/bff/auth/me');
        if (!meRes.ok) {
          router.push('/login');
          return;
        }
        const me = (await meRes.json()) as { csrfToken: string | null };
        const tok = me.csrfToken ?? '';
        csrfRef.current = tok;
        setCsrfToken(tok);

        const [profRes, weatherRes] = await Promise.all([
          fetch('/api/bff/profile'),
          fetch('/api/bff/weather/suggestions'),
        ]);
        if (profRes.ok) {
          setProfile((await profRes.json()) as ProfileResponse);
        }
        if (weatherRes.ok) {
          setWeather((await weatherRes.json()) as WeatherSuggestionsResponse);
        }

        await refreshSidebarState();
        setBooting(false);
      } catch {
        setSlowBoot(true);
      } finally {
        clearTimeout(slowTimer);
      }
    }
    void bootstrap();
    return () => {
      clearTimeout(slowTimer);
      recognitionRef.current?.abort();
      stopSpeaking();
    };
  }, [router, refreshSidebarState]);

  useEffect(() => {
    setVoiceCaps({
      stt: isSpeechRecognitionSupported(),
      tts: isSpeechSynthesisSupported(),
    });
  }, []);

  useEffect(() => {
    messagesEndRef.current?.scrollIntoView({ behavior: 'smooth', block: 'end' });
  }, [messages.length, status]);

  useEffect(() => {
    if (!voiceRepliesEnabled || !voiceCaps.tts || status !== 'ready') {
      return;
    }
    const lastAssistant = [...messages].reverse().find((m) => m.role === 'assistant');
    if (!lastAssistant || lastAssistant.id === lastSpokenMsgIdRef.current) {
      return;
    }
    const text = lastAssistant.parts
      .filter(isTextUIPart)
      .map((p) => p.text)
      .join(' ')
      .trim();
    if (!text) {
      return;
    }
    lastSpokenMsgIdRef.current = lastAssistant.id;
    speakText(text, {
      onStart: () => setSpeakingMsgId(lastAssistant.id),
      onEnd: () => setSpeakingMsgId((cur) => (cur === lastAssistant.id ? null : cur)),
    });
  }, [messages, status, voiceRepliesEnabled, voiceCaps.tts]);

  useEffect(() => {
    if (!groupSession || groupSession.status !== 'OPEN') {
      return;
    }
    const timer = setInterval(() => {
      if ((typeof document !== 'undefined' && document.hidden) || cartInFlightRef.current > 0) {
        return;
      }
      const pollSeq = cartSeqRef.current;
      const baseVersion = cartRef.current?.version ?? 0;
      void fetch('/api/bff/cart').then(async (res) => {
        if (res.ok && cartInFlightRef.current === 0 && pollSeq === cartSeqRef.current) {
          const latest = (await res.json()) as CartView;
          if (latest.version >= baseVersion) {
            lastConfirmedCartRef.current = latest;
            cartRef.current = latest;
            setCart(latest);
          }
        }
      });
    }, 5000);
    return () => clearInterval(timer);
  }, [groupSession]);

  const handleOrderUpdated = useCallback((updated: OrderResponse) => {
    if (
      dismissedTerminalOrderIdRef.current &&
      updated.id === dismissedTerminalOrderIdRef.current &&
      isTerminalOrderStatus(updated.status)
    ) {
      return;
    }
    setLatestOrder(updated);
  }, []);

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
    const lastOldAssistant = [...data.messages].reverse().find((m) => m.role === 'assistant');
    lastSpokenMsgIdRef.current = lastOldAssistant?.id ?? null;
    stopSpeaking();
    setSpeakingMsgId(null);
    setMessages(data.messages.map(dtoToUiMessage));
  }

  function startNewChat() {
    threadIdRef.current = undefined;
    setActiveThread(null);
    setSavedTraces({});
    lastSpokenMsgIdRef.current = null;
    recognitionRef.current?.abort();
    setListening(false);
    stopSpeaking();
    setSpeakingMsgId(null);
    setMessages([]);
  }

  async function startNewOrder() {
    void stop();
    startNewChat();
    setInputText('');
    setCartError(null);
    setMobileSheetOpen(false);
    let currentOrder = latestOrderRef.current;
    if (currentOrder && !isTerminalOrderStatus(currentOrder.status)) {
      const latestRes = await fetch(`/api/bff/orders/${currentOrder.id}`);
      if (latestRes.ok) {
        currentOrder = (await latestRes.json()) as OrderResponse;
        latestOrderRef.current = currentOrder;
      }
    }
    if (currentOrder && isTerminalOrderStatus(currentOrder.status)) {
      dismissedTerminalOrderIdRef.current = currentOrder.id;
      setLatestOrder(null);
    } else if (currentOrder) {
      setLatestOrder(currentOrder);
    }
    if ((cartRef.current?.items.length ?? 0) > 0) {
      await handleClearCart();
    }
  }

  const sendUserTurn = useCallback(
    async (text: string, confirmAction?: ConfirmAction) => {
      const trimmed = text.trim();
      if (!trimmed || status === 'streaming' || status === 'submitted') {
        return;
      }
      setInputText('');
      setVoiceNotice(null);
      stopSpeaking();
      setSpeakingMsgId(null);
      await sendMessage(
        { text: trimmed },
        {
          body: {
            ...(threadIdRef.current ? { threadId: threadIdRef.current } : {}),
            ...(confirmAction ? { confirmAction } : {}),
          },
        },
      );
    },
    [sendMessage, status],
  );

  function toggleVoiceReplies() {
    if (!voiceCaps.tts) {
      setVoiceNotice('Spoken replies are not supported in this browser.');
      return;
    }
    if (voiceRepliesEnabled) {
      manualMuteRef.current = true;
      setVoiceRepliesEnabled(false);
      stopSpeaking();
      setSpeakingMsgId(null);
    } else {
      manualMuteRef.current = false;
      setVoiceRepliesEnabled(true);
      setVoiceNotice(null);
    }
  }

  function handleMicToggle() {
    if (listening) {
      recognitionRef.current?.stop();
      return;
    }
    if (!voiceCaps.stt) {
      setVoiceNotice('Voice input requires Chrome or Edge.');
      return;
    }
    if (typeof window !== 'undefined' && !window.isSecureContext) {
      setVoiceNotice('Voice input requires an HTTPS connection or localhost.');
      return;
    }
    stopSpeaking();
    setSpeakingMsgId(null);
    setVoiceNotice(null);
    if (!manualMuteRef.current && voiceCaps.tts) {
      setVoiceRepliesEnabled(true);
    }
    setListening(true);
    recognitionRef.current = startVoiceRecognition({
      lang: 'en-IN',
      onInterim: (transcript) => {
        setInputText(transcript);
      },
      onFinal: (transcript) => {
        setListening(false);
        setInputText(transcript);
        void sendUserTurn(transcript);
      },
      onError: (code) => {
        setListening(false);
        if (code === 'not-allowed' || code === 'service-not-allowed') {
          setVoiceNotice(
            'Microphone access is blocked by your browser or OS settings. Allow mic access and retry.',
          );
        } else if (code === 'audio-capture') {
          setVoiceNotice('No active microphone detected. Connect a mic and retry.');
        } else if (code === 'no-speech') {
          setVoiceNotice('Did not hear speech — tap the mic and speak closer to your microphone.');
        } else if (code !== 'aborted') {
          setVoiceNotice(`Voice input issue (${code}). Type your order or retry.`);
        }
      },
      onEnd: () => {
        setListening(false);
      },
    });
  }

  async function handleFormSubmit(e: SubmitEvent<HTMLFormElement>) {
    e.preventDefault();
    await sendUserTurn(inputText);
  }

  function applyOptimisticCartQty(
    current: CartView | null,
    dishId: string,
    quantity: number,
  ): CartView | null {
    if (!current) {
      return null;
    }
    const existing = current.items.find((i) => i.dishId === dishId);
    if (!existing) {
      return null;
    }
    const nextItems =
      quantity <= 0
        ? current.items.filter((i) => i.dishId !== dishId)
        : current.items.map((i) =>
            i.dishId === dishId
              ? { ...i, quantity, lineTotalPaise: i.unitPricePaise * quantity }
              : i,
          );
    if (nextItems.length === 0) {
      return {
        ...current,
        restaurantId: null,
        restaurantName: null,
        items: [],
        totalPaise: 0,
        etaMinutes: null,
        maxTotalPaise: null,
        warnings: [],
      };
    }
    const nextTotal = nextItems.reduce((sum, i) => sum + i.lineTotalPaise, 0);
    const nextWarnings: string[] = [];
    if (profile?.defaultBudgetPaise != null && nextTotal > profile.defaultBudgetPaise) {
      nextWarnings.push(
        `Cart total ₹${Math.floor(nextTotal / 100)} exceeds your profile budget of ₹${Math.floor(profile.defaultBudgetPaise / 100)}.`,
      );
    }
    if (nextTotal > 200_000) {
      nextWarnings.push('Order exceeds ₹2,000 and will require a second confirmation.');
    }
    return {
      ...current,
      items: nextItems,
      totalPaise: nextTotal,
      warnings: nextWarnings,
    };
  }

  async function handleUpdateQty(dishId: string, quantity: number) {
    setCartError(null);
    const seq = ++cartSeqRef.current;
    cartInFlightRef.current += 1;
    pendingQtyByDishRef.current.set(dishId, seq);
    const prevSnapshot = cartRef.current;
    const optimistic = applyOptimisticCartQty(prevSnapshot, dishId, quantity);
    const isBrandNewAdd = optimistic === null && quantity > 0;
    if (optimistic !== null) {
      cartRef.current = optimistic;
      setCart(optimistic);
    }
    if (isBrandNewAdd) {
      setCartBusy(true);
    }
    setActiveThread((cur) =>
      cur && cur.pendingConfirmationId
        ? { ...cur, pendingConfirmationId: null, pendingHighValue: false, highValueConfirmed: false }
        : cur,
    );

    const task = cartQueueRef.current.then(async () => {
      try {
        if (pendingQtyByDishRef.current.get(dishId) !== seq) {
          return;
        }
        const res = await fetch('/api/bff/cart/items', {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'x-csrf-token': csrfRef.current,
          },
          body: JSON.stringify({ dishId, quantity }),
        });
        if (res.ok) {
          const serverCart = (await res.json()) as CartView;
          lastConfirmedCartRef.current = serverCart;
          if (seq === cartSeqRef.current) {
            cartRef.current = serverCart;
            setCart(serverCart);
          }
        } else {
          const msg = await readApiError(res, 'Could not update basket item.');
          if (seq === cartSeqRef.current) {
            const safeSnapshot = lastConfirmedCartRef.current ?? prevSnapshot;
            cartRef.current = safeSnapshot;
            setCart(safeSnapshot);
            setCartError(msg);
          }
        }
      } catch {
        if (seq === cartSeqRef.current) {
          const safeSnapshot = lastConfirmedCartRef.current ?? prevSnapshot;
          cartRef.current = safeSnapshot;
          setCart(safeSnapshot);
          setCartError('Could not reach server to update basket. Please retry.');
        }
      } finally {
        cartInFlightRef.current = Math.max(0, cartInFlightRef.current - 1);
        if (isBrandNewAdd && seq === cartSeqRef.current) {
          setCartBusy(false);
        }
      }
    });
    cartQueueRef.current = task;
    await task;
  }

  async function handleClearCart() {
    setCartError(null);
    const seq = ++cartSeqRef.current;
    cartInFlightRef.current += 1;
    pendingQtyByDishRef.current.clear();
    const prevSnapshot = cartRef.current;
    if (prevSnapshot) {
      const emptyCart: CartView = {
        ...prevSnapshot,
        restaurantId: null,
        restaurantName: null,
        items: [],
        totalPaise: 0,
        etaMinutes: null,
        maxTotalPaise: null,
        warnings: [],
      };
      cartRef.current = emptyCart;
      setCart(emptyCart);
    }
    setActiveThread((cur) =>
      cur && cur.pendingConfirmationId
        ? { ...cur, pendingConfirmationId: null, pendingHighValue: false, highValueConfirmed: false }
        : cur,
    );

    const task = cartQueueRef.current.then(async () => {
      try {
        const res = await fetch('/api/bff/cart', {
          method: 'DELETE',
          headers: { 'x-csrf-token': csrfRef.current },
        });
        if (res.ok) {
          const serverCart = (await res.json()) as CartView;
          lastConfirmedCartRef.current = serverCart;
          if (seq === cartSeqRef.current) {
            cartRef.current = serverCart;
            setCart(serverCart);
          }
        } else {
          const msg = await readApiError(res, 'Could not update basket item.');
          if (seq === cartSeqRef.current) {
            const safeSnapshot = lastConfirmedCartRef.current ?? prevSnapshot;
            cartRef.current = safeSnapshot;
            setCart(safeSnapshot);
            setCartError(msg);
          }
        }
      } catch {
        if (seq === cartSeqRef.current) {
          const safeSnapshot = lastConfirmedCartRef.current ?? prevSnapshot;
          cartRef.current = safeSnapshot;
          setCart(safeSnapshot);
          setCartError('Could not clear basket. Please retry.');
        }
      } finally {
        cartInFlightRef.current = Math.max(0, cartInFlightRef.current - 1);
      }
    });
    cartQueueRef.current = task;
    await task;
  }

  async function handleCreateGroupLink() {
    setGroupBusy(true);
    setCartError(null);
    try {
      const res = await fetch('/api/bff/group-orders', {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          'x-csrf-token': csrfRef.current,
        },
        body: JSON.stringify({ title: 'Group Order' }),
      });
      if (!res.ok) {
        setCartError(await readApiError(res, 'Could not create group link.'));
        return;
      }
      const created = (await res.json()) as GroupOrderHostView;
      setGroupSession(created);
      if (created.shareToken && typeof window !== 'undefined') {
        const shareUrl = `${window.location.origin}/group/${created.shareToken}`;
        window.localStorage.setItem(`tg_group_link_${created.sessionId}`, shareUrl);
        setGroupShareUrl(shareUrl);
        try {
          await navigator.clipboard?.writeText(shareUrl);
          setGroupCopied(true);
          setTimeout(() => setGroupCopied(false), 2500);
        } catch {
          // Clipboard may require manual copy in restricted frames
        }
      }
    } catch {
      setCartError('Could not create group order link.');
    } finally {
      setGroupBusy(false);
    }
  }

  async function handleCopyGroupLink() {
    if (!groupShareUrl) {
      return;
    }
    try {
      await navigator.clipboard?.writeText(groupShareUrl);
      setGroupCopied(true);
      setTimeout(() => setGroupCopied(false), 2500);
    } catch {
      setCartError(`Share this link: ${groupShareUrl}`);
    }
  }

  async function handleUpdateGroupStatus(nextStatus: GroupSessionStatus) {
    if (!groupSession) {
      return;
    }
    setGroupBusy(true);
    setCartError(null);
    try {
      const res = await fetch(`/api/bff/group-orders/${encodeURIComponent(groupSession.sessionId)}`, {
        method: 'PATCH',
        headers: {
          'content-type': 'application/json',
          'x-csrf-token': csrfRef.current,
        },
        body: JSON.stringify({ status: nextStatus }),
      });
      if (!res.ok) {
        setCartError(await readApiError(res, 'Could not update group link status.'));
        return;
      }
      const updated = (await res.json()) as GroupOrderHostView;
      if (updated.status === 'CLOSED') {
        if (typeof window !== 'undefined') {
          window.localStorage.removeItem(`tg_group_link_${updated.sessionId}`);
        }
        setGroupSession(null);
        setGroupShareUrl(null);
      } else {
        setGroupSession(updated);
      }
    } catch {
      setCartError('Could not update group order link.');
    } finally {
      setGroupBusy(false);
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
      <div className="min-h-screen bg-[#FAFAF8]">
        <div className="h-14 border-b border-stone-200 bg-white px-4" />
        <div className="mx-auto grid max-w-6xl grid-cols-1 gap-5 p-4 lg:grid-cols-12">
          <div className="h-[72vh] animate-pulse rounded-2xl border border-stone-200 bg-white p-6 lg:col-span-8">
            <div className="h-6 w-48 rounded-lg bg-stone-200" />
            <div className="mt-4 h-4 w-72 rounded bg-stone-100" />
            <div className="mt-6 grid grid-cols-2 gap-3">
              <div className="h-12 rounded-xl bg-stone-100" />
              <div className="h-12 rounded-xl bg-stone-100" />
            </div>
          </div>
          <div className="h-64 animate-pulse rounded-2xl border border-stone-200 bg-white p-5 lg:col-span-4" />
        </div>
        {slowBoot && (
          <div className="mt-2 text-center text-xs text-stone-500">
            Waking kitchen concierge…{' '}
            <Link href="/login" className="font-semibold text-[#EA4C14] hover:underline">
              Sign in instead →
            </Link>
          </div>
        )}
      </div>
    );
  }

  const isBusy = status === 'streaming' || status === 'submitted';
  const itemCount = cart?.items.reduce((sum, i) => sum + i.quantity, 0) ?? 0;

  return (
    <div className="flex min-h-screen flex-col bg-[#FAFAF8] lg:h-screen lg:overflow-hidden">
      <header className="shrink-0 border-b border-stone-200 bg-white">
        <div className="mx-auto flex h-14 max-w-6xl items-center justify-between gap-2 px-3 sm:gap-3 sm:px-4">
          <div className="flex min-w-0 items-center gap-2 sm:gap-2.5">
            <span className="inline-flex shrink-0 items-center gap-1.5 rounded-xl bg-[#EA4C14] px-2.5 py-1 text-xs font-extrabold tracking-tight text-white shadow-sm">
              <span className="sm:hidden">Genie</span>
              <span className="hidden sm:inline">Twiggy Genie</span>
            </span>
            {profile && (
              <Link
                href="/settings"
                className="flex min-w-0 shrink items-center gap-1.5 rounded-full border border-stone-200 bg-[#FAFAF8] px-2.5 py-1 text-xs hover:border-stone-300"
              >
                <span className="truncate font-semibold text-stone-800">{profile.city}</span>
                <span className="hidden text-stone-300 sm:inline">|</span>
                <span className="hidden shrink-0 sm:inline-flex">
                  <DietBadge diet={profile.diet} />
                </span>
                {profile.allergens.length > 0 && (
                  <span className="hidden truncate text-[11px] font-medium text-amber-800 md:inline">
                    · No {profile.allergens.map((a) => ALLERGEN_LABELS[a] ?? a).join(', ')}
                  </span>
                )}
              </Link>
            )}
          </div>

          <div className="flex shrink-0 items-center gap-1.5 text-xs sm:gap-2">
            {weather && (
              <button
                type="button"
                onClick={() => setShowWeatherBar((prev) => !prev)}
                title="Show 5 weather & time-of-day food suggestions"
                className={`hidden items-center gap-1 rounded-xl border px-2.5 py-1.5 font-semibold transition md:inline-flex ${
                  showWeatherBar
                    ? 'border-[#EA4C14] bg-orange-50 text-[#EA4C14]'
                    : 'border-stone-200 bg-white text-stone-700 hover:bg-stone-50'
                }`}
              >
                <span>{weather.weatherIcon}</span>
                <span className="tabular-nums">{weather.tempC}°C</span>
                <span className="text-stone-400">·</span>
                <span>Weather Picks</span>
              </button>
            )}
            {voiceCaps.tts && (
              <button
                type="button"
                aria-pressed={voiceRepliesEnabled}
                onClick={toggleVoiceReplies}
                title={
                  voiceRepliesEnabled
                    ? 'Spoken replies on (click to mute)'
                    : 'Enable spoken replies'
                }
                className={`rounded-xl border px-2.5 py-1.5 font-semibold transition sm:px-3 ${
                  voiceRepliesEnabled
                    ? 'border-[#EA4C14] bg-orange-50 text-[#EA4C14]'
                    : 'border-stone-200 bg-white text-stone-700 hover:bg-stone-50'
                }`}
              >
                <span className="sm:hidden">{voiceRepliesEnabled ? '🔊' : '🔇'}</span>
                <span className="hidden sm:inline">
                  {voiceRepliesEnabled ? '🔊 Voice On' : '🔇 Voice Off'}
                </span>
              </button>
            )}
            <button
              type="button"
              onClick={() => {
                void startNewOrder();
              }}
              className="rounded-xl border border-stone-200 bg-white px-2.5 py-1.5 font-semibold text-stone-700 hover:bg-stone-50 sm:px-3"
            >
              <span className="sm:hidden">+ New</span>
              <span className="hidden sm:inline">+ New Order</span>
            </button>
            <Link
              href="/settings"
              className="rounded-xl border border-stone-200 bg-white px-2.5 py-1.5 font-semibold text-stone-700 hover:bg-stone-50 sm:px-3"
            >
              Profile
            </Link>
            <button
              type="button"
              onClick={() => {
                void handleLogout();
              }}
              className="hidden rounded-xl px-2.5 py-1.5 font-medium text-stone-500 hover:bg-stone-100 hover:text-stone-800 sm:inline-flex"
            >
              Sign out
            </button>
          </div>
        </div>
      </header>

      <main className="mx-auto grid w-full max-w-6xl flex-1 grid-cols-1 gap-5 px-4 py-4 pb-20 lg:min-h-0 lg:grid-cols-12 lg:pb-4">
        <section className="flex min-h-[68vh] flex-col overflow-hidden rounded-2xl border border-stone-200 bg-white shadow-[0_1px_4px_rgba(0,0,0,0.04)] lg:col-span-8 lg:min-h-0">
          {threads.length > 0 && (
            <div className="flex shrink-0 items-center gap-2 overflow-x-auto border-b border-stone-100 bg-[#FAFAF8]/60 px-4 py-2 text-xs">
              <span className="shrink-0 font-semibold text-stone-400">Recent:</span>
              {threads.slice(0, 6).map((t) => (
                <button
                  key={t.id}
                  type="button"
                  title={t.title}
                  onClick={() => {
                    void selectThread(t.id);
                  }}
                  className={`max-w-[165px] shrink-0 truncate rounded-full px-3 py-1 transition ${
                    activeThread?.id === t.id
                      ? 'bg-orange-100 font-semibold text-[#EA4C14]'
                      : 'bg-white text-stone-600 ring-1 ring-stone-200 hover:bg-stone-100'
                  }`}
                >
                  {t.title}
                </button>
              ))}
            </div>
          )}

          <div className="flex-1 space-y-4 overflow-y-auto p-4 pb-6 sm:p-5">
            {messages.length === 0 && (
              <div className="flex h-full min-h-[300px] items-center justify-center">
                <div className="w-full max-w-xl rounded-2xl border border-orange-100 bg-gradient-to-b from-orange-50/60 to-white p-5 sm:p-6">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="rounded-full bg-orange-100 px-2.5 py-0.5 text-[11px] font-bold text-[#EA4C14]">
                      AI Food Concierge
                    </span>
                    {profile && (
                      <span className="text-[11px] font-medium text-stone-500">
                        Delivering in {profile.city}
                      </span>
                    )}
                    {weather && (
                      <span className="rounded-full border border-stone-200 bg-white px-2.5 py-0.5 text-[11px] font-semibold text-stone-700">
                        {weather.weatherIcon} {weather.tempC}°C · {weather.conditionLabel} ·{' '}
                        {weather.timeLabel}
                      </span>
                    )}
                  </div>
                  <h1 className="mt-2 text-xl font-extrabold tracking-tight text-stone-900">
                    What are you craving today?
                  </h1>
                  <p className="mt-1 text-xs leading-relaxed text-stone-600 sm:text-sm">
                    Every pick is automatically checked against your dietary and allergen
                    preferences, and nothing is placed until you confirm.
                  </p>
                  <div className="mt-4 grid grid-cols-1 gap-2 sm:grid-cols-2">
                    {STARTER_PROMPTS.map((item) => (
                      <button
                        key={item.label}
                        type="button"
                        onClick={() => {
                          void sendUserTurn(item.prompt);
                        }}
                        className="flex items-center gap-2.5 rounded-xl border border-stone-200 bg-white px-3.5 py-2.5 text-left text-xs font-semibold text-stone-800 shadow-[0_1px_2px_rgba(0,0,0,0.03)] transition hover:border-[#EA4C14] hover:bg-orange-50/40"
                      >
                        <span className="text-base" aria-hidden="true">
                          {item.icon}
                        </span>
                        <span>{item.label}</span>
                      </button>
                    ))}
                  </div>
                  {weather && weather.suggestions.length > 0 && (
                    <div className="mt-4 border-t border-stone-200/80 pt-3.5">
                      <div className="mb-2 flex items-center justify-between">
                        <span className="text-[11px] font-bold tracking-wide text-stone-500 uppercase">
                          Weather &amp; Time Picks ({weather.city})
                        </span>
                        <span className="text-[11px] font-medium text-stone-400">
                          5 mood picks
                        </span>
                      </div>
                      <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
                        {weather.suggestions.map((w) => (
                          <button
                            key={w.id}
                            type="button"
                            onClick={() => {
                              void sendUserTurn(w.prompt);
                            }}
                            className={`flex items-start gap-2.5 rounded-xl border px-3 py-2 text-left transition hover:border-[#EA4C14] hover:bg-orange-50/40 ${
                              w.isRecommendedNow
                                ? 'border-orange-300 bg-orange-50/60 sm:col-span-2'
                                : 'border-stone-200 bg-white'
                            }`}
                          >
                            <span className="mt-0.5 text-base" aria-hidden="true">
                              {w.icon}
                            </span>
                            <span className="min-w-0 flex-1">
                              <span className="flex items-center gap-1.5 text-xs font-bold text-stone-900">
                                <span className="truncate">{w.title}</span>
                                {w.isRecommendedNow && (
                                  <span className="shrink-0 rounded-full bg-[#EA4C14] px-1.5 py-0.5 text-[9px] font-extrabold text-white">
                                    NOW
                                  </span>
                                )}
                              </span>
                              <span className="mt-0.5 block truncate text-[11px] text-stone-500">
                                {w.subtitle}
                              </span>
                            </span>
                          </button>
                        ))}
                      </div>
                    </div>
                  )}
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

              if (!isUser && !textContent.trim() && traceEntries.length === 0 && !isBusy) {
                return null;
              }

              return (
                <div
                  key={msg.id}
                  className={`flex flex-col ${isUser ? 'items-end' : 'items-start'}`}
                >
                  <div
                    className={`max-w-[90%] rounded-2xl px-4 py-3 sm:max-w-[82%] ${
                      isUser
                        ? 'rounded-br-sm bg-[#EA4C14] text-sm font-medium text-white shadow-sm'
                        : 'rounded-bl-sm border border-stone-200 bg-[#FAFAF8] text-stone-900'
                    }`}
                  >
                    {isUser ? (
                      <p className="whitespace-pre-wrap leading-relaxed">{textContent}</p>
                    ) : (
                      <>
                        {textContent ? (
                          <MarkdownText content={textContent} />
                        ) : traceEntries.length === 0 && isBusy ? (
                          <p className="flex items-center gap-2 text-xs font-medium text-stone-500">
                            <span className="inline-block h-2 w-2 animate-pulse rounded-full bg-[#EA4C14]" />
                            Checking safe menus near you…
                          </p>
                        ) : null}
                        <ChatFoodCards
                          traces={traceEntries}
                          cart={cart}
                          cartBusy={cartBusy}
                          onUpdateQty={handleUpdateQty}
                          onBrowseMenu={(restName, restId) => {
                            void sendUserTurn(`Show me safe menu dishes from ${restName} (${restId})`);
                          }}
                          onOpenOrderTracker={() => setMobileSheetOpen(true)}
                        />
                        {!textContent && traceEntries.length > 0 && isBusy && (
                          <p className="mt-2 flex items-center gap-2 text-[11px] font-medium text-stone-500">
                            <span className="inline-block h-1.5 w-1.5 animate-pulse rounded-full bg-[#EA4C14]" />
                            Updating your order…
                          </p>
                        )}
                        <ToolTrace entries={traceEntries} />
                        {voiceCaps.tts && textContent.trim().length > 0 && !isBusy && (
                          <div className="mt-2 flex justify-end">
                            <button
                              type="button"
                              onClick={() => {
                                if (speakingMsgId === msg.id) {
                                  stopSpeaking();
                                  setSpeakingMsgId(null);
                                } else {
                                  speakText(textContent, {
                                    onStart: () => setSpeakingMsgId(msg.id),
                                    onEnd: () =>
                                      setSpeakingMsgId((cur) => (cur === msg.id ? null : cur)),
                                  });
                                }
                              }}
                              className="inline-flex items-center gap-1 rounded-lg border border-stone-200 bg-white px-2 py-0.5 text-[11px] font-medium text-stone-600 transition hover:border-stone-300 hover:text-stone-900"
                            >
                              {speakingMsgId === msg.id ? '⏹ Stop audio' : '🔊 Listen'}
                            </button>
                          </div>
                        )}
                      </>
                    )}
                  </div>
                </div>
              );
            })}

            {error && (
              <div className="rounded-xl border border-red-200 bg-red-50 px-4 py-3 text-xs text-red-700">
                {error.message}
              </div>
            )}
            <div ref={messagesEndRef} />
          </div>

          {activeThread?.pendingConfirmationId && (
            <div className="shrink-0 border-t border-amber-200 bg-amber-50/90 px-4 py-3">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <p className="text-xs font-semibold text-amber-950">
                  {activeThread.pendingHighValue && !activeThread.highValueConfirmed
                    ? 'Order is above ₹2,000 (Step 1 of 2): give first confirmation to proceed.'
                    : activeThread.pendingHighValue && activeThread.highValueConfirmed
                      ? 'High-value safeguard (Step 2 of 2): confirm once more to place order.'
                      : 'Ready to place your order? Confirm to send it to the kitchen.'}
                </p>
                {activeThread.pendingHighValue && !activeThread.highValueConfirmed ? (
                  <button
                    type="button"
                    disabled={isBusy}
                    onClick={() => {
                      void sendUserTurn('Yes, first confirmation for this order.', 'confirm');
                    }}
                    className="rounded-xl bg-amber-700 px-3.5 py-2 text-xs font-bold text-white shadow-sm hover:bg-amber-800 disabled:opacity-50"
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
                    className="rounded-xl bg-[#EA4C14] px-3.5 py-2 text-xs font-bold text-white shadow-sm hover:bg-[#D13F0C] disabled:opacity-50"
                  >
                    Final Confirm &amp; Place Order
                  </button>
                ) : (
                  <button
                    type="button"
                    disabled={isBusy}
                    onClick={() => {
                      void sendUserTurn('Yes, confirm and place the order.', 'confirm');
                    }}
                    className="rounded-xl bg-[#EA4C14] px-4 py-2 text-xs font-bold text-white shadow-sm hover:bg-[#D13F0C] disabled:opacity-50"
                  >
                    Confirm &amp; Place Order
                  </button>
                )}
              </div>
            </div>
          )}

          {showWeatherBar && weather && weather.suggestions.length > 0 && (
            <div className="flex shrink-0 items-center gap-2 overflow-x-auto border-t border-stone-200 bg-[#FAFAF8] px-3 py-2 text-xs">
              <span className="shrink-0 font-bold text-stone-500">
                {weather.weatherIcon} {weather.tempC}°C:
              </span>
              {weather.suggestions.map((w) => (
                <button
                  key={w.id}
                  type="button"
                  onClick={() => {
                    setShowWeatherBar(false);
                    void sendUserTurn(w.prompt);
                  }}
                  className="shrink-0 rounded-full border border-stone-200 bg-white px-2.5 py-1 text-[11px] font-semibold text-stone-800 hover:border-[#EA4C14] hover:bg-orange-50"
                >
                  {w.icon} {w.title}
                </button>
              ))}
            </div>
          )}

          {(listening || voiceNotice) && (
            <div
              className={`flex shrink-0 items-center justify-between border-t px-4 py-1.5 text-xs ${
                listening
                  ? 'border-orange-200 bg-orange-50 font-medium text-[#EA4C14]'
                  : 'border-amber-200 bg-amber-50 text-amber-900'
              }`}
            >
              <span className="flex items-center gap-2">
                {listening && (
                  <span className="inline-block h-2 w-2 animate-ping rounded-full bg-[#EA4C14]" />
                )}
                {listening
                  ? 'Recording… pause anytime — click the mic button again when done'
                  : voiceNotice}
              </span>
              {voiceNotice && !listening && (
                <button
                  type="button"
                  onClick={() => setVoiceNotice(null)}
                  className="ml-2 font-semibold text-amber-800 hover:underline"
                >
                  Dismiss
                </button>
              )}
            </div>
          )}

          <form
            onSubmit={(e) => {
              void handleFormSubmit(e);
            }}
            className="flex shrink-0 items-center gap-2 border-t border-stone-200 bg-white p-3"
          >
            <button
              type="button"
              onClick={handleMicToggle}
              disabled={isBusy}
              aria-label={listening ? 'Stop listening' : 'Speak your order'}
              title={
                listening
                  ? 'Stop listening'
                  : voiceCaps.stt
                    ? 'Order by voice'
                    : 'Voice input requires Chrome or Edge'
              }
              className={`inline-flex h-10 w-10 shrink-0 items-center justify-center rounded-xl border text-sm transition disabled:opacity-45 ${
                listening
                  ? 'animate-pulse border-[#EA4C14] bg-[#EA4C14] text-white shadow-sm'
                  : 'border-stone-300 bg-[#FAFAF8] text-stone-700 hover:border-[#EA4C14] hover:text-[#EA4C14]'
              }`}
            >
              {listening ? (
                <svg viewBox="0 0 24 24" className="h-4 w-4 fill-current" aria-hidden="true">
                  <rect x="6" y="6" width="12" height="12" rx="2" />
                </svg>
              ) : (
                <svg
                  viewBox="0 0 24 24"
                  className="h-4 w-4 fill-none stroke-current"
                  strokeWidth="2"
                  strokeLinecap="round"
                  strokeLinejoin="round"
                  aria-hidden="true"
                >
                  <path d="M12 2a3 3 0 0 0-3 3v7a3 3 0 0 0 6 0V5a3 3 0 0 0-3-3Z" />
                  <path d="M19 10v2a7 7 0 0 1-14 0v-2" />
                  <line x1="12" y1="19" x2="12" y2="22" />
                </svg>
              )}
            </button>
            <input
              type="text"
              value={inputText}
              onChange={(e) => {
                setInputText(e.target.value);
              }}
              placeholder={listening ? 'Listening…' : 'Ask Genie what to order or swap…'}
              className="flex-1 rounded-xl border border-stone-300 bg-[#FAFAF8] px-4 py-2.5 text-sm text-stone-900 placeholder:text-stone-400 focus:border-[#EA4C14] focus:bg-white focus:outline-none"
            />
            {isBusy ? (
              <button
                type="button"
                onClick={() => {
                  void stop();
                }}
                className="rounded-xl border border-stone-300 px-4 py-2.5 text-sm font-semibold text-stone-700 hover:bg-stone-100"
              >
                Stop
              </button>
            ) : (
              <button
                type="submit"
                disabled={!inputText.trim()}
                className="rounded-xl bg-[#EA4C14] px-5 py-2.5 text-sm font-bold text-white shadow-sm transition hover:bg-[#D13F0C] disabled:opacity-45"
              >
                Send
              </button>
            )}
          </form>
        </section>

        <aside className="hidden flex-col gap-4 overflow-y-auto pr-0.5 lg:col-span-4 lg:flex">
          <CartPanel
            cart={cart}
            loading={cartBusy}
            onUpdateQty={handleUpdateQty}
            onClearCart={handleClearCart}
            hasPendingConfirmation={Boolean(activeThread?.pendingConfirmationId)}
            error={cartError}
            onDismissError={() => setCartError(null)}
            groupSession={groupSession}
            groupShareUrl={groupShareUrl}
            groupBusy={groupBusy}
            groupCopied={groupCopied}
            onCreateGroupLink={() => {
              void handleCreateGroupLink();
            }}
            onCopyGroupLink={() => {
              void handleCopyGroupLink();
            }}
            onUpdateGroupStatus={(nextStatus) => {
              void handleUpdateGroupStatus(nextStatus);
            }}
            onPreviewCheckout={() => {
              void sendUserTurn('Please preview my current basket so I can confirm and place the order.');
            }}
          />
          {latestOrder && (
            <OrderTracker
              order={latestOrder}
              csrfToken={csrfToken}
              onOrderUpdated={handleOrderUpdated}
            />
          )}
        </aside>
      </main>

      {(itemCount > 0 || latestOrder !== null) && (
        <div className="fixed inset-x-0 bottom-0 z-30 border-t border-stone-200 bg-white px-4 py-2.5 shadow-[0_-4px_16px_rgba(0,0,0,0.08)] lg:hidden">
          <button
            type="button"
            onClick={() => setMobileSheetOpen(true)}
            className="flex w-full items-center justify-between rounded-xl bg-[#EA4C14] px-4 py-2.5 text-xs font-bold text-white"
          >
            <span>
              {itemCount > 0
                ? `${itemCount} ${itemCount === 1 ? 'item' : 'items'} · ${formatRupees(cart?.totalPaise ?? 0)}`
                : `${latestOrder?.restaurantName ?? 'Order'} · ${
                    latestOrder ? ORDER_STATUS_LABELS[latestOrder.status] : ''
                  }`}
            </span>
            <span>{itemCount > 0 ? 'View Basket ↑' : 'Track Order ↑'}</span>
          </button>
        </div>
      )}

      {mobileSheetOpen && (
        <div className="fixed inset-0 z-40 flex items-end bg-black/40 lg:hidden">
          <div className="max-h-[85vh] w-full space-y-4 overflow-y-auto rounded-t-3xl bg-[#FAFAF8] p-4 shadow-xl">
            <div className="flex items-center justify-between">
              <span className="text-sm font-bold text-stone-900">Basket &amp; Order</span>
              <button
                type="button"
                onClick={() => setMobileSheetOpen(false)}
                className="rounded-lg border border-stone-300 bg-white px-3 py-1 text-xs font-semibold text-stone-700"
              >
                Close
              </button>
            </div>
            <CartPanel
              cart={cart}
              loading={cartBusy}
              onUpdateQty={handleUpdateQty}
              onClearCart={handleClearCart}
              hasPendingConfirmation={Boolean(activeThread?.pendingConfirmationId)}
              error={cartError}
              onDismissError={() => setCartError(null)}
              groupSession={groupSession}
              groupShareUrl={groupShareUrl}
              groupBusy={groupBusy}
              groupCopied={groupCopied}
              onCreateGroupLink={() => {
                void handleCreateGroupLink();
              }}
              onCopyGroupLink={() => {
                void handleCopyGroupLink();
              }}
              onUpdateGroupStatus={(nextStatus) => {
                void handleUpdateGroupStatus(nextStatus);
              }}
              onPreviewCheckout={() => {
                setMobileSheetOpen(false);
                void sendUserTurn(
                  'Please preview my current basket so I can confirm and place the order.',
                );
              }}
            />
            {latestOrder && (
              <OrderTracker
                order={latestOrder}
                csrfToken={csrfToken}
                onOrderUpdated={handleOrderUpdated}
              />
            )}
          </div>
        </div>
      )}
    </div>
  );
}
