// Что из базы можно показывать публично. Внутренние поля (источник, id у
// провайдера) наружу не отдаём, а скрытые модератором сообщения заменяем на null.

import { categoryLabel } from './categories.ts';
import type { LeaderboardEntry, MoneyDb, Operation, Summary } from './db.ts';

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

export function toPublicOperation(op: Operation): PublicOperation {
  return {
    id: op.id,
    kind: op.kind,
    amount: op.amount,
    name: op.kind === 'donation' ? (op.donorName ?? 'Аноним') : null,
    message: op.hidden ? null : op.message,
    category: op.category,
    categoryLabel: categoryLabel(op.category),
    createdAt: op.createdAt,
  };
}

export function getPublicState(db: MoneyDb): PublicState {
  return {
    summary: db.getSummary(),
    feed: db.listOperations(30).map(toPublicOperation),
    donations: db.listDonations(100).map(toPublicOperation),
    leaderboard: db.getLeaderboard(10),
  };
}
