// Приём донатов из CloudTips — без официального API.
//
// У CloudTips есть виджет уведомлений для OBS (lk.cloudtips.ru → Стриминг).
// Страница виджета держит постоянное соединение с CloudTips (SignalR поверх
// WebSocket) и получает каждый новый донат событием «SendNotification».
// Наш сервер подключается к тому же потоку по той же ссылке и превращает
// каждое уведомление в пополнение в базе.
//
// Это неофициальный способ: если CloudTips поменяет виджет, модуль может
// перестать работать. Тогда донаты всё равно можно вносить вручную в админке.

import * as signalR from '@microsoft/signalr';
import type { MoneyDb, Operation } from '../db.ts';
import type { Moderator } from '../moderation.ts';

const API = 'https://streamers-api.cloudtips.ru';
const HUB = `${API}:3030/notification/socket`;

/** Достаёт ID виджета из ссылки вида https://stream.cloudtips.ru/n/XXXX или из самого ID. */
export function parseWidgetId(input: string | undefined): string | null {
  const value = input?.trim();
  if (!value) return null;
  const match = /^(?:https?:\/\/stream\.cloudtips\.ru\/n\/)?([A-Za-z0-9_-]{8,64})\/?$/.exec(value);
  if (!match) {
    throw new Error('CLOUDTIPS_WIDGET: нужна ссылка вида https://stream.cloudtips.ru/n/… из раздела «Стриминг»');
  }
  return match[1]!;
}

/** Уведомление, как его присылает CloudTips (лишние поля опущены). */
export interface CloudTipsNotification {
  id?: string;
  title?: string;
  comment?: string | null;
}

export interface ParsedDonation {
  externalId: string;
  name: string;
  amount: number; // копейки
  message: string | null;
}

/**
 * Разбирает заголовок вида «Lore отправил 49.0₽.» на имя и сумму.
 * Возвращает null, если формат не распознан (тогда донат нужно внести вручную).
 */
export function parseNotification(n: CloudTipsNotification): ParsedDonation | null {
  if (typeof n.id !== 'string' || !n.id || typeof n.title !== 'string') return null;
  const match = /^\s*(.+?)\s+отправил[аио]?\s+([\d\s .,]+?)\s*(?:₽|руб)/iu.exec(n.title);
  if (!match) return null;

  const name = match[1]!.trim();
  const digits = match[2]!.replace(/[\s ]/g, '').replace(',', '.');
  if (!/^\d+(?:\.\d{1,2})?$/.test(digits)) return null;
  const amount = Math.round(Number(digits) * 100);
  if (!name || !Number.isSafeInteger(amount) || amount <= 0) return null;

  const message = typeof n.comment === 'string' && n.comment.trim() ? n.comment.trim().slice(0, 500) : null;
  return { externalId: n.id, name: name.slice(0, 64), amount, message };
}

export interface CloudTipsStatus {
  enabled: boolean;
  connected: boolean;
  lastEventAt: string | null;
  lastError: string | null;
  /** Уведомления, которые не удалось разобрать: их стоит внести вручную. */
  unparsed: { at: string; title: string }[];
}

export interface CloudTipsOptions {
  widgetId: string;
  db: MoneyDb;
  moderator: Moderator;
  onDonation: (op: Operation) => void;
  log: { info: (msg: string) => void; warn: (msg: string) => void; error: (msg: string) => void };
  /** Для тестов: подмена сетевых запросов и соединения. */
  fetchImpl?: typeof fetch;
}

export class CloudTipsListener {
  readonly #opts: CloudTipsOptions;
  #hub: signalR.HubConnection | null = null;
  #stopped = false;
  #retryTimer: NodeJS.Timeout | null = null;
  #attempt = 0;
  readonly status: CloudTipsStatus = { enabled: true, connected: false, lastEventAt: null, lastError: null, unparsed: [] };

  constructor(opts: CloudTipsOptions) {
    this.#opts = opts;
  }

  start(): void {
    this.#stopped = false;
    void this.#connect();
  }

  async stop(): Promise<void> {
    this.#stopped = true;
    if (this.#retryTimer) clearTimeout(this.#retryTimer);
    await this.#hub?.stop().catch(() => {});
    this.#hub = null;
    this.status.connected = false;
  }

  /** Обработка одного уведомления: разобрать, проверить, записать в базу. */
  handleNotification(n: CloudTipsNotification): Operation | null {
    const { db, moderator, onDonation, log } = this.#opts;
    this.status.lastEventAt = new Date().toISOString();

    const parsed = parseNotification(n);
    if (!parsed) {
      const title = String(n.title ?? '(без заголовка)').slice(0, 200);
      log.warn(`CloudTips: не удалось разобрать уведомление «${title}» — внесите донат вручную`);
      this.status.unparsed = [{ at: this.status.lastEventAt, title }, ...this.status.unparsed].slice(0, 20);
      return null;
    }

    const op = db.addOperation({
      kind: 'donation',
      amount: parsed.amount,
      donorName: parsed.name,
      message: parsed.message,
      source: 'cloudtips',
      externalId: parsed.externalId,
      hidden: moderator.shouldHold(parsed.name, parsed.message),
    });
    if (op) {
      log.info(`CloudTips: донат ${parsed.amount / 100} ₽ от «${parsed.name}»`);
      onDonation(op);
    }
    return op; // null — такой донат уже был (повторное уведомление)
  }

  async #connect(): Promise<void> {
    if (this.#stopped) return;
    const { widgetId, log } = this.#opts;
    const fetchImpl = this.#opts.fetchImpl ?? fetch;
    try {
      // 1. По ID виджета получаем временный токен подключения (так делает и сам виджет).
      const init = await fetchImpl(`${API}/notification/${encodeURIComponent(widgetId)}/init`);
      if (!init.ok) throw new Error(`init: HTTP ${init.status} — проверьте ссылку CLOUDTIPS_WIDGET`);
      const { connectionToken } = (await init.json()) as { connectionToken?: string };
      if (!connectionToken) throw new Error('init: CloudTips не выдал токен подключения');

      // 2. Проверяем токен. LimitExceed — к виджету уже подключено слишком много клиентов.
      const check = await fetchImpl(
        `${API}/connection?connectionToken=${encodeURIComponent(connectionToken)}&authType=Notifications`,
      );
      const { status } = (await check.json()) as { status?: string };
      if (status !== 'Ok') throw new Error(`проверка токена: ${status ?? 'нет ответа'}`);

      // 3. Подключаемся к потоку уведомлений.
      const hub = new signalR.HubConnectionBuilder()
        .withUrl(`${HUB}?connectionToken=${encodeURIComponent(connectionToken)}`, {
          transport: signalR.HttpTransportType.WebSockets,
          skipNegotiation: true,
        })
        .configureLogging(signalR.LogLevel.None)
        .build();

      hub.on('SendNotification', (n: CloudTipsNotification) => {
        try {
          this.handleNotification(n);
          // Подтверждаем «показано» — как это делает родной виджет CloudTips.
          if (n.id) hub.invoke('UpdateStatus', { MessageId: n.id, Status: 'Showed' }).catch(() => {});
        } catch (err) {
          log.error(`CloudTips: ошибка обработки доната: ${(err as Error).message}`);
        }
      });
      hub.on('Error', () => {
        log.warn('CloudTips прислал ошибку соединения — переподключаемся');
        void hub.stop();
      });
      // При любом обрыве переподключаемся с новым токеном.
      hub.onclose((err) => {
        this.status.connected = false;
        if (err) this.status.lastError = err.message;
        if (!this.#stopped) {
          log.warn('CloudTips: соединение закрыто, переподключаемся');
          this.#scheduleRetry();
        }
      });

      await hub.start();
      this.#hub = hub;
      this.#attempt = 0;
      this.status.connected = true;
      this.status.lastError = null;
      log.info('CloudTips: подключились к потоку донатов');
    } catch (err) {
      this.status.connected = false;
      this.status.lastError = (err as Error).message;
      log.error(`CloudTips: не удалось подключиться: ${(err as Error).message}`);
      this.#scheduleRetry();
    }
  }

  /** Повтор с нарастающей паузой: 2, 4, 8, … секунд, но не реже раза в минуту. */
  #scheduleRetry(): void {
    if (this.#stopped || this.#retryTimer) return;
    const delay = Math.min(60_000, 2000 * 2 ** this.#attempt++);
    this.#retryTimer = setTimeout(() => {
      this.#retryTimer = null;
      void this.#connect();
    }, delay);
  }
}
