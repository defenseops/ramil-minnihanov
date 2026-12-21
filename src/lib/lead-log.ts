import { isIP } from "node:net";

type LeadEvent = {
  id: string;
  outcome: "sent" | "blocked" | "error";
  reason: string;
  turnstile: "passed" | "failed" | "not_checked";
};

const outcomes = {
  sent: "Заявка отправлена",
  blocked: "Заявка заблокирована",
  error: "Ошибка обработки заявки",
};

const reasons: Record<string, string> = {
  sent: "Доставлена в чат заявок",
  body_too_large: "Слишком большой запрос",
  invalid_json: "Некорректный запрос",
  invalid_fields: "Некорректные поля",
  invalid_phone: "Некорректный телефон",
  missing_token: "Нет корректного токена Turnstile",
  turnstile_rejected: "Turnstile отклонил проверку",
  turnstile_unavailable: "Cloudflare недоступен",
  configuration: "Сервис не настроен",
  telegram_failed: "Не удалось отправить заявку в основной чат",
  telegram_partial: "Заявка доставлена не всем получателям Telegram",
};

function clientDetails(req: Request) {
  // Vercel overwrites x-forwarded-for with the public client IP.
  const forwarded = process.env.VERCEL === "1" ? req.headers.get("x-forwarded-for")?.split(",")[0].trim() : undefined;
  const ip = forwarded && isIP(forwarded) ? forwarded : "не определён";
  const ua = (req.headers.get("user-agent") || "").slice(0, 512);
  const browser = /Edg\//i.test(ua) ? "Edge" : /OPR\//i.test(ua) ? "Opera" : /Firefox\//i.test(ua) ? "Firefox" : /Chrome\//i.test(ua) ? "Chrome" : /Safari\//i.test(ua) ? "Safari" : "не определён";
  const device = /Android/i.test(ua) ? "Android" : /iPhone|iPad|iPod/i.test(ua) ? "iOS / iPadOS" : /Windows/i.test(ua) ? "Windows" : /Macintosh|Mac OS X/i.test(ua) ? "macOS" : /Linux/i.test(ua) ? "Linux" : "не определено";
  return { ip, browser, device };
}

// Best effort, per running instance. Serverless instances do not share this state.
let blockedWindowStart = 0;
let blockedCount = 0;
let suppressed = 0;

function allowNotification(outcome: LeadEvent["outcome"]): number | null {
  if (outcome !== "blocked") return 0;
  const now = Date.now();
  if (now - blockedWindowStart >= 60_000) {
    blockedWindowStart = now;
    blockedCount = 0;
  }
  if (blockedCount >= 10) {
    suppressed += 1;
    return null;
  }
  blockedCount += 1;
  const skipped = suppressed;
  suppressed = 0;
  return skipped;
}

export async function sendLeadLog(req: Request, event: LeadEvent): Promise<void> {
  const token = process.env.LOG_TELEGRAM_BOT_TOKEN;
  const chatId = process.env.LOG_TELEGRAM_CHAT_ID;
  if (!token || !chatId) return;

  const skipped = allowNotification(event.outcome);
  if (skipped === null) return;
  const { ip, browser, device } = clientDetails(req);
  const verification = event.turnstile === "passed" ? "пройдена" : event.turnstile === "failed" ? "отклонена" : "не выполнялась";
  const text = [
    `🔎 ${outcomes[event.outcome]}`,
    `🕒 ${new Date().toISOString()} (UTC)`,
    `🌐 IP — ${ip}`,
    `📱 Устройство / ОС — ${device}`,
    `🌍 Браузер — ${browser}`,
    `🛡 Turnstile — ${verification}`,
    `ℹ️ Причина — ${reasons[event.reason] || event.reason}`,
    `🆔 ${event.id}`,
    skipped ? `⚠️ Ранее пропущено уведомлений о блокировках на этом экземпляре — ${skipped}` : null,
  ].filter(Boolean).join("\n");

  try {
    const res = await fetch(`https://api.telegram.org/bot${token}/sendMessage`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ chat_id: chatId, text }),
      signal: AbortSignal.timeout(2500),
    });
    if (!res.ok) console.error("Lead log delivery failed", res.status);
  } catch {
    console.error("Lead log delivery failed");
  }
}
