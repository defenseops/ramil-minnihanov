import { NextRequest, NextResponse } from "next/server";
import { randomUUID } from "node:crypto";
import { sendLeadLog } from "@/lib/lead-log";

type TurnstileResult = { success?: boolean; action?: string; hostname?: string };

function failure(error: string, status: number) {
  return NextResponse.json({ error }, { status });
}

export async function POST(req: NextRequest) {
  const id = randomUUID();
  const fail = async (
    message: string,
    status: number,
    reason: string,
    outcome: "blocked" | "error" = "blocked",
    turnstile: "failed" | "not_checked" | "passed" = "not_checked",
  ) => {
    await sendLeadLog(req, { id, outcome, reason, turnstile });
    return failure(message, status);
  };
  const botToken = process.env.TELEGRAM_BOT_TOKEN;
  const chatId = process.env.TELEGRAM_CHAT_ID;
  const secret = process.env.TURNSTILE_SECRET_KEY;
  if (!botToken || !chatId || !secret) {
    return fail("Сервис временно недоступен. Попробуйте позже.", 503, "configuration", "error");
  }

  if (Number(req.headers.get("content-length")) > 8192) {
    return fail("Слишком большой запрос.", 413, "body_too_large");
  }

  let data: Record<string, unknown>;
  try {
    const raw = await req.text();
    if (raw.length > 8192) return fail("Слишком большой запрос.", 413, "body_too_large");
    const parsed: unknown = JSON.parse(raw);
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
      return fail("Проверьте данные заявки.", 400, "invalid_json");
    }
    data = parsed as Record<string, unknown>;
  } catch {
    return fail("Проверьте данные заявки.", 400, "invalid_json");
  }

  const name = typeof data.name === "string" ? data.name.trim() : "";
  const phone = typeof data.phone === "string" ? data.phone.trim() : "";
  const business = typeof data.business === "string" ? data.business.trim() : "";
  const service = typeof data.service === "string" ? data.service.trim() : "";
  const token = typeof data.turnstileToken === "string" ? data.turnstileToken : "";

  if (!name || name.length > 100 || /[\r\n\u0000-\u001f]/.test(name) || business.length > 1000 || service.length > 120 || /[\r\n\u0000-\u001f]/.test(service)) {
    return fail("Проверьте имя и описание бизнеса.", 400, "invalid_fields");
  }
  const digits = phone.replace(/\D/g, "");
  if (!/^\+?[0-9 ().-]+$/.test(phone) || digits.length < 10 || digits.length > 15 || phone.length > 30) {
    return fail("Проверьте формат телефона.", 400, "invalid_phone");
  }
  if (!token || token.length > 2048) {
    return fail("Пройдите проверку безопасности ещё раз.", 403, "missing_token");
  }

  try {
    const verification = await fetch("https://challenges.cloudflare.com/turnstile/v0/siteverify", {
      method: "POST",
      body: new URLSearchParams({ secret, response: token }),
      signal: AbortSignal.timeout(10000),
      cache: "no-store",
    });
    if (!verification.ok) return fail("Проверка безопасности временно недоступна.", 503, "turnstile_unavailable", "error");
    const result: TurnstileResult = await verification.json();
    if (!result.success || result.action !== "lead" || result.hostname !== req.nextUrl.hostname) {
      return fail("Пройдите проверку безопасности ещё раз.", 403, "turnstile_rejected", "blocked", "failed");
    }
  } catch {
    return fail("Проверка безопасности временно недоступна.", 503, "turnstile_unavailable", "error");
  }

  const text = [
    "📩 Новая заявка с сайта",
    "",
    `👤 Имя: ${name}`,
    `📞 Телефон: ${phone}`,
    business ? `🏢 Бизнес: ${business}` : null,
    service ? `📋 Услуга: ${service}` : null,
    `🆔 ${id}`,
  ].filter(Boolean).join("\n");

  try {
    const res = await fetch(`https://api.telegram.org/bot${botToken}/sendMessage`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ chat_id: chatId, text }),
      signal: AbortSignal.timeout(10000),
    });
    if (!res.ok) {
      console.error("Telegram send failed", res.status);
      return fail("Не удалось отправить заявку. Попробуйте позже.", 502, "telegram_failed", "error", "passed");
    }
  } catch {
    console.error("Telegram request failed");
    return fail("Не удалось отправить заявку. Попробуйте позже.", 502, "telegram_failed", "error", "passed");
  }

  await sendLeadLog(req, { id, outcome: "sent", reason: "sent", turnstile: "passed" });
  return NextResponse.json({ ok: true });
}
