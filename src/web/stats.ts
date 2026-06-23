export type IntentType = 'text' | 'image' | 'video' | 'feishu' | 'command';

export interface StatsSnapshot {
  startedAt: string;
  lastActivityAt: string | null;
  totalMessages: number;
  todayMessages: number;
  intentCounts: Record<IntentType, number>;
  activeSessions: number;
  activeRuns: number;
  pendingScopes: number;
  backloggedScopes: number;
}

export class StatsCollector {
  private startedAt = new Date().toISOString();
  private lastActivityAt: string | null = null;
  private totalMessages = 0;
  private intentCounts: Record<IntentType, number> = {
    text: 0,
    image: 0,
    video: 0,
    feishu: 0,
    command: 0,
  };
  private activeSessions = 0;
  private activeRuns = 0;
  private pendingScopes = 0;
  private backloggedScopes = 0;

  recordMessage(): void {
    this.totalMessages++;
    this.lastActivityAt = new Date().toISOString();
  }

  recordIntent(intent: IntentType): void {
    this.intentCounts[intent]++;
    this.lastActivityAt = new Date().toISOString();
  }

  setActiveSessions(count: number): void {
    this.activeSessions = count;
  }

  setActiveRuns(count: number): void {
    this.activeRuns = count;
  }

  setPendingScopes(count: number): void {
    this.pendingScopes = count;
  }

  setBackloggedScopes(count: number): void {
    this.backloggedScopes = count;
  }

  getSnapshot(): StatsSnapshot {
    return {
      startedAt: this.startedAt,
      lastActivityAt: this.lastActivityAt,
      totalMessages: this.totalMessages,
      todayMessages: this.totalMessages,
      intentCounts: { ...this.intentCounts },
      activeSessions: this.activeSessions,
      activeRuns: this.activeRuns,
      pendingScopes: this.pendingScopes,
      backloggedScopes: this.backloggedScopes,
    };
  }
}

let globalCollector: StatsCollector | null = null;

export function getStatsCollector(): StatsCollector {
  if (!globalCollector) {
    globalCollector = new StatsCollector();
  }
  return globalCollector;
}

export function setStatsCollector(collector: StatsCollector | null): void {
  globalCollector = collector;
}
