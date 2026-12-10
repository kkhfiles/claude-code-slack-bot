import * as os from 'os';
import * as path from 'path';
import { App } from '@slack/bolt';
import { config, validateConfig } from './config';
import { CliHandler } from './cli-handler';
import { SlackHandler } from './slack-handler';
import { McpManager } from './mcp-manager';
import { Logger } from './logger';
import { installActivityLog, installCallerProbe, tagApp, tagToken } from './activity-log';
import { installPrivacyGuard } from './privacy-guard';
import { getVersionInfo, checkForUpdates } from './version';
import { ReportServer } from './report-server';
import { isSessionEnv } from './child-env';
import { setStatusFile } from './recurring';
import { setWeeklyDir } from './letter-initiative';
import { useDefaultErrorsFile } from './error-collector';
import { startSenaWake } from './sena-wake';

const logger = new Logger('Main');

// **실제 오류 기록 파일은 봇 본체만 쓴다** (2026-11-04) — 검사가 모듈을 불러 쓰면 메모리에만 남는다(`error-collector.ts`).
useDefaultErrorsFile();

// **봇을 띄운 세션의 변수를 지운다** (2026-11-03). pm2 를 Claude Code · Codex 세션에서 띄우면 그 세션의
// 변수가 데몬과 봇에 남고(cluster 모드라 데몬 환경을 물려받는다), 봇이 띄우는 파이썬 · claude · codex · agy 가
// 그것을 물려받아 사람이 보는 세션의 자식으로 잡힌다. 자식을 띄우는 곳이 스무 곳 가까이라 여기서 한 번에 지운다.
const scrubbed = Object.keys(process.env).filter(isSessionEnv);
for (const k of scrubbed) delete process.env[k];

// **봇이 띄운 세션이라는 표시** (2026-10-13). 세션이 이 프로세스의 환경을 물려받으므로
// 여기 한 번 심으면 대화·예약 세션 모두에 실린다. 사용자 설정의 훅이 이 표시를 보고
// 사람이 앉은 터미널에서만 할 일을 건너뛴다 — 세션 끝 동기화가 그랬다. Claude Code 는
// 세션 끝 훅을 1.5초까지 기다리고 봇 대화는 차례마다 세션이 끝나서, 답 뒤처리가 차례마다
// 1.76초(중앙) 늘어져 있었다.
process.env.CLAUDE_BOT_SESSION = '1';

async function start() {
  try {
    // Validate configuration
    validateConfig();

    const versionInfo = getVersionInfo();
    const versionTag = versionInfo.gitHash
      ? `v${versionInfo.version} (${versionInfo.gitHash}, ${versionInfo.gitDate})`
      : `v${versionInfo.version}`;

    logger.info(`Starting Claude Code Slack bot ${versionTag}`, {
      debug: config.debug,
      useBedrock: config.claude.useBedrock,
      useVertex: config.claude.useVertex,
    });
    if (scrubbed.length) logger.info(`세션 환경 변수 ${scrubbed.length}개를 지웠습니다(이름은 child-env 의 목록)`);

    // 반복 타이머 상태 — PC 점검기가 이 파일로 멈춤 · 놓침 · 연속 실패를 본다(2026-11-03). **운영 진입점만 켠다** —
    // 검사가 공통 장치를 불러도 실제 파일에 안 쓰게. 저장소 밖(사용자 상태 폴더)이라 공개 저장소에 안 섞인다.
    const timersFile = process.env.BOT_TIMERS_FILE || path.join(os.homedir(), '.claude', 'state', 'bot-timers.json');
    setStatusFile(timersFile);
    // 주간 판단 결과도 같은 폴더에 — 점검기가 창이 닫힌 뒤 그 주에 성공이 있는지 본다(2026-11-11).
    setWeeklyDir(path.dirname(timersFile));

    // 봇이 한 일을 로컬에 남긴다. **슬랙에 붙기 전에** 길목을 감싸야 첫 말부터 잡힌다.
    installActivityLog();
    // 개인 글 문 — **활동 기록 다음에** 걸어야 가장 바깥이 된다(막힌 글은 활동 기록에도 안 남게).
    // 실장 2026-09-30 「DM 이나 콩에게 전달한 말이 타인이나 채널에 공유되면 절대 안 됨」.
    if (config.chat.turnScript) {
      const bots = path.join(path.dirname(config.chat.turnScript), 'bots');
      installPrivacyGuard({
        ownerUserId: config.letter.managerUserId,
        botsDir: bots,
        registryPath: path.join(bots, '_shared', 'data', 'private-registry.jsonl'),
        keyPath: path.join(bots, '_shared', 'data', 'private-registry.key'),
        // 세나 기억 — 남이 실장에게 쓴 메신저와 슬랙 DM 글(work-assistant `bin/sena_private_guard.py`, 2026-12-11)
        extraFiles: [path.join(process.env.LOCALAPPDATA || path.join(os.homedir(), 'AppData', 'Local'),
          'sena-private', 'guard', 'texts.jsonl')],
      });
    }
    // 보낸 코드 자리 — 개인 글 문보다도 바깥에서 동기로 잰다(세나 알림 문 1단계, 2026-11-11). 막지도 바꾸지도 않는다.
    installCallerProbe();

    // Initialize Slack app
    const app = new App({
      token: config.slack.botToken,
      signingSecret: config.slack.signingSecret,
      socketMode: true,
      appToken: config.slack.appToken,
    });
    tagApp(app, 'assistant');
    tagToken(config.slack.botToken, 'assistant');

    // Initialize MCP manager
    const mcpManager = new McpManager();
    const mcpConfig = mcpManager.loadConfiguration();

    // Optionally start the local HTTP server (127.0.0.1) — 업무 칸반 · 수동 분석 실행
    let reportServer: ReportServer | undefined;
    if (config.reports.localServer.enabled && config.assistant.configDir) {
      const server = new ReportServer();
      try {
        await server.start(config.reports.localServer.port);
        reportServer = server;
      } catch (error) {
        logger.warn('Failed to start report server, continuing without it', error);
      }
    }

    // Initialize handlers
    const cliHandler = new CliHandler(mcpManager);
    const slackHandler = new SlackHandler(app, cliHandler, mcpManager, reportServer);

    // Setup event handlers
    slackHandler.setupEventHandlers();

    // Start the app
    await app.start();
    logger.info(`⚡️ Claude Code Slack bot ${versionTag} is running!`);
    // 세나 한 시간 각성(자율성 2단계, 2026-11-11) — 깨울 때인지와 보낼 글은 업무 비서 쪽이 정하고, 보내는 것은 이 앱의 클라이언트
    startSenaWake(app.client);
    logger.info('Configuration:', {
      usingBedrock: config.claude.useBedrock,
      usingVertex: config.claude.useVertex,
      usingAnthropicAPI: !config.claude.useBedrock && !config.claude.useVertex,
      debugMode: config.debug,
      baseDirectory: config.baseDirectory || 'not set',
      mcpServers: mcpConfig ? Object.keys(mcpConfig.mcpServers).length : 0,
      mcpServerNames: mcpConfig ? Object.keys(mcpConfig.mcpServers) : [],
    });

    // Fire-and-forget update check (no startup delay)
    checkForUpdates().then((result) => {
      if (result && result.behindBy > 0) {
        logger.warn(`Update available: ${result.behindBy} commit(s) behind origin/main (latest: ${result.latestHash}). Run update.sh or update.bat to update.`);
      } else if (result && result.behindBy === 0) {
        logger.info('Up to date with origin/main.');
      }
    }).catch(() => {
      // Silently ignore update check failures
    });
  } catch (error) {
    logger.error('Failed to start the bot', error);
    process.exit(1);
  }
}

start();