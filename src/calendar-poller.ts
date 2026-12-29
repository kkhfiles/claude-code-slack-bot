/**
 * CalendarPoller — direct HTTP polling for Google Calendar events.
 *
 * Replaces MCP-based AI polling with:
 * 1. Direct Google Calendar REST API calls (Node 22 native fetch)
 * 2. Deterministic diff algorithm (no AI cost)
 * 3. AI judgment only when diff detected (Haiku model · Haiku 4.5 measured median $0.072/call over 20 calls
 *    to 2026-10-07 — Haiku 5.5 lists at 1/10 of that price)
 * 4. Notification queue with 1-minute dispatch timer
 *
 * Shares OAuth tokens with @cocal/google-calendar-mcp via
 * ~/.config/google-calendar-mcp/tokens.json
 */

import * as fs from 'fs';
import * as path from 'path';
import * as os from 'os';
import * as crypto from 'crypto';
import { Logger } from './logger';
import { caught, every, type Task } from './recurring';
import { errorCollector } from './error-collector';
import type { SpawnOpts, SessionResult } from './assistant-scheduler';
import { isRateLimitText, isSessionRateLimited, isSubscriptionOffText } from './rate-limit-utils';
import { claudeSubscriptionStop } from './dm-fallback';
import { routeCreditOpen } from './credit-route';
import { ladderText } from './model-ladder';
import { agyRungsOn, agyText } from './agy-turn';
import { engineState } from './engine-state';
import { currentClaudeBlock, thrownClaudeBlock } from './engine-tap';

/** 회의 알림 판단 모델 — 별칭(하위 등급). 같은 등급 폴백(codex·agy)도 이 이름으로 찾는다. */
const CALENDAR_MODEL = 'haiku';
/** 회의 알림 판단 세션의 시간 제한. */
const JUDGE_MAX_MS = 90_000;
const JUDGE_SYSTEM = 'You judge calendar events and output JSON. No other output.';
/** 같은 변경에 JSON 이 아닌 답이 이만큼 이어지면 판단 끝으로 받는다(알림 없이) — 영영 다시 묻지 않게. */
const UNPARSEABLE_ACCEPT = 3;

// --- Types ---

export interface GCalEvent {
  id: string;
  calendarId: string;
  calendarName: string;
  title: string;
  location: string;
  startTime: string;      // ISO 8601 or "all-day:YYYY-MM-DD"
  endTime: string;
  isAllDay: boolean;
  description: string;
  status: string;
  updated: string;
}

export interface CalendarCache {
  fetchedAt: string;
  events: GCalEvent[];
  /**
   * 아직 판단을 못 끝낸 변경의 비교 기준 — 판단이 끝나야(알림 없음 포함) 지운다(2026-10-14).
   * 없으면 `events` 가 기준이다. 전에는 판단 전에 캐시를 새 일정으로 바꿔, Claude 와 사다리가 다 못 한
   * 차례의 변경은 다음 차례에 비교할 것이 없어 영영 판단되지 않았다.
   */
  baseline?: GCalEvent[];
  /** 이번에 구글이 응답하지 않아 못 읽은 달력 이름 — 있으면 `events` 가 오늘 일정의 전부가 아니다. */
  missing?: string[];
}

/** 달력을 왜 못 읽나 — `busy` 구글이 잠깐 응답하지 않음(기다리면 됨) · `auth` 로그인이 풀림(사람이 다시 로그인). */
export type CalendarDown = 'busy' | 'auth';

/**
 * 잠깐 넘어진 구글 — 5xx · 429 · 연결 실패 · 시간 넘김을 다시 불러도 안 될 때 던진다. **「일정 없음」과 섞지 않으려고
 * 빈 목록 대신 던진다**(2026-12-16 ic-20261216-5: 토큰 갱신이 HTTP 500 한 번에 끝나 아침 브리핑에서 일정이 빠졌다).
 */
class GoogleBusy extends Error {}

/** 구글이 거절했나(4xx) — 아니면 기다리면 되는 실패로 본다(본문을 받다 끊긴 것 포함). */
const refused = (error: unknown): boolean => !(error instanceof GoogleBusy) && /HTTP 4\d\d/.test(String((error as Error)?.message));

/** 요청 하나가 답을 기다리는 시간 — 없으면 멈춘 연결이 브리핑을 붙잡는다. */
const GOOGLE_TIMEOUT_MS = 10_000;

const isToday = (iso: string): boolean => new Date(iso).toDateString() === new Date().toDateString();

interface CalendarDiff {
  added: GCalEvent[];
  removed: GCalEvent[];
  modified: Array<{ previous: GCalEvent; current: GCalEvent; changes: string[] }>;
}

export interface CalendarNotification {
  eventId: string;
  notifyAt: string;
  message: string;
  type: 'upcoming' | 'change' | 'cancel' | 'scheduled-doc';
  delivered: boolean;
  createdAt: string;
}

interface GCalTokens {
  normal: {
    access_token: string;
    refresh_token: string;
    expiry_date: number;
  };
}

interface AssistantConfig {
  briefing: {
    calendars?: string[];  // Deprecated: ignored, all calendars are fetched
    excludeCalendars?: string[];
  };
  reminders: {
    beforeMinutes: number;
    pollingIntervalMinutes: number;
    enabled: boolean;
    workingHoursStart: string;
    workingHoursEnd: string;
    maxBudgetUsd?: number;
  };
}

// --- CalendarPoller ---

export class CalendarPoller {
  private logger = new Logger('CalendarPoller');

  // Timers
  private pollTimer: Task | null = null;
  private dispatchTimer: Task | null = null;

  // Token paths (shared with @cocal/google-calendar-mcp)
  private readonly tokensPath = path.join(
    os.homedir(), '.config', 'google-calendar-mcp', 'tokens.json',
  );
  private readonly credentialsPath = path.join(
    os.homedir(), '.claude', 'google-calendar-credentials.json',
  );

  // Data files (project root)
  private readonly cacheFile: string;
  private readonly notificationsFile: string;
  private readonly mutedEventsFile: string;

  // 못 읽는 동안 — 폴링은 계속 돌고(멈추면 재시작 전까지 회의 알림이 사라진다) 안내만 까닭마다 한 번
  private consecutiveFailures = 0;
  private alerted = new Set<CalendarDown>();
  /** 오늘 「봇 쪽에서 있었던 일」에 이미 적은 실패 — 5분마다 같은 줄이 쌓이지 않게. 읽히면 비운다. */
  private noted = new Set<string>();
  /** 마지막에 왜 못 읽었나 — 읽었으면 null. */
  downWhy: CalendarDown | null = null;
  /** 다시 부르기 전에 기다리는 시간 — 시험이 0 으로 바꾼다. */
  private retryWaitsMs = [1_000, 3_000, 8_000];

  // Diff dedup
  private lastDiffHash = '';
  private lastPollDate = '';
  /** 판단 실패를 「시스템 이슈」에 이미 적었나 — 실패가 이어지는 동안 한 줄만(판단이 되면 다시 적음). */
  private judgeFailNoted = false;
  /** 이번 판단이 답은 받았지만 JSON 목록이 아니었나 — `poll` 이 판단 앞에서 내리고 뒤에서 본다. */
  private judgeUnparseable = false;
  /**
   * 같은 변경에 「JSON 이 아닌 답」이 몇 번 이어졌나 — 셋이 되면 그 변경을 판단 끝으로 받는다(알림 없이).
   * 안 받으면 모델이 글로만 답하는 동안 5분마다 같은 변경을 영영 다시 판단한다. 메모리에만 둔다 — 재시작하면
   * 처음부터 세지만 그만큼(재시작마다 세 번) 더 묻는 것이 전부다.
   */
  private unparseable: { hash: string; n: number } | null = null;
  /** 한 차례가 아직 도는 중 — 사다리가 길어 5분 주기를 넘기면 다음 차례가 겹친다. */
  private polling = false;
  private pollBusyNoted = false;

  constructor(
    private sendMessage: (text: string, blocks?: unknown[]) => Promise<void>,
    private spawnSession: (prompt: string, opts: SpawnOpts) => Promise<SessionResult>,
    private promptsDir: string,
    private getConfig: () => AssistantConfig | null,
    private recordCost: (type: string, result: SessionResult) => void,
    private isWorkingHours: () => boolean,
  ) {
    const projectRoot = path.join(__dirname, '..');
    this.cacheFile = path.join(projectRoot, '.calendar-cache.json');
    this.notificationsFile = path.join(projectRoot, '.calendar-notifications.json');
    this.mutedEventsFile = path.join(projectRoot, '.calendar-muted-events.json');
  }

  // --- Public API ---

  start(): void {
    const config = this.getConfig();
    if (!config?.reminders.enabled) {
      this.logger.info('Calendar reminders disabled, skipping poller start');
      return;
    }

    const intervalMs = (config.reminders.pollingIntervalMinutes || 5) * 60 * 1000;

    // Initial poll after 30 seconds (let everything else initialize)
    setTimeout(() => {
      this.poll().catch(err => {
        this.logger.error('Initial poll failed', err);
      });
    }, 30_000);

    // Regular polling
    this.pollTimer = every({
      name: 'calendar:poll',
      everyMs: intervalMs,
      run: () => this.poll().catch(caught((err) => this.logger.error('Poll failed', err))),
    });

    // Dispatch timer: every 1 minute
    this.dispatchTimer = every({
      name: 'calendar:dispatch',
      everyMs: 60_000,
      run: () => this.dispatchNotifications().catch(caught((err) => this.logger.error('Dispatch failed', err))),
    });

    this.logger.info('CalendarPoller started', {
      intervalMinutes: config.reminders.pollingIntervalMinutes,
    });
  }

  stop(): void {
    if (this.pollTimer) {
      this.pollTimer.stop('stop');
      this.pollTimer = null;
    }
    if (this.dispatchTimer) {
      this.dispatchTimer.stop('stop');
      this.dispatchTimer = null;
    }
    this.logger.info('CalendarPoller stopped');
  }

  restart(): void {
    this.stop();
    this.start();
  }

  /** Get cached calendar data for briefing (includes all-day events). */
  getCache(): CalendarCache | null {
    try {
      if (fs.existsSync(this.cacheFile)) {
        return JSON.parse(fs.readFileSync(this.cacheFile, 'utf-8'));
      }
    } catch (error) {
      errorCollector.add('CalendarPoller', `캐시 로드 실패: ${(error as Error).message}`);
      this.logger.error('Failed to load cache', error);
    }
    return null;
  }

  /**
   * 오늘 일정 — 오늘 받아 둔 것이 있으면 그것, 없거나 못 읽은 달력이 있으면 새로 받는다. 하나도 못 받으면 null
   * (까닭은 `downWhy`). 날짜는 이 PC 시각으로 본다 — 08:00 KST 는 UTC 로 아직 어제다.
   */
  async today(): Promise<CalendarCache | null> {
    const cache = this.getCache();
    const kept = cache && isToday(cache.fetchedAt) ? cache : null;
    if (kept && !kept.missing?.length) return kept;
    this.logger.info('Calendar cache is stale (not today) or partial, refreshing...');
    return (await this.refreshCache()) ?? kept;
  }

  /** Fetch today's events and update cache. Returns fresh cache or null on failure. */
  async refreshCache(): Promise<CalendarCache | null> {
    const accessToken = await this.getAccessToken();
    if (!accessToken) return null;

    try {
      const { events, missing } = await this.fetchAllEvents(accessToken);
      // 판단을 못 끝낸 기준이 있으면 그대로 둔다 — 브리핑이 캐시를 새로 받았다고 그 변경이 사라지면 안 된다.
      this.saveCache(events, this.loadCache()?.baseline, missing);
      return this.getCache();
    } catch (error) {
      this.noteFetchFailure(error);
      return null;
    }
  }

  // --- 구글 부르기 ---

  /**
   * 읽기와 토큰 갱신은 이것으로 부른다 — 잠깐 넘어진 답이면 기다렸다 다시 부르고, 끝내 안 되면 `GoogleBusy` 를 던진다.
   * 거절(4xx)은 다시 해도 같으므로 그대로 돌려준다. **일정을 넣는 요청에는 안 쓴다**(답만 잃은 요청을 다시 보내면 둘이 된다).
   */
  private async callGoogle(url: string, init: RequestInit): Promise<Response> {
    for (let tries = 0; ; tries++) {
      let why: string;
      try {
        const response = await fetch(url, { ...init, signal: AbortSignal.timeout(GOOGLE_TIMEOUT_MS) });
        if (response.status < 500 && response.status !== 429) return response;
        why = `HTTP ${response.status}`;
      } catch (error) {
        why = (error as Error).name === 'TimeoutError' ? '시간 넘김' : '연결 실패';
      }
      if (tries >= this.retryWaitsMs.length) throw new GoogleBusy(`${why}, ${tries + 1}번 시도`);
      this.logger.warn('구글 달력이 응답하지 않아 다시 부릅니다', { why, tries: tries + 1 });
      await new Promise((resolve) => setTimeout(resolve, this.retryWaitsMs[tries]));
    }
  }

  /** 실패를 「봇 쪽에서 있었던 일」에 — 이어지는 같은 실패는 하루 한 줄. */
  private noteIssue(message: string): void {
    const key = `${new Date().toDateString()} ${message}`;
    if (this.noted.has(key)) return;
    this.noted.add(key);
    errorCollector.add('CalendarPoller', message);
  }

  /** 토큰은 받았는데 일정을 못 읽었다. */
  private noteFetchFailure(error: unknown): void {
    const message = (error as Error).message;
    this.downWhy = refused(error) ? 'auth' : 'busy';
    this.noteIssue(error instanceof GoogleBusy ? `구글 달력이 응답하지 않음 (${message})` : `일정 조회 실패: ${message}`);
    this.logger.error('Failed to fetch events', error);
  }

  // --- 본인만 보는 캘린더에 넣고 빼기 (1on1 확정 · 2026-09-30) ---
  //
  // **넣는 곳은 부르는 쪽이 이름으로 정하고(1on1 은 「업무」 · 실장 2026-09-30), 넣기 직전에 그
  // 캘린더를 본인만 보는지 기계로 확인한다.** 이 계정의 캘린더 중 실 전체가 보는 팀 캘린더가 있고
  // (소유·쓰기 12명), 이름을 잘못 적어 그리로 가면 누가 1on1 을 잡았는지가 전원에게 보인다. 공유 규칙이
  // 「이 계정」과 「그 캘린더 자신」(보조 캘린더는 자기 주소를 소유자로 적는다) 말고 하나라도 있으면
  // 넣지 않는다. 그래도 일정마다 `visibility: private` 를 건다.

  /** 이름이 `name` 이고 **본인만 보는** 캘린더의 id. 없거나 공유돼 있으면 null(까닭은 로그에). */
  private async privateCalendarId(accessToken: string, name: string): Promise<string | null> {
    const get = async (url: string) => {
      const r = await fetch(url, { headers: { Authorization: `Bearer ${accessToken}` } });
      if (!r.ok) throw new Error(`HTTP ${r.status}`);
      return r.json() as Promise<{ items?: Array<Record<string, any>> }>;
    };
    const list = (await get('https://www.googleapis.com/calendar/v3/users/me/calendarList')).items ?? [];
    const me = String(list.find((c) => c.primary)?.id ?? '').toLowerCase();
    const cal = list.find((c) => (c.summaryOverride || c.summary) === name && c.accessRole === 'owner');
    if (!cal || !me) {
      this.logger.warn(`「${name}」 캘린더를 못 찾았습니다(본인 소유) — 일정을 넣지 않습니다`);
      return null;
    }
    const id = String(cal.id);
    const acl = (await get(`https://www.googleapis.com/calendar/v3/calendars/${encodeURIComponent(id)}/acl`)).items ?? [];
    const others = acl.filter((a) => {
      const v = String(a.scope?.value ?? '').toLowerCase();
      return !(a.scope?.type === 'user' && (v === me || v === id.toLowerCase()));
    });
    if (others.length) {
      this.logger.warn(`「${name}」 캘린더가 다른 사람과 공유돼 있습니다(규칙 ${others.length}개) — 일정을 넣지 않습니다`);
      return null;
    }
    return id;
  }

  /**
   * 일정을 넣고 {캘린더 id, 일정 id} 를 돌려준다. 못 넣으면 null(부르는 쪽이 「직접 넣어 주세요」라고
   * 말한다). 캘린더는 이름으로 받는다 — 본인만 보는지 확인한 뒤에만 넣는다.
   */
  async addPrivateEvent(ev: { calendar: string; start: Date; minutes: number; title: string; description?: string }):
    Promise<{ calendarId: string; eventId: string } | null> {
    const accessToken = await this.getAccessToken();
    if (!accessToken) return null;
    const end = new Date(ev.start.getTime() + ev.minutes * 60 * 1000);
    try {
      const calendarId = await this.privateCalendarId(accessToken, ev.calendar);
      if (!calendarId) return null;
      const response = await fetch(`https://www.googleapis.com/calendar/v3/calendars/${encodeURIComponent(calendarId)}/events`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${accessToken}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({
          summary: ev.title,
          description: ev.description,
          start: { dateTime: ev.start.toISOString(), timeZone: 'Asia/Seoul' },
          end: { dateTime: end.toISOString(), timeZone: 'Asia/Seoul' },
          visibility: 'private',
          reminders: { useDefault: true },
        }),
      });
      if (!response.ok) {
        this.logger.warn(`본인 캘린더에 일정을 못 넣었습니다 (HTTP ${response.status})`);
        return null;
      }
      const data = await response.json() as { id?: string };
      return data.id ? { calendarId, eventId: data.id } : null;
    } catch (error) {
      this.logger.warn('본인 캘린더에 일정을 못 넣었습니다', error);
      return null;
    }
  }

  /** 넣었던 일정을 뺀다. 이미 없으면(410·404) 뺀 것으로 친다. */
  async removePrivateEvent(calendarId: string, id: string): Promise<boolean> {
    const accessToken = await this.getAccessToken();
    if (!accessToken || !id || !calendarId) return false;
    try {
      const response = await fetch(
        `https://www.googleapis.com/calendar/v3/calendars/${encodeURIComponent(calendarId)}/events/${encodeURIComponent(id)}`,
        { method: 'DELETE', headers: { Authorization: `Bearer ${accessToken}` } },
      );
      return response.ok || response.status === 404 || response.status === 410;
    } catch (error) {
      this.logger.warn('본인 캘린더에서 일정을 못 뺐습니다', error);
      return false;
    }
  }

  /** 넣었던 일정의 장소 칸을 채운다(1on1 「장소 알리기」). */
  async setPrivateEventLocation(calendarId: string, id: string, location: string): Promise<boolean> {
    const accessToken = await this.getAccessToken();
    if (!accessToken || !id || !calendarId) return false;
    try {
      const response = await fetch(
        `https://www.googleapis.com/calendar/v3/calendars/${encodeURIComponent(calendarId)}/events/${encodeURIComponent(id)}`,
        {
          method: 'PATCH',
          headers: { Authorization: `Bearer ${accessToken}`, 'Content-Type': 'application/json' },
          body: JSON.stringify({ location }),
        },
      );
      return response.ok;
    } catch (error) {
      this.logger.warn('캘린더 일정의 장소를 못 채웠습니다', error);
      return false;
    }
  }

  // --- Token management ---

  private loadTokens(): GCalTokens | null {
    try {
      if (!fs.existsSync(this.tokensPath)) {
        return null;
      }
      return JSON.parse(fs.readFileSync(this.tokensPath, 'utf-8'));
    } catch (error) {
      this.noteIssue(`토큰 파일 로드 실패: ${(error as Error).message}`);
      return null;
    }
  }

  private loadCredentials(): { client_id: string; client_secret: string } | null {
    try {
      const data = JSON.parse(fs.readFileSync(this.credentialsPath, 'utf-8'));
      const installed = data.installed || data.web;
      if (!installed?.client_id || !installed?.client_secret) {
        this.noteIssue('자격 증명 파일에 client_id/client_secret 없음');
        return null;
      }
      return { client_id: installed.client_id, client_secret: installed.client_secret };
    } catch (error) {
      this.noteIssue(`자격 증명 파일 로드 실패: ${(error as Error).message}`);
      return null;
    }
  }

  private async getAccessToken(): Promise<string | null> {
    const tokens = this.loadTokens();
    if (!tokens?.normal) {
      this.downWhy = 'auth';
      this.noteIssue('토큰 파일 없음 또는 normal 키 없음');
      return null;
    }

    // Token still valid (with 5 min buffer)
    if (tokens.normal.expiry_date > Date.now() + 5 * 60 * 1000) {
      return tokens.normal.access_token;
    }

    // Need refresh
    const creds = this.loadCredentials();
    if (!creds) {
      this.downWhy = 'auth';
      return null;
    }

    try {
      const response = await this.callGoogle('https://oauth2.googleapis.com/token', {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        body: new URLSearchParams({
          client_id: creds.client_id,
          client_secret: creds.client_secret,
          refresh_token: tokens.normal.refresh_token,
          grant_type: 'refresh_token',
        }),
      });

      if (!response.ok) {
        this.downWhy = 'auth';
        this.noteIssue(`토큰 갱신 실패 (HTTP ${response.status})`);
        this.logger.error('Token refresh failed', { status: response.status });
        return null;
      }

      const result = await response.json() as Record<string, unknown>;
      tokens.normal.access_token = result.access_token as string;
      tokens.normal.expiry_date = Date.now() + (result.expires_in as number) * 1000;
      if (result.refresh_token) {
        tokens.normal.refresh_token = result.refresh_token as string;
      }

      fs.writeFileSync(this.tokensPath, JSON.stringify(tokens, null, 2), 'utf-8');
      this.logger.info('Google Calendar token refreshed');
      return tokens.normal.access_token;
    } catch (error) {
      this.downWhy = 'busy';
      this.noteIssue(error instanceof GoogleBusy
        ? `구글 달력이 응답하지 않음 (${error.message})` : `토큰 갱신 에러: ${(error as Error).message}`);
      this.logger.error('Token refresh error', error);
      return null;
    }
  }

  // --- Event fetching ---

  private async fetchCalendarEvents(
    accessToken: string,
    calendarId: string,
    timeMin: string,
    timeMax: string,
  ): Promise<GCalEvent[]> {
    const encodedId = encodeURIComponent(calendarId);
    const url = new URL(`https://www.googleapis.com/calendar/v3/calendars/${encodedId}/events`);
    url.searchParams.set('timeMin', timeMin);
    url.searchParams.set('timeMax', timeMax);
    url.searchParams.set('singleEvents', 'true');
    url.searchParams.set('orderBy', 'startTime');
    url.searchParams.set('maxResults', '50');

    const response = await this.callGoogle(url.toString(), {
      headers: { Authorization: `Bearer ${accessToken}` },
    });

    if (!response.ok) {
      throw new Error(`Calendar API error for ${calendarId}: HTTP ${response.status}`);
    }

    const data = await response.json() as Record<string, unknown>;
    const items = (data.items || []) as Array<Record<string, unknown>>;
    const calendarName = (data.summary || calendarId) as string;

    return items
      .filter(item => item.status !== 'cancelled')
      .map(item => {
        const start = item.start as Record<string, string> | undefined;
        const end = item.end as Record<string, string> | undefined;
        const isAllDay = !!start?.date && !start?.dateTime;

        return {
          id: item.id as string,
          calendarId,
          calendarName,
          title: (item.summary || '(제목 없음)') as string,
          description: (item.description || '') as string,
          location: (item.location || '') as string,
          startTime: isAllDay ? `all-day:${start!.date}` : (start?.dateTime || ''),
          endTime: isAllDay ? `all-day:${end?.date || start!.date}` : (end?.dateTime || ''),
          isAllDay,
          status: (item.status || 'confirmed') as string,
          updated: (item.updated || '') as string,
        };
      });
  }

  /**
   * Fetch all calendar IDs from the user's calendar list,
   * excluding calendars specified in config.briefing.excludeCalendars.
   */
  private async getAllCalendarIds(accessToken: string): Promise<{ id: string; name: string }[]> {
    const config = this.getConfig();
    const excludeNames = new Set(
      (config?.briefing.excludeCalendars || []).map((n: string) => n.toLowerCase()),
    );

    const response = await this.callGoogle('https://www.googleapis.com/calendar/v3/users/me/calendarList', {
      headers: { Authorization: `Bearer ${accessToken}` },
    });
    // 못 읽은 것을 빈 목록으로 돌려주지 않는다 — 부르는 쪽이 「오늘 일정 없음」으로 캐시를 덮고 취소 알림을 만든다
    if (!response.ok) throw new Error(`캘린더 목록 HTTP ${response.status}`);

    const data = await response.json() as Record<string, unknown>;
    const items = (data.items || []) as Array<Record<string, unknown>>;

    const calendars: { id: string; name: string }[] = [];
    for (const item of items) {
      const id = item.id as string;
      if (!id) continue;
      const name = (item.summaryOverride || item.summary || id) as string;
      if (excludeNames.has(name.toLowerCase())) continue;
      calendars.push({ id, name });
    }

    this.logger.debug('Fetching calendars', {
      total: items.length,
      excluded: excludeNames.size,
      active: calendars.map(c => c.name),
    });

    return calendars;
  }

  /**
   * 오늘 일정 전부. 달력 하나가 잠깐 응답하지 않으면 오늘 앞서 읽은 그 달력의 일정을 그대로 쓰고, 앞서 읽은 것이
   * 없으면 이름을 `missing` 에 적는다 — 그냥 빼면 일정이 빠진 줄 모르고, 폴링은 「삭제된 일정」으로 본다.
   */
  private async fetchAllEvents(accessToken: string): Promise<{ events: GCalEvent[]; missing: string[] }> {
    const calendars = await this.getAllCalendarIds(accessToken);
    const missing: string[] = [];
    const cache = this.loadCache();
    const kept = cache && isToday(cache.fetchedAt) ? cache : null;

    // Today 00:00 ~ 23:59 in local timezone
    const now = new Date();
    const todayStart = new Date(now.getFullYear(), now.getMonth(), now.getDate(), 0, 0, 0);
    const todayEnd = new Date(now.getFullYear(), now.getMonth(), now.getDate(), 23, 59, 59);
    const timeMin = todayStart.toISOString();
    const timeMax = todayEnd.toISOString();

    const results = await Promise.allSettled(
      calendars.map(c => this.fetchCalendarEvents(accessToken, c.id, timeMin, timeMax)),
    );

    const allEvents: GCalEvent[] = [];
    for (let i = 0; i < results.length; i++) {
      const result = results[i];
      if (result.status === 'fulfilled') {
        allEvents.push(...result.value);
      } else {
        const cal = calendars[i];
        const reason = result.reason instanceof Error ? result.reason.message : String(result.reason);
        if (!refused(result.reason)) {
          if (kept && !kept.missing?.includes(cal.name)) allEvents.push(...kept.events.filter((e) => e.calendarId === cal.id));
          else missing.push(cal.name);
        }
        this.noteIssue(`캘린더 조회 실패 (${cal.name}): ${reason}`);
        this.logger.warn('Calendar fetch failed', { calendarId: cal.id, calendarName: cal.name, reason });
      }
    }

    // Sort by start time
    allEvents.sort((a, b) => {
      if (a.isAllDay && !b.isAllDay) return -1;
      if (!a.isAllDay && b.isAllDay) return 1;
      return a.startTime.localeCompare(b.startTime);
    });

    // 여기까지 왔으면 구글과 말은 된다 — 다음 실패는 새 실패로 센다
    this.downWhy = missing.length ? 'busy' : null;
    this.consecutiveFailures = 0;
    this.alerted.clear();
    if (!missing.length) this.noted.clear();
    return { events: allEvents, missing };
  }

  // --- Cache management ---

  private loadCache(): CalendarCache | null {
    try {
      if (fs.existsSync(this.cacheFile)) {
        return JSON.parse(fs.readFileSync(this.cacheFile, 'utf-8'));
      }
    } catch {
      // Corrupt cache — treat as empty
    }
    return null;
  }

  private saveCache(events: GCalEvent[], baseline?: GCalEvent[], missing: string[] = []): void {
    const cache: CalendarCache = {
      fetchedAt: new Date().toISOString(),
      events,
      ...(baseline ? { baseline } : {}),
      ...(missing.length ? { missing } : {}),
    };
    try {
      fs.writeFileSync(this.cacheFile, JSON.stringify(cache, null, 2), 'utf-8');
    } catch (error) {
      errorCollector.add('CalendarPoller', `캐시 저장 실패: ${(error as Error).message}`);
      this.logger.error('Failed to save cache', error);
    }
  }

  // --- Diff algorithm ---

  /**
   * Compare previous and current events for meaningful changes.
   * Only considers future, non-all-day events (reminders only care about upcoming).
   */
  private computeDiff(previous: GCalEvent[], current: GCalEvent[]): CalendarDiff {
    const now = new Date().toISOString();

    // Filter to future non-all-day events only
    const filterRelevant = (events: GCalEvent[]) =>
      events.filter(e => !e.isAllDay && e.endTime > now);

    const prev = filterRelevant(previous);
    const curr = filterRelevant(current);

    const prevMap = new Map(prev.map(e => [e.id, e]));
    const currMap = new Map(curr.map(e => [e.id, e]));

    const added: GCalEvent[] = [];
    const removed: GCalEvent[] = [];
    const modified: CalendarDiff['modified'] = [];

    // Find added and modified
    for (const [id, event] of currMap) {
      const prevEvent = prevMap.get(id);
      if (!prevEvent) {
        added.push(event);
      } else {
        const changes: string[] = [];
        if (prevEvent.startTime !== event.startTime || prevEvent.endTime !== event.endTime) {
          changes.push('time');
        }
        if (prevEvent.location !== event.location) {
          changes.push('location');
        }
        // Title changes are tracked but won't trigger notification by themselves
        if (prevEvent.title !== event.title) {
          changes.push('title');
        }
        // Only add to modified if there are meaningful changes (not title-only)
        const meaningfulChanges = changes.filter(c => c !== 'title');
        if (meaningfulChanges.length > 0) {
          modified.push({ previous: prevEvent, current: event, changes });
        }
      }
    }

    // Find removed
    for (const [id, event] of prevMap) {
      if (!currMap.has(id)) {
        removed.push(event);
      }
    }

    return { added, removed, modified };
  }

  private isDiffEmpty(diff: CalendarDiff): boolean {
    return diff.added.length === 0 && diff.removed.length === 0 && diff.modified.length === 0;
  }

  private hashDiff(diff: CalendarDiff): string {
    const content = JSON.stringify({
      added: diff.added.map(e => e.id),
      removed: diff.removed.map(e => e.id),
      modified: diff.modified.map(m => `${m.current.id}:${m.changes.join(',')}`),
    });
    return crypto.createHash('md5').update(content).digest('hex');
  }

  // --- AI judgment ---

  /**
   * 변경을 판단한다 — 알림 목록(없으면 `[]` = 「판단했고 알릴 것 없음」). **Claude 도 사다리도 못 하면
   * `null`** — 부르는 쪽이 비교 기준을 옮기지 않아 다음 차례에 다시 판단한다(2026-10-14).
   * 설정 · 프롬프트가 없는 것은 다시 해도 같으므로 `[]`.
   */
  private async getAIJudgment(diff: CalendarDiff): Promise<CalendarNotification[] | null> {
    const config = this.getConfig();
    if (!config) return [];

    const promptPath = path.join(this.promptsDir, 'calendar-judgment.md');
    if (!fs.existsSync(promptPath)) {
      errorCollector.add('CalendarPoller', 'calendar-judgment.md 프롬프트 파일 없음');
      return [];
    }

    let prompt = fs.readFileSync(promptPath, 'utf-8');

    // Inject context
    const now = new Date();
    prompt = prompt.replace(/\{currentTime\}/g, now.toISOString());
    prompt = prompt.replace(/\{beforeMinutes\}/g, String(config.reminders.beforeMinutes));

    const formatEvents = (events: GCalEvent[]) =>
      events.length === 0
        ? '(없음)'
        : events.map(e => {
            let line = `- [${e.id}] \`${e.startTime}\` ${e.title} — ${e.location || '(장소 없음)'} _${e.calendarName}_`;
            if (e.description) line += ` | desc: ${e.description.substring(0, 200)}`;
            return line;
          }).join('\n');

    prompt = prompt.replace(/\{addedEvents\}/g, formatEvents(diff.added));
    prompt = prompt.replace(/\{removedEvents\}/g, formatEvents(diff.removed));

    const modifiedText = diff.modified.length === 0
      ? '(없음)'
      : diff.modified.map(m => {
          const changes = m.changes.map(c => {
            if (c === 'time') return `시간: ${m.previous.startTime} → ${m.current.startTime}`;
            if (c === 'location') return `장소: ${m.previous.location || '없음'} → ${m.current.location || '없음'}`;
            return c;
          }).join(', ');
          return `- [${m.current.id}] ${m.current.title} — 변경: ${changes}`;
        }).join('\n');
    prompt = prompt.replace(/\{modifiedEvents\}/g, modifiedText);

    // Inject existing notifications for dedup
    const existing = this.loadNotifications().filter(n => !n.delivered);
    const existingText = existing.length === 0
      ? '(없음)'
      : existing.map(n => `- [${n.eventId}] type=${n.type} notifyAt=${n.notifyAt} "${n.message}"`).join('\n');
    prompt = prompt.replace(/\{existingNotifications\}/g, existingText);

    // **Claude 가 막혔는지는 엔진 상태가 말한다**(2026-10-19) — 막혔으면 Claude 를 안 띄우고 사다리(codex → agy)로.
    // 전에는 이 판단만 자체 「다음 정시」 멈춤을 들고 있어 엔진 상태를 안 봤다. 10/19 08:00 · 09:55 에 이미 막힌
    // Claude 를 불러 한도 글을 받고서야 멈췄고, 정시가 되면 또 불렀다. 풀리는 시각도 엔진 상태가 서버 값으로 안다.
    // 막혀 있어도 판단은 한다 — 예전에는 여기서 [] 로 끝나 그 시간의 일정 변경 알림이 사라졌다(2026-09-23).
    // 크레딧 키로 뜨는 동안은 구독 막힘과 무관해 Claude 로 판단한다(2026-12-07 — 크레딧을 업무일 예산으로 매일 씀)
    const funded = routeCreditOpen();
    if (engineState.isBlocked('claude') && !funded) {
      this.logger.debug('회의 알림 판단 — Claude 가 막혀 있어(엔진 상태) 사다리로 판단');
      return this.judgeByLadder(prompt, diff, config.reminders.beforeMinutes, 'Claude 막힘(엔진 상태)');
    }
    // 구독 멈춤(사람이 적었거나 구독 접근 막힘 글로 봇이 적은 것 · 2026-12-04)도 Claude 를 안 띄운다
    if (claudeSubscriptionStop() && !funded) {
      this.logger.debug('회의 알림 판단 — Claude 구독이 멈춰 있어 사다리로 판단');
      return this.judgeByLadder(prompt, diff, config.reminders.beforeMinutes, 'Claude 구독 멈춤');
    }

    try {
      const result = await this.spawnSession(prompt, {
        workingDirectory: os.tmpdir(),
        settingSources: [],
        // 별칭 — 모델이 새로 나와도 이 줄을 안 고치게(봇 설정과 같은 원칙). 같은 등급 폴백도 이 이름으로 찾는다.
        model: CALENDAR_MODEL,
        permissionMode: 'default',
        // **정본은 `assistant/config.json` 의 `reminders.maxBudgetUsd`.** 여기 숫자는
        // 그 키가 없을 때만 쓰는 값인데, 둘이 다르면 설정을 지웠을 때 조용히
        // 빠듯해진다 — 2026-08-21 까지 여기는 0.02, 설정은 0.05 였다. 같은 값으로 맞춘다.
        maxBudgetUsd: config.reminders.maxBudgetUsd || 0.15,
        systemPrompt: JUDGE_SYSTEM,
        tools: [],
        noSessionPersistence: true,
        skipMcp: true,
        env: { CLAUDE_SCHEDULED: '1' },
        // 응답 없는 Claude 를 끝없이 기다리지 않는다 — 넘으면 끊기고(`error_timeout`) 아래에서 사다리로 간다. 안 끝나면
        // 「도는 중」 표시가 안 풀려 다음 폴링과 알림 보내기까지 선다. 원장의 판단 20회(11/29~12/22)는 중앙 3초, 최대 6초
        maxDurationMs: JUDGE_MAX_MS,
        noTokenWait: true,
      });

      this.recordCost('reminder-judgment', result);

      // **판단 결과 본문을 정규식으로 훑지 않는다.** 여기서 걸리면 AI 판단이
      // 통째로 일시정지되는데, 정상 응답에 그 낱말이 섞였을 뿐인 경우까지 멈춘다.
      // 실제로 막혔다는 것은 `rate_limit_event` 가 알려 주고, 텍스트 검사는
      // 에러일 때만 연다(분석·브리핑 경로와 같은 형태).
      if (isSessionRateLimited(result)) {
        // 막힘은 전송 탭이 이미 적었다 — 탭이 못 본 결과(글로만 한도를 알린 것)면 여기서 적는다. 다음 차례는
        // 위의 엔진 상태 확인에서 Claude 를 건너뛴다.
        currentClaudeBlock(result.rateLimitResetsAt, result.text);
        return this.judgeByLadder(prompt, diff, config.reminders.beforeMinutes, 'Claude 한도');
      }
      if (result.isError || !(result.text || '').trim()) {
        return this.judgeByLadder(prompt, diff, config.reminders.beforeMinutes, `Claude ${result.subtype || '빈 답'}`);
      }

      // Parse JSON from response
      // 목록을 못 꺼내면 `null` — 다음 차례에 다시 판단한다(같은 변경에 세 번 이어지면 `poll` 이 받는다).
      const notifications = this.parseJudgmentResponse(result.text);
      return notifications && this.clampNotifyAt(notifications, diff, config.reminders.beforeMinutes);
    } catch (error) {
      const msg = (error as Error).message || '';
      // 스트림 전에 던진 구독 접근 막힘 — 구독 멈춤 파일에 적어 다음 차례부터 안 띄움(`thrownClaudeBlock`)
      if (isSubscriptionOffText(msg)) {
        thrownClaudeBlock(error);
        return this.judgeByLadder(prompt, diff, config.reminders.beforeMinutes, 'Claude 구독 접근 막힘');
      }
      if (isRateLimitText(msg)) {
        // 던진 오류는 스트림 밖이라 전송 탭이 못 본다 — Claude 한도·과부하 글로 읽히면 엔진 상태에 적는다.
        thrownClaudeBlock(error);
        return this.judgeByLadder(prompt, diff, config.reminders.beforeMinutes, 'Claude 한도');
      }
      // **예산에 걸린 것을 「AI 판단 실패」로만 적으면 고칠 데를 못 찾는다.**
      // 브리핑의 「시스템 이슈」에 이 줄이 그대로 실리는데, 원인이 안 보여
      // 2026-08-21 까지 38번이 같은 문장으로 쌓였다. 무엇을 고치면 되는지 같이 낸다.
      const capped = /maximum budget|max_budget/i.test(msg);
      errorCollector.add('CalendarPoller', capped
        ? `회의 알림 판단 예산 상한($${config.reminders.maxBudgetUsd ?? 0.15}) 도달`
          + ' — 그 차례 알림 못 보냄 · assistant/config.json 의 reminders.maxBudgetUsd 를 올릴 것'
        : `AI 판단 실패: ${msg}`);
      this.logger.error('AI judgment failed', error);
      return this.judgeByLadder(prompt, diff, config.reminders.beforeMinutes, 'Claude 실패');
    }
  }

  /**
   * Claude 가 못 한 판단을 같은 등급의 다른 회사 모델로(codex → agy · llm-playbook 사다리).
   * 도구 없이 JSON 만 주고받는 판단이라 사다리에 그대로 맞는다. 못 하면 `null` — 다음 차례에 다시
   * 판단한다(예전에는 빈 목록이라 그 변경의 알림이 영영 사라졌다).
   */
  private async judgeByLadder(
    prompt: string, diff: CalendarDiff, beforeMinutes: number, why: string,
  ): Promise<CalendarNotification[] | null> {
    // 6단계(`DM_FALLBACK_AGY=on`) — 사다리에서 agy 를 빼고 codex 뒤에 agy 두 칸(Gemini → agy Claude Sonnet ·
    // 엔진 상태가 막혔다고 하면 건너뜀)을 거친다. 꺼져 있으면 예전 사다리(codex → agy) 그대로.
    const agy = agyRungsOn();
    let got = await ladderText('회의 알림 판단', prompt, {
      model: CALENDAR_MODEL, system: JUDGE_SYSTEM, timeoutMs: 180_000, ...(agy ? { vendors: ['codex'] } : {}),
    });
    if (!got && agy) {
      const a = await agyText('회의 알림 판단', prompt, { system: JUDGE_SYSTEM });
      if (a) got = { text: a.text, backend: 'agy', model: a.model.label || a.model.alias };
    }
    if (!got) {
      // 실패가 이어지는 동안 한 줄만 — 폴링마다 다시 판단하므로 매번 적으면 「시스템 이슈」 칸(최근 50개)을 덮는다.
      if (!this.judgeFailNoted) {
        errorCollector.add('CalendarPoller', `회의 알림 판단 — ${why} · 사다리(codex·agy)도 실패 — 다음 차례에 다시 판단`);
        this.judgeFailNoted = true;
      }
      return null;
    }
    this.logger.warn(`회의 알림 판단: ${why} → ${got.backend} ${got.model} 가 받음`);
    const parsed = this.parseJudgmentResponse(got.text);
    return parsed && this.clampNotifyAt(parsed, diff, beforeMinutes);
  }

  /**
   * 판단 답에서 알림 목록을 꺼낸다. **목록을 못 꺼내면 `null`** — 글로만 답했거나 JSON 이 깨진 것은 「알릴 것
   * 없음」이 아니다(`[]` 로 읽으면 기준이 옮겨져 그 변경의 알림이 사라진다). `[]` 는 진짜 빈 목록일 때만.
   */
  private parseJudgmentResponse(text: string): CalendarNotification[] | null {
    try {
      // Extract JSON array from response (may have surrounding text)
      const jsonMatch = text.match(/\[[\s\S]*\]/);
      if (!jsonMatch) {
        this.logger.warn('No JSON array found in AI judgment response', { chars: text.length });
        this.judgeUnparseable = true;
        return null;
      }

      const parsed = JSON.parse(jsonMatch[0]) as Array<Record<string, unknown>>;
      if (!Array.isArray(parsed)) { this.judgeUnparseable = true; return null; }

      const now = new Date().toISOString();
      return parsed
        .filter(item =>
          typeof item.eventId === 'string' &&
          typeof item.notifyAt === 'string' &&
          typeof item.message === 'string' &&
          typeof item.type === 'string' &&
          ['upcoming', 'change', 'cancel'].includes(item.type as string),
        )
        .map(item => ({
          eventId: item.eventId as string,
          notifyAt: item.notifyAt as string,
          message: item.message as string,
          type: item.type as 'upcoming' | 'change' | 'cancel',
          delivered: false,
          createdAt: now,
        }));
    } catch (error) {
      errorCollector.add('CalendarPoller', `AI 판단 응답 파싱 실패: ${(error as Error).message}`);
      this.logger.error('Failed to parse AI judgment response', error);
      this.judgeUnparseable = true;
      return null;
    }
  }

  /**
   * Clamp notifyAt for "upcoming" notifications to eventStart - beforeMinutes.
   * Prevents AI from setting notifications too early (e.g., immediately on detection).
   */
  private clampNotifyAt(
    notifications: CalendarNotification[],
    diff: CalendarDiff,
    beforeMinutes: number,
  ): CalendarNotification[] {
    // Build eventId → startTime map from diff
    const eventStartMap = new Map<string, string>();
    for (const e of diff.added) eventStartMap.set(e.id, e.startTime);
    for (const m of diff.modified) eventStartMap.set(m.current.id, m.current.startTime);

    const now = Date.now();

    for (const n of notifications) {
      if (n.type !== 'upcoming' && n.type !== 'scheduled-doc') continue;

      const startTime = eventStartMap.get(n.eventId);
      if (!startTime) continue;

      const idealNotifyAt = new Date(startTime).getTime() - beforeMinutes * 60_000;
      if (idealNotifyAt > now) {
        // Ideal time is still in the future — use it regardless of what AI returned
        n.notifyAt = new Date(idealNotifyAt).toISOString();
      }
      // If idealNotifyAt already passed, keep AI's decision (immediate is correct)
    }

    return notifications;
  }

  // --- Notification queue ---

  private loadNotifications(): CalendarNotification[] {
    try {
      if (fs.existsSync(this.notificationsFile)) {
        return JSON.parse(fs.readFileSync(this.notificationsFile, 'utf-8'));
      }
    } catch {
      // Corrupt file — start fresh
    }
    return [];
  }

  private saveNotifications(notifications: CalendarNotification[]): void {
    // Clean up: remove delivered notifications older than 24 hours
    const cutoff = Date.now() - 24 * 60 * 60 * 1000;
    const cleaned = notifications.filter(n =>
      !n.delivered || new Date(n.createdAt).getTime() > cutoff,
    );

    try {
      fs.writeFileSync(this.notificationsFile, JSON.stringify(cleaned, null, 2), 'utf-8');
    } catch (error) {
      errorCollector.add('CalendarPoller', `알림 큐 저장 실패: ${(error as Error).message}`);
      this.logger.error('Failed to save notifications', error);
    }
  }

  // --- Muted events ---

  // In-memory cache (file is persistence layer, not source of truth during runtime)
  private mutedEvents: Record<string, { mutedAt: string; title?: string }> | null = null;

  /** Extract base event ID (strip recurring instance suffix like _20260326T090000Z). */
  static getBaseEventId(eventId: string): string {
    return eventId.replace(/_\d{8}T\d{6}Z$/, '');
  }

  private loadMutedEvents(): Record<string, { mutedAt: string; title?: string }> {
    if (this.mutedEvents !== null) return this.mutedEvents;
    try {
      if (fs.existsSync(this.mutedEventsFile)) {
        this.mutedEvents = JSON.parse(fs.readFileSync(this.mutedEventsFile, 'utf-8'));
        return this.mutedEvents!;
      }
    } catch { /* corrupt file */ }
    this.mutedEvents = {};
    return this.mutedEvents;
  }

  private saveMutedEvents(muted: Record<string, { mutedAt: string; title?: string }>): void {
    this.mutedEvents = muted;
    try {
      fs.writeFileSync(this.mutedEventsFile, JSON.stringify(muted, null, 2), 'utf-8');
    } catch (error) {
      this.logger.error('Failed to save muted events', error);
    }
  }

  /** Mute an event series. Called from Slack action handler. */
  muteEvent(baseEventId: string, title?: string): void {
    const muted = this.loadMutedEvents();
    muted[baseEventId] = { mutedAt: new Date().toISOString(), title };
    this.saveMutedEvents(muted);
    this.logger.info('Muted event', { baseEventId, title });
  }

  /** Unmute an event series. */
  unmuteEvent(baseEventId: string): void {
    const muted = this.loadMutedEvents();
    delete muted[baseEventId];
    this.saveMutedEvents(muted);
    this.logger.info('Unmuted event', { baseEventId });
  }

  /** Get all muted events (for UI display). */
  getMutedEvents(): Record<string, { mutedAt: string; title?: string }> {
    return this.loadMutedEvents();
  }

  private addNotifications(newNotifications: CalendarNotification[]): void {
    const existing = this.loadNotifications();
    const muted = this.loadMutedEvents();

    // Dedup: skip if same eventId + type is already pending
    const pendingKeys = new Set(
      existing
        .filter(n => !n.delivered)
        .map(n => `${n.eventId}:${n.type}`),
    );

    const unique = newNotifications.filter(n => {
      if (pendingKeys.has(`${n.eventId}:${n.type}`)) return false;
      // Skip muted events (match base event ID for recurring events)
      const baseId = CalendarPoller.getBaseEventId(n.eventId);
      if (muted[baseId]) return false;
      return true;
    });
    if (unique.length === 0) return;

    existing.push(...unique);
    this.saveNotifications(existing);
    this.logger.info('Added notifications to queue', { count: unique.length });
  }

  private async dispatchNotifications(): Promise<void> {
    const notifications = this.loadNotifications();
    const muted = this.loadMutedEvents();
    const nowMs = Date.now();
    let dispatched = 0;

    for (const notification of notifications) {
      if (notification.delivered) continue;
      if (new Date(notification.notifyAt).getTime() > nowMs) continue;

      // Skip muted events (may have been muted after queueing)
      const baseId = CalendarPoller.getBaseEventId(notification.eventId);
      if (muted[baseId]) {
        notification.delivered = true;
        dispatched++;
        continue;
      }

      try {
        // Scheduled-doc: read document and append summary to message
        if (notification.type === 'scheduled-doc') {
          const pathMatch = notification.message.match(/`(reports\/scheduled\/[^`]+)`/);
          if (pathMatch) {
            const workingDir = path.resolve(this.promptsDir, '..', '..');
            const docPath = path.join(workingDir, pathMatch[1]);
            try {
              const content = fs.readFileSync(docPath, 'utf-8');
              const summaryMatch = content.match(/## 요약\n([\s\S]*?)(?=\n## |$)/);
              if (summaryMatch) {
                notification.message += '\n\n' + summaryMatch[1].trim();
              }
            } catch {
              this.logger.debug('Scheduled doc not found', { path: docPath });
            }
          }
        }

        const blocks = [
          { type: 'section', text: { type: 'mrkdwn', text: notification.message } },
          {
            type: 'actions',
            elements: [{
              type: 'button',
              text: { type: 'plain_text', text: '🔇 이 일정 알림 끄기' },
              action_id: 'calendar_mute_event',
              value: baseId,
            }],
          },
        ];
        await this.sendMessage(notification.message, blocks);
        notification.delivered = true;
        dispatched++;
      } catch (error) {
        this.logger.error('Failed to dispatch notification', {
          eventId: notification.eventId,
          error,
        });
      }
    }

    if (dispatched > 0) {
      this.saveNotifications(notifications);
      this.logger.info('Dispatched notifications', { count: dispatched });
    }
  }

  // --- Poll loop ---

  private async poll(): Promise<void> {
    // **겹쳐 돌지 않는다** — 사다리(Claude → codex → agy 두 칸)가 다 돌면 한 차례가 7분까지 가서 5분 주기를 넘긴다.
    // 겹치면 같은 변경을 두 번 판단하고 알림이 두 벌 쌓인다. 도는 중이면 건너뛴다(이어지는 동안 로그 한 줄).
    if (this.polling) {
      if (!this.pollBusyNoted) this.logger.info('앞 차례가 아직 돌아 이번 폴링을 건너뜁니다');
      this.pollBusyNoted = true;
      return;
    }
    this.polling = true;
    try {
      await this.pollOnce();
      this.pollBusyNoted = false;
    } finally {
      this.polling = false;
    }
  }

  /**
   * 이번 폴링이 일정을 못 읽었다 — 세 번 이어지면 알린다. **폴링은 계속 돈다**: 전에는 여기서 멈추고 재시작 전까지 안
   * 풀려, 구글이 15분만 넘어져도 그날 회의 알림이 사라질 수 있었다(2026-12-16).
   */
  private async pollFailed(): Promise<void> {
    this.consecutiveFailures++;
    const why = this.downWhy ?? 'busy';
    if (this.consecutiveFailures < 3 || this.alerted.has(why)) return;
    this.alerted.add(why);
    await this.sendMessage(why === 'auth'
      ? '⚠️ 캘린더 인증 갱신 필요 — 회의 알림 멈춤, 다시 로그인하시면 저절로 이어짐'
      : '⚠️ 구글 달력이 10분 넘게 응답하지 않아 회의 알림 멈춤 — 돌아오면 저절로 이어짐').catch(() => {});
  }

  private async pollOnce(): Promise<void> {
    if (!this.isWorkingHours()) return;

    // Date change detection — reset diff hash
    const today = new Date().toISOString().substring(0, 10);
    if (today !== this.lastPollDate) {
      this.lastDiffHash = '';
      this.lastPollDate = today;
    }

    // 1. Get access token
    const accessToken = await this.getAccessToken();
    if (!accessToken) return this.pollFailed();

    // 2. Fetch all events for today
    let currentEvents: GCalEvent[];
    let missing: string[];
    try {
      ({ events: currentEvents, missing } = await this.fetchAllEvents(accessToken));
    } catch (error) {
      this.noteFetchFailure(error);
      return this.pollFailed();
    }

    // 3. Load previous cache — 판단을 못 끝낸 기준이 있으면 그것과 비교한다
    const previousCache = this.loadCache();
    const baseline = previousCache?.baseline ?? previousCache?.events ?? [];

    // 4. Compute diff (future non-all-day events only)
    const diff = this.computeDiff(baseline, currentEvents);

    // 5. No diff → 지금 일정이 곧 기준
    if (this.isDiffEmpty(diff)) {
      this.saveCache(currentEvents, undefined, missing);
      return;
    }

    // 6. 캐시는 지금 일정으로(브리핑이 읽는다) · 비교 기준은 판단이 끝날 때까지 그대로 —
    //    판단 도중 죽거나 판단이 다 실패해도 다음 차례가 같은 변경을 다시 본다.
    this.saveCache(currentEvents, baseline, missing);

    // 7. Check diff hash for dedup
    const diffHash = this.hashDiff(diff);
    if (diffHash === this.lastDiffHash) {
      this.saveCache(currentEvents, undefined, missing);
      return;
    }

    this.logger.info('Calendar diff detected', {
      added: diff.added.length,
      removed: diff.removed.length,
      modified: diff.modified.length,
    });

    // 8. AI judgment → notification queue
    this.judgeUnparseable = false;
    const notifications = await this.getAIJudgment(diff);
    if (notifications === null) {
      // 답은 받았는데 JSON 목록이 아님 — 같은 변경에 세 번 이어지면 판단 끝으로 받는다(알림 없이).
      if (this.judgeUnparseable) {
        const n = this.unparseable?.hash === diffHash ? this.unparseable.n + 1 : 1;
        this.unparseable = { hash: diffHash, n };
        if (n >= UNPARSEABLE_ACCEPT) {
          errorCollector.add('CalendarPoller', `회의 알림 판단 — 같은 변경에 JSON 이 아닌 답이 ${n}번 이어져 알림 없이 넘어감`);
          this.logger.warn('회의 알림 판단 — JSON 이 아닌 답이 이어져 이 변경을 알림 없이 받습니다', { n });
          this.unparseable = null;
          this.lastDiffHash = diffHash;
          this.saveCache(currentEvents, undefined, missing);
          return;
        }
      }
      // Claude 도 사다리도 못 했다 — 기준 · 중복 표시를 안 옮긴다(다음 차례에 다시 판단).
      this.logger.warn('회의 알림 판단 실패 — 비교 기준을 그대로 두고 다음 차례에 다시 봅니다');
      return;
    }
    this.unparseable = null;
    // 판단이 끝났다(알릴 것 없음 포함) — 이제야 기준을 지금 일정으로 옮긴다.
    this.lastDiffHash = diffHash;
    this.judgeFailNoted = false;
    this.saveCache(currentEvents, undefined, missing);
    if (notifications.length > 0) {
      this.addNotifications(notifications);
    }
  }
}
