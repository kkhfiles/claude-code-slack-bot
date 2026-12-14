export interface ConversationSession {
  userId: string;
  channelId: string;
  threadTs?: string;
  sessionId?: string;
  lastAssistantUuid?: string;
  isActive: boolean;
  lastActivity: Date;
  /** DM 대화방 글을 이 시각까지 세션에 붙였다 — 「못 본 글」을 여기서부터 읽는다. 봇이 넘긴 차례(판, 서랍, 메일)는
   *  못 본 글을 안 붙이므로 이 값을 안 민다. 디스크에 안 남김(재시작 뒤 첫 차례는 lastActivity 로 대신). */
  unseenSince?: Date;
  /** 「그 사이 장부에 들어온 것」을 여기서부터 붙인다 — 붙인 차례가 **시작한** 때(그 차례가 도는 동안 들어온 답도 다음에 붙게,
   *  `ledger-delta.ts`). 디스크에 안 남김(재시작 뒤 첫 차례는 못 본 글과 같은 시작점). */
  ledgerSince?: Date;
  workingDirectory?: string;
}

export interface WorkingDirectoryConfig {
  channelId: string;
  threadTs?: string;
  userId?: string;
  directory: string;
  setAt: Date;
}

export interface PendingDenial {
  sessionId: string;
  deniedTools: string[];
  channel: string;
  /** 게시 위치. `undefined` 는 스레드가 아니라 채널에 바로 — DM 이 그렇다. */
  threadTs: string | undefined;
  user: string;
  approvedTools?: Set<string>;
}