// Обновления в реальном времени через SSE (Server-Sent Events).
//
// Браузер открывает к серверу одно долгое соединение и не закрывает его.
// Когда что-то происходит (пришёл донат, вы добавили списание), сервер сразу
// дописывает в это соединение событие, и страница или оверлей мгновенно его
// показывают. SSE проще WebSocket: данные идут только от сервера к браузеру,
// а больше нам и не нужно. Если связь оборвётся, браузер сам переподключится.

import type { ServerResponse } from 'node:http';
import type { FastifyReply, FastifyRequest } from 'fastify';

export type Channel = 'public' | 'overlay';

interface Client {
  res: ServerResponse;
  ip: string;
  channel: Channel;
}

const HEARTBEAT_MS = 25_000; // «я жив» раз в 25 секунд, чтобы прокси не рвали тихое соединение
const MAX_CLIENTS = 1000;
const MAX_PER_IP = 20;

export class LiveHub {
  readonly #clients = new Set<Client>();
  readonly #heartbeat: NodeJS.Timeout;

  constructor() {
    this.#heartbeat = setInterval(() => {
      for (const c of this.#clients) c.res.write(': ping\n\n');
    }, HEARTBEAT_MS);
    this.#heartbeat.unref();
  }

  /** Превращает запрос в SSE-поток. `initial` — события, которые клиент получит сразу. */
  open(req: FastifyRequest, reply: FastifyReply, channel: Channel, initial: object[] = []): void {
    const fromIp = [...this.#clients].filter((c) => c.ip === req.ip).length;
    if (this.#clients.size >= MAX_CLIENTS || fromIp >= MAX_PER_IP) {
      reply.code(503).send({ error: 'Слишком много подключений' });
      return;
    }

    reply.hijack(); // дальше пишем в соединение сами, Fastify его не закрывает
    const res = reply.raw;
    res.writeHead(200, {
      'content-type': 'text/event-stream; charset=utf-8',
      // no-transform — чтобы прокси (Caddy) не сжимал и не копил поток
      'cache-control': 'no-cache, no-transform',
      connection: 'keep-alive',
      'x-accel-buffering': 'no',
      'x-content-type-options': 'nosniff',
    });
    res.write('retry: 5000\n\n'); // при обрыве переподключаться через 5 с

    const client: Client = { res, ip: req.ip, channel };
    this.#clients.add(client);
    for (const event of initial) send(res, event);

    req.raw.on('close', () => this.#clients.delete(client));
  }

  /** Отправить событие всем подключённым к каналу. */
  publish(channel: Channel, event: object): void {
    for (const c of this.#clients) if (c.channel === channel) send(c.res, event);
  }

  /** Отключить всех клиентов канала (например, после смены токена оверлеев). */
  disconnect(channel: Channel): void {
    for (const c of this.#clients) {
      if (c.channel === channel) {
        c.res.end();
        this.#clients.delete(c);
      }
    }
  }

  count(channel?: Channel): number {
    return [...this.#clients].filter((c) => !channel || c.channel === channel).length;
  }

  close(): void {
    clearInterval(this.#heartbeat);
    for (const c of this.#clients) c.res.end();
    this.#clients.clear();
  }
}

function send(res: ServerResponse, event: object): void {
  // JSON.stringify не оставляет переводов строк, поэтому событие — одна строка data:
  res.write(`data: ${JSON.stringify(event)}\n\n`);
}
