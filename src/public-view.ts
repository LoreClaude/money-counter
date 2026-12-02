// Что из базы можно показывать публично. Внутренние поля (источник, id у
// провайдера) наружу не отдаём, скрытые модератором сообщения заменяем на null,
// а имена и сообщения пропускаем через автофильтр (ссылки, мат).

import { categoryLabel } from './categories.ts';
import type { LeaderboardEntry, MoneyDb, Operation, Summary } from './db.ts';
import type { Moderator } from './moderation.ts';

export interface PublicOperation {
  id: number;
  kind: Operation['kind'];
  amount: number;
  name: string | null;
  message: string | null;
  category: string | null;
  categoryLabel: string | null;
  createdAt: string;
}

export interface PublicState {
  summary: Summary;
  feed: PublicOperation[];
  donations: PublicOperation[];
  leaderboard: LeaderboardEntry[];
}

export function toPublicOperation(op: Operation, moderator: Moderator): PublicOperation {
  return {
    id: op.id,
    kind: op.kind,
    amount: op.amount,
    name: op.kind === 'donation' ? (moderator.show(op.donorName) ?? 'Аноним') : null,
    message: op.hidden ? null : moderator.show(op.message),
    category: op.category,
    categoryLabel: categoryLabel(op.category),
    createdAt: op.createdAt,
  };
}

export function getPublicState(db: MoneyDb, moderator: Moderator): PublicState {
  const pub = (op: Operation) => toPublicOperation(op, moderator);
  return {
    summary: db.getSummary(),
    feed: db.listOperations(30).map(pub),
    donations: db.listDonations(100).map(pub),
    leaderboard: db
      .getLeaderboard(10)
      .map((entry) => ({ ...entry, name: moderator.show(entry.name) ?? entry.name })),
  };
}
