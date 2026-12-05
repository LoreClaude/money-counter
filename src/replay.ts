// Повтор операций за период — для видео.
//
// Оверлеи (счётчик и алерты) «проигрывают» прошлое: баланс ставится таким,
// каким он был в начале периода, и операции идут одна за другой с паузой —
// с алертами и прокруткой цифр, как если бы происходили прямо сейчас.
// В базе ничего не меняется, на публичной странице тоже.

import { setTimeout as sleep } from 'node:timers/promises';
import type { MoneyDb, OperationKind } from './db.ts';
import type { LiveHub } from './live.ts';
import type { Moderator } from './moderation.ts';
import { type Announcer, toOverlayEvent } from './overlay.ts';

export interface ReplayRequest {
  from: string; // ISO-время начала периода (включительно)
  to: string; // ISO-время конца периода (не включительно)
  kinds: OperationKind[];
  intervalMs: number; // пауза между операциями
  label?: string; // подпись в оверлее счётчика, например «неделя»
}

export interface ReplayPlan {
  count: number;
  startBalance: number;
  endBalance: number;
  durationMs: number;
}

export const REPLAY_LIMITS = { minIntervalMs: 200, maxIntervalMs: 30_000, maxOperations: 500 } as const;
const INTRO_MS = 2500; // показать стартовый баланс перед первой операцией
const OUTRO_MS = 4000; // подержать итог, прежде чем вернуть реальный баланс

export class Replayer {
  readonly #db: MoneyDb;
  readonly #hub: LiveHub;
  readonly #announcer: Announcer;
  readonly #moderator: Moderator;
  #abort: AbortController | null = null;

  constructor(db: MoneyDb, hub: LiveHub, announcer: Announcer, moderator: Moderator) {
    this.#db = db;
    this.#hub = hub;
    this.#announcer = announcer;
    this.#moderator = moderator;
  }

  get active(): boolean {
    return this.#abort !== null;
  }

  /** Считает, что будет проиграно, ничего не запуская. */
  plan(req: ReplayRequest): ReplayPlan {
    const ops = this.#db.listOperationsBetween(req.from, req.to, req.kinds, REPLAY_LIMITS.maxOperations);
    const startBalance = this.#db.balanceBefore(req.from);
    const endBalance = ops.reduce((b, op) => b + (op.kind === 'expense' ? -op.amount : op.amount), startBalance);
    const durationMs = ops.length ? INTRO_MS + ops.length * req.intervalMs + OUTRO_MS : 0;
    return { count: ops.length, startBalance, endBalance, durationMs };
  }

  /** Запускает повтор (предыдущий, если шёл, останавливается). */
  start(req: ReplayRequest): ReplayPlan {
    this.stop();
    const plan = this.plan(req);
    if (plan.count === 0) return plan;

    const ops = this.#db.listOperationsBetween(req.from, req.to, req.kinds, REPLAY_LIMITS.maxOperations);
    const abort = new AbortController();
    this.#abort = abort;
    this.#announcer.hold();

    const run = async () => {
      const { signal } = abort;
      let balance = plan.startBalance;
      const summary = (b: number) => ({ type: 'summary', summary: { ...this.#db.getSummary(), balance: b } });

      this.#hub.publish('overlay', { type: 'replay-start', label: req.label ?? null, count: plan.count });
      this.#hub.publish('overlay', summary(balance));
      await sleep(INTRO_MS, undefined, { signal });

      for (const op of ops) {
        balance += op.kind === 'expense' ? -op.amount : op.amount;
        const event = toOverlayEvent(op, this.#moderator);
        // Алерт должен успеть исчезнуть до следующей операции.
        // Оверлей ещё ~1 с тратит на исчезновение алерта, поэтому вычитаем запас.
        const showMs = Math.max(800, req.intervalMs - 1200);
        // Скрытые модератором сообщения в повтор не попадают (toOverlayEvent отдаёт null).
        this.#hub.publish('overlay', { ...event, replay: true, showMs, at: op.createdAt });
        this.#hub.publish('overlay', summary(balance));
        await sleep(req.intervalMs, undefined, { signal });
      }
      await sleep(OUTRO_MS, undefined, { signal });
    };

    run()
      .catch(() => {}) // остановили кнопкой «Стоп» — это не ошибка
      .finally(() => {
        if (this.#abort !== abort) return; // уже запущен новый повтор
        this.#abort = null;
        this.#hub.publish('overlay', { type: 'replay-end' });
        this.#announcer.release();
      });
    return plan;
  }

  stop(): boolean {
    if (!this.#abort) return false;
    const abort = this.#abort;
    abort.abort();
    // finally в start() сам отправит replay-end и вернёт реальный баланс, но
    // делаем это сразу, чтобы новый повтор не пересёкся со старым.
    this.#abort = null;
    this.#hub.publish('overlay', { type: 'replay-end' });
    this.#announcer.release();
    return true;
  }
}
