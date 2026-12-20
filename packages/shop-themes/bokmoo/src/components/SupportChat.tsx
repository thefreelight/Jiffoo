import React from "react";
import type { ThemeI18nProps } from "shared/src/types/theme";
import { pickCopy } from "../site";

interface SupportChannel {
  kind: string;
  label: string;
  href: string;
}

interface SupportChatConfig {
  enabled: boolean;
  followUp?: boolean;
  welcomeMessage: string;
}

interface SupportConfig {
  enabled: boolean;
  channels: SupportChannel[];
  chat: SupportChatConfig;
}

interface SupportChatMessage {
  id: string;
  role: "visitor" | "assistant";
  content: string;
  actions?: SupportChannel[];
  sender?: string;
  createdAt?: string;
}

const VISITOR_TOKEN_STORAGE_KEY = "bokmoo-support-visitor-token";
const CONFIG_ENDPOINT = "/api/v1/plugins/support-hub/store/config";
const MESSAGES_ENDPOINT = "/api/v1/plugins/support-hub/store/chat/messages";
const HISTORY_ENDPOINT = "/api/v1/plugins/support-hub/store/chat/history";

function readVisitorToken(): string {
  try {
    const existing = window.localStorage.getItem(VISITOR_TOKEN_STORAGE_KEY);
    if (existing && /^[A-Za-z0-9_-]{8,128}$/.test(existing)) return existing;
    const generated =
      typeof crypto !== "undefined" && "randomUUID" in crypto
        ? crypto.randomUUID().replace(/-/g, "")
        : `v${Math.random().toString(36).slice(2)}${Date.now().toString(36)}`;
    window.localStorage.setItem(VISITOR_TOKEN_STORAGE_KEY, generated);
    return generated;
  } catch {
    return `v${Math.random().toString(36).slice(2)}${Date.now().toString(36)}`;
  }
}

const CHANNEL_ICONS: Record<string, string> = {
  telegram: "✈️",
  whatsapp: "💬",
  feishu: "📮",
  https: "🛟",
};

export const SupportChat = React.memo(function SupportChat({
  locale,
}: ThemeI18nProps) {
  const [config, setConfig] = React.useState<SupportConfig | null>(null);
  const [open, setOpen] = React.useState(false);
  const [messages, setMessages] = React.useState<SupportChatMessage[]>([]);
  const [input, setInput] = React.useState("");
  const [sending, setSending] = React.useState(false);
  const [conversationId, setConversationId] = React.useState<string | null>(
    null
  );
  const historyLoaded = React.useRef(false);
  const sendingRef = React.useRef(false);
  const scrollRef = React.useRef<HTMLDivElement | null>(null);

  const [agent, setAgent] = React.useState(false);
  const [subscribed, setSubscribed] = React.useState(false);
  const [email, setEmail] = React.useState("");
  const [busy, setBusy] = React.useState(false);
  const [failed, setFailed] = React.useState(false);
  const read = React.useRef("");
  const newest = React.useRef<HTMLSpanElement>(null);
  const token = React.useRef("");
  function visitor() {
    if (!token.current) token.current = readVisitorToken();
    return token.current;
  }
  const follow = config?.chat.followUp;
  const strings = {
    en: [
      "Talk to support",
      "Email me when support replies",
      "Email address",
      "Notify me",
      "Only for this conversation. Optional.",
      "Notifications on",
      "Turn off",
      "Please check your email address or try again.",
    ],
    "zh-Hans": [
      "转人工客服",
      "离开后也能收到客服回复提醒",
      "请输入邮箱",
      "回复时通知我",
      "仅用于本次咨询，可跳过并继续聊天。",
      "已开启邮件提醒",
      "关闭提醒",
      "请检查邮箱或稍后重试",
    ],
    "zh-Hant": [
      "聯絡客服",
      "離開後也能收到客服回覆通知",
      "請輸入信箱",
      "回覆時通知我",
      "僅用於本次諮詢，可略過並繼續聊天。",
      "已開啟郵件通知",
      "關閉通知",
      "請檢查信箱或稍後再試",
    ],
    ja: [
      "担当者に相談",
      "返信をメールで通知",
      "メールアドレス",
      "通知する",
      "この相談のみ。任意です。",
      "メール通知中",
      "解除",
      "入力を確認して再試行してください",
    ],
    ko: [
      "상담원 연결",
      "이메일로 답변 알림 받기",
      "이메일",
      "알림 받기",
      "이 상담에만 사용합니다. 선택 사항입니다.",
      "알림 켜짐",
      "해제",
      "이메일을 확인하고 다시 시도하세요",
    ],
    de: [
      "Zum Support",
      "Antworten per E-Mail melden",
      "E-Mail-Adresse",
      "Benachrichtigen",
      "Nur für diesen Chat. Optional.",
      "Benachrichtigung aktiv",
      "Aus",
      "E-Mail prüfen und erneut versuchen",
    ],
    fr: [
      "Parler à un agent",
      "Recevoir une alerte par e-mail",
      "Adresse e-mail",
      "Me prévenir",
      "Facultatif, uniquement pour cet échange.",
      "Alertes activées",
      "Désactiver",
      "Vérifiez votre adresse et réessayez",
    ],
  };
  const copy = strings[locale as keyof typeof strings] || strings.en;
  const sync = (data: { handoff?: boolean; subscribed?: boolean }) => {
    if (data.handoff) setAgent(true);
    if (typeof data.subscribed === "boolean") setSubscribed(data.subscribed);
  };
  const followUp = React.useCallback(
    async (action: string, extra: Record<string, unknown> = {}) => {
      const result = await fetch(
        "/api/v1/plugins/support-hub/store/chat/follow-up",
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            visitorToken: visitor(),
            conversationId,
            locale,
            action,
            ...extra,
          }),
        }
      );
      const payload = await result.json();
      if (!result.ok || !payload.success) throw new Error("support");
      return payload.data;
    },
    [conversationId, locale]
  );
  async function change(action: string) {
    if (busy) return;
    setFailed(false);
    setBusy(true);
    try {
      sync(
        await followUp(
          action,
          action === "subscribe" ? { email, consent: true } : {}
        )
      );
      setEmail("");
    } catch {
      setFailed(true);
    } finally {
      setBusy(false);
    }
  }
  React.useEffect(() => {
    if (!open || !follow || !agent || subscribed) return;
    let active = true;
    fetch("/api/v1/account/profile", { cache: "no-store" })
      .then((r) => (r.ok ? r.json() : null))
      .then((p) => {
        if (active && p?.success && typeof p.data?.email === "string")
          setEmail((current) => current || p.data.email);
      })
      .catch(() => undefined);
    return () => {
      active = false;
    };
  }, [open, follow, agent, subscribed]);
  const latestAgent = [...messages]
    .reverse()
    .find((m) => m.sender === "agent")?.id;
  React.useEffect(() => {
    const node = newest.current;
    if (
      !open ||
      !follow ||
      !conversationId ||
      !latestAgent ||
      !node ||
      read.current === latestAgent ||
      typeof IntersectionObserver === "undefined"
    )
      return;
    let visible = false;
    let sending = false;
    const acknowledge = () => {
      if (
        !visible ||
        sending ||
        document.visibilityState !== "visible" ||
        !document.hasFocus()
      )
        return;
      sending = true;
      followUp("read", { messageId: latestAgent })
        .then(() => {
          read.current = latestAgent;
        })
        .catch(() => {
          sending = false;
        });
    };
    const observer = new IntersectionObserver(
      (entries) => {
        visible = entries.some(
          (entry) => entry.isIntersecting && entry.intersectionRatio >= 0.8
        );
        acknowledge();
      },
      { threshold: 0.8 }
    );
    observer.observe(node);
    document.addEventListener("visibilitychange", acknowledge);
    window.addEventListener("focus", acknowledge);
    return () => {
      observer.disconnect();
      document.removeEventListener("visibilitychange", acknowledge);
      window.removeEventListener("focus", acknowledge);
    };
  }, [open, follow, conversationId, latestAgent, followUp, messages]);

  const labels = {
    open: pickCopy(locale, {
      en: "Chat with support",
      hans: "联系客服",
      hant: "聯絡客服",
      ja: "サポートにチャット",
      ko: "고객 지원 채팅",
      fr: "Discuter avec le support",
      de: "Mit dem Support chatten",
    }),
    close: pickCopy(locale, {
      en: "Close support chat",
      hans: "关闭客服聊天",
      hant: "關閉客服聊天",
      ja: "チャットを閉じる",
      ko: "채팅 닫기",
      fr: "Fermer le chat",
      de: "Chat schließen",
    }),
    title: pickCopy(locale, {
      en: "Support",
      hans: "客服",
      hant: "客服",
      ja: "サポート",
      ko: "고객 지원",
      fr: "Support",
      de: "Support",
    }),
    placeholder: pickCopy(locale, {
      en: "Type your message…",
      hans: "输入你的问题…",
      hant: "輸入你的問題…",
      ja: "メッセージを入力…",
      ko: "메시지를 입력하세요…",
      fr: "Saisissez votre message…",
      de: "Nachricht schreiben…",
    }),
    send: pickCopy(locale, {
      en: "Send",
      hans: "发送",
      hant: "發送",
      ja: "送信",
      ko: "보내기",
      fr: "Envoyer",
      de: "Senden",
    }),
    typing: pickCopy(locale, {
      en: "Typing…",
      hans: "正在输入…",
      hant: "正在輸入…",
      ja: "入力中…",
      ko: "입력 중…",
      fr: "En train d’écrire…",
      de: "Schreibt…",
    }),
    error: pickCopy(locale, {
      en: "Message could not be delivered. Please try again shortly.",
      hans: "消息发送失败，请稍后重试。",
      hant: "訊息傳送失敗，請稍後重試。",
      ja: "メッセージを送信できませんでした。しばらくしてからもう一度お試しください。",
      ko: "메시지를 전송하지 못했습니다. 잠시 후 다시 시도해 주세요.",
      fr: "Le message n’a pas pu être envoyé. Veuillez réessayer shortly.",
      de: "Nachricht konnte nicht zugestellt werden. Bitte später erneut versuchen.",
    }),
  };

  React.useEffect(() => {
    let cancelled = false;
    fetch(CONFIG_ENDPOINT)
      .then((response) => (response.ok ? response.json() : null))
      .then((payload) => {
        if (!cancelled && payload?.success && payload.data) {
          setConfig(payload.data as SupportConfig);
        }
      })
      .catch(() => undefined);
    return () => {
      cancelled = true;
    };
  }, []);

  React.useEffect(() => {
    if (scrollRef.current) {
      scrollRef.current.scrollTop = scrollRef.current.scrollHeight;
    }
  }, [messages[messages.length - 1]?.id, open, sending, agent]);

  const loadHistory = React.useCallback((visitorToken: string) => {
    if (historyLoaded.current) return;
    historyLoaded.current = true;
    fetch(
      `${HISTORY_ENDPOINT}?visitorToken=${encodeURIComponent(visitorToken)}`
    )
      .then((response) => (response.ok ? response.json() : null))
      .then((payload) => {
        if (payload?.success && payload.data) {
          sync(payload.data);
          setConversationId(payload.data.conversationId ?? null);
          setMessages((current) =>
            current.length > 0
              ? current
              : ((payload.data.messages ?? []) as SupportChatMessage[]).slice(
                  -50
                )
          );
        }
      })
      .catch(() => undefined);
  }, []);

  // While the panel is open, poll the transcript so human agent replies
  // (support-hub 0.0.5 agent takeover) reach the visitor live.
  React.useEffect(() => {
    if (!open || !config?.chat.enabled) return;
    const visitorToken = visitor();
    let alive = true;
    const poll = () => {
      if (sendingRef.current) return;
      const params = new URLSearchParams({ visitorToken });
      if (conversationId) params.set("conversationId", conversationId);
      fetch(`${HISTORY_ENDPOINT}?${params.toString()}`)
        .then((response) => (response.ok ? response.json() : null))
        .then((payload) => {
          if (
            payload?.success &&
            payload.data &&
            Array.isArray(payload.data.messages)
          ) {
            if (!alive || sendingRef.current) return;
            sync(payload.data);
            setMessages(
              (payload.data.messages as SupportChatMessage[]).slice(-50)
            );
          }
        })
        .catch(() => undefined);
    };
    const interval = setInterval(poll, 8000);
    return () => {
      alive = false;
      clearInterval(interval);
    };
  }, [open, config, conversationId]);

  const openChat = React.useCallback(() => {
    setOpen(true);
    loadHistory(visitor());
  }, [loadHistory]);

  const send = React.useCallback(async () => {
    const text = input.trim();
    if (!text || sending) return;
    const visitorToken = visitor();
    setSending(true);
    sendingRef.current = true;
    setMessages((current) => [
      ...current,
      { id: `local_${Date.now()}`, role: "visitor", content: text },
    ]);
    setInput("");
    try {
      const response = await fetch(MESSAGES_ENDPOINT, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          visitorToken,
          ...(conversationId ? { conversationId } : {}),
          ...(locale ? { locale } : {}),
          message: text,
        }),
      });
      const payload = await response.json().catch(() => null);
      if (payload?.success && payload.data) {
        sync(payload.data);
        setConversationId(payload.data.conversationId ?? conversationId);
        const reply = payload.data.reply as SupportChatMessage | undefined;
        if (reply) setMessages((current) => [...current, reply]);
      } else {
        setMessages((current) => [
          ...current,
          {
            id: `error_${Date.now()}`,
            role: "assistant",
            content: labels.error,
          },
        ]);
      }
    } catch {
      setMessages((current) => [
        ...current,
        { id: `error_${Date.now()}`, role: "assistant", content: labels.error },
      ]);
    } finally {
      setSending(false);
      sendingRef.current = false;
    }
  }, [conversationId, input, labels.error, sending]);

  if (!config || !config.enabled) return null;

  const chatEnabled = config.chat?.enabled === true;
  const hasChannels =
    Array.isArray(config.channels) && config.channels.length > 0;
  if (!chatEnabled && !hasChannels) return null;

  return (
    <div className="bokmoo-support-root">
      {chatEnabled && open && (
        <div
          className="bokmoo-support-panel"
          role="dialog"
          aria-label={labels.title}
        >
          <div className="bokmoo-support-head">
            <span className="bokmoo-support-title">{labels.title}</span>
            <button
              type="button"
              className="bokmoo-support-close"
              aria-label={labels.close}
              onClick={() => setOpen(false)}
            >
              <svg
                width="14"
                height="14"
                viewBox="0 0 14 14"
                fill="none"
                aria-hidden="true"
              >
                <path
                  d="M1 1L13 13M13 1L1 13"
                  stroke="currentColor"
                  strokeWidth="1.6"
                  strokeLinecap="round"
                />
              </svg>
            </button>
          </div>
          <div className="bokmoo-support-body" ref={scrollRef}>
            <div className="bokmoo-support-bubble bokmoo-support-bubble-assistant">
              {config.chat.welcomeMessage}
            </div>
            {messages.map((message) => (
              <React.Fragment key={message.id}>
                <div
                  className={
                    message.role === "visitor"
                      ? "bokmoo-support-bubble bokmoo-support-bubble-visitor"
                      : "bokmoo-support-bubble bokmoo-support-bubble-assistant"
                  }
                >
                  {message.content}
                  {message.id === latestAgent && (
                    <span
                      ref={newest}
                      style={{ display: "block", height: 1 }}
                    />
                  )}
                </div>
                {message.role === "assistant" &&
                  message.actions &&
                  message.actions.length > 0 && (
                    <div className="bokmoo-support-actions">
                      {message.actions.map((action) => (
                        <a
                          key={`${message.id}_${action.kind}`}
                          className="bokmoo-support-action"
                          href={action.href}
                          target="_blank"
                          rel="noopener noreferrer"
                        >
                          {CHANNEL_ICONS[action.kind] || "💬"} {action.label}
                        </a>
                      ))}
                    </div>
                  )}
              </React.Fragment>
            ))}
            {follow && conversationId && messages.length > 0 && !sending && (
              <div
                style={{
                  flexShrink: 0,
                  display: "grid",
                  gap: 7,
                  padding: 10,
                  border: "1px solid #b594524d",
                  borderRadius: 12,
                  fontSize: 13,
                }}
              >
                {!agent ? (
                  <button
                    type="button"
                    className="bokmoo-support-send"
                    disabled={busy}
                    onClick={() => change("handoff")}
                  >
                    {copy[0]}
                  </button>
                ) : subscribed ? (
                  <div role="status">
                    {copy[5]} ·{" "}
                    <button
                      type="button"
                      disabled={busy}
                      style={{ textDecoration: "underline" }}
                      onClick={() => change("unsubscribe")}
                    >
                      {copy[6]}
                    </button>
                  </div>
                ) : (
                  <>
                    <strong>{copy[1]}</strong>
                    <input
                      className="bokmoo-support-input"
                      autoComplete="email"
                      type="email"
                      maxLength={254}
                      aria-label={copy[2]}
                      placeholder={copy[2]}
                      value={email}
                      onChange={(event) => setEmail(event.target.value)}
                    />
                    <button
                      type="button"
                      disabled={busy || !email.trim()}
                      className="bokmoo-support-send"
                      onClick={() => change("subscribe")}
                    >
                      {copy[3]}
                    </button>
                    <small>{copy[4]}</small>
                  </>
                )}
                {failed && <span role="alert">{copy[7]}</span>}
              </div>
            )}
            {sending && (
              <div className="bokmoo-support-typing">{labels.typing}</div>
            )}
          </div>
          <div className="bokmoo-support-inputrow">
            <input
              className="bokmoo-support-input"
              value={input}
              onChange={(event) => setInput(event.target.value)}
              onKeyDown={(event) => {
                if (event.key === "Enter") send();
              }}
              placeholder={labels.placeholder}
              maxLength={2000}
              aria-label={labels.placeholder}
            />
            <button
              type="button"
              className="bokmoo-support-send"
              onClick={send}
              disabled={sending}
            >
              {labels.send}
            </button>
          </div>
        </div>
      )}

      {chatEnabled ? (
        <button
          type="button"
          className="bokmoo-support-launcher"
          aria-label={open ? labels.close : labels.open}
          title={open ? labels.close : labels.open}
          onClick={() => (open ? setOpen(false) : openChat())}
        >
          {open ? (
            <svg
              width="20"
              height="20"
              viewBox="0 0 20 20"
              fill="none"
              aria-hidden="true"
            >
              <path
                d="M4 4L16 16M16 4L4 16"
                stroke="currentColor"
                strokeWidth="1.8"
                strokeLinecap="round"
              />
            </svg>
          ) : (
            <svg
              width="22"
              height="22"
              viewBox="0 0 24 24"
              fill="none"
              aria-hidden="true"
            >
              <path
                d="M21 11.5C21 16.194 17.194 20 12.5 20C11.235 20 10.036 19.716 8.962 19.209L3 21L4.791 15.038C4.284 13.964 4 12.765 4 11.5C4 6.806 7.806 3 12.5 3C17.194 3 21 6.806 21 11.5Z"
                stroke="currentColor"
                strokeWidth="1.7"
                strokeLinejoin="round"
              />
            </svg>
          )}
        </button>
      ) : (
        <div className="bokmoo-support-channels">
          {config.channels.map((channel) => (
            <a
              key={channel.kind}
              className="bokmoo-support-channel"
              href={channel.href}
              target="_blank"
              rel="noopener noreferrer"
              title={channel.label}
              aria-label={channel.label}
            >
              {CHANNEL_ICONS[channel.kind] || "💬"}
            </a>
          ))}
        </div>
      )}
    </div>
  );
});
