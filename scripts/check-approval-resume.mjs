/** Reproduce the approval action that arrived while a drawer turn was running. */
import './lib/fresh-dist.mjs';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { setImmediate } from 'node:timers/promises';
import { SlackHandler } from '../dist/slack-handler.js';
import { config } from '../dist/config.js';

config.workAssistant.root = '';
const sessionId = '01234567-89ab-4cde-8fab-012345678900';
const sessionKey = 'user-DTEST-direct';
const turnTs = '1796196750.000001';
const stopBeforeSdk = new Error('stop before SDK execution');

async function check(actionId, tool, failNotification = false) {
  let interrupted = false;
  let resumed = false;
  const actions = new Map();
  const handler = Object.assign(Object.create(SlackHandler.prototype), {
    app: {
      message() {}, event() {},
      action(id, body) { actions.set(String(id), body); },
      client: { chat: { postMessage: async () => ({}) } },
    },
    chatHosts: [],
    cancelOrphanedScheduledMessages: async () => {},
    isAllowedUser: () => true,
    getUserLocale: async () => 'en',
    logger: { debug() {}, warn() {}, error(_label, error) { if (error !== stopBeforeSdk) throw error; } },
    cliHandler: {
      getSessionKey: () => sessionKey,
      getSession() { resumed = true; throw stopBeforeSdk; },
    },
    workingDirManager: {
      parseSetCommand: () => null,
      isGetCommand: () => false,
      getWorkingDirectory: () => process.cwd(),
    },
    originalMessages: new Map(),
    channelAlwaysApproveTools: new Map(),
    pendingDenials: new Map([['test-denial', {
      sessionId, channel: 'DTEST', user: 'user', deniedTools: ['Bash'], turnTs, drawerTid: '',
    }]]),
    holdGate: { isHeld: () => false },
    activeProcesses: new Map([[sessionKey, { interrupt() { interrupted = true; } }]]),
    fallbackRuns: new Map(),
  });
  // Register the real actions without scheduling startup or periodic bot work.
  const timers = [globalThis.setTimeout, globalThis.setInterval];
  try {
    globalThis.setTimeout = globalThis.setInterval = () => ({ unref() {} });
    handler.setupEventHandlers();
  } finally {
    [globalThis.setTimeout, globalThis.setInterval] = timers;
  }
  const approval = actions.get(actionId)({
    ack: async () => {},
    respond: async () => { if (failNotification) throw new Error('notification failed'); },
    body: { user: { id: 'user' }, actions: [{ value: JSON.stringify({ denialId: 'test-denial', tool }) }] },
  });
  await setImmediate();
  const waiting = !resumed;
  handler.activeProcesses.delete(sessionKey);
  await approval;
  assert.equal(interrupted, false, 'approval must never interrupt the running drawer turn');
  assert.equal(waiting, true, 'approval must wait until the drawer turn finishes');
  assert.equal(resumed, true, 'approval must resume once the session is available');
  assert.equal(handler.originalMessages.get(sessionKey).ts, turnTs);
}

await check('/^allow_denied_tool_/', 'Bash');
await check('allow_all_denied_tools');
await check('allow_all_denied_tools', undefined, true);
await check('/^allow_denied_tool_/', 'Bash', true);

// The SDK handle can be gone while the previous turn is still finishing its reply.
const seen = [];
let finishDrawerTurn;
const drawerDone = new Promise((resolve) => { finishDrawerTurn = resolve; });
const handler = Object.assign(Object.create(SlackHandler.prototype), {
  cliHandler: { getSessionKey: () => sessionKey },
  pendingDenials: new Map(),
  async runMessage(event) {
    seen.push(event.text);
    if (event.drawer) await drawerDone;
  },
});
const event = { user: 'user', channel: 'DTEST', ts: turnTs };
const say = async () => ({});
const drawerTid = 'a'.repeat(32);
const schedule = globalThis.setTimeout;
try {
  globalThis.setTimeout = () => ({ unref() {} });
  await handler.showPermissionDenialButtons(event.channel, undefined, event.user,
    [{ tool_name: 'Bash', tool_use_id: 'tool-a' }], sessionId, say, 'en', turnTs, drawerTid);
} finally {
  globalThis.setTimeout = schedule;
}
const [denial] = handler.pendingDenials.values();
assert.equal(denial.drawerTid, drawerTid);
assert.equal(denial.turnTs, turnTs);
assert.deepEqual(handler.buildAllowedTools(event.channel, 'auto', denial.deniedTools), ['Bash']);
assert.deepEqual(handler.buildAllowedTools(event.channel, 'auto'), []);

const drawer = handler.handleMessage({ ...event, text: 'drawer', drawer: true }, say);
const first = handler.handleMessage({ ...event, text: 'first', approvalResume: { tools: ['Bash'] } }, say);
const second = handler.handleMessage({ ...event, text: 'second', approvalResume: { tools: ['Bash'] } }, say);
await setImmediate();
assert.deepEqual(seen, ['drawer']);
finishDrawerTurn();
await Promise.all([drawer, first, second]);
assert.deepEqual(seen, ['drawer', 'first', 'second']);
assert.equal(handler.messageRuns.size, 0);

const bridge = createRequire(import.meta.url)('../dist/work-assistant.js');
const saved = [];
const posts = [];
const approvalId = 'denial-01234567-89ab-4cde-8fab-012345678900';
const drawerReply = '{"answer":"승인한 작업을 완료했습니다.","blocks":[]}';
let replyText = drawerReply;
const resumeHandler = Object.assign(Object.create(SlackHandler.prototype), {
  app: { client: { chat: { postMessage: async (msg) => { posts.push(msg); return {}; } } } },
  async handleMessage(event, say) {
    assert.equal(event.approvalResume.drawerTid, drawerTid);
    assert.equal(event.drawer, true);
    await say({ text: replyText });
  },
});
const realAppend = bridge.appendDrawerApproval;
try {
  let available = true;
  bridge.appendDrawerApproval = async (...args) => { saved.push(args); return available; };
  await resumeHandler.resumePermissionDenial(approvalId, denial);
  assert.deepEqual(saved, [[drawerTid, approvalId, drawerReply]]);
  assert.deepEqual(posts, [], 'a stored drawer result is not duplicated in Slack');
  available = false;
  await resumeHandler.resumePermissionDenial(approvalId, denial);
  assert.equal(posts[0].text, '승인한 작업을 완료했습니다.');
  replyText = '{"answer":"본문만 있습니다."}';
  await resumeHandler.resumePermissionDenial(approvalId, denial);
  assert.equal(posts[1].text, '본문만 있습니다.');
} finally {
  bridge.appendDrawerApproval = realAppend;
}
console.log('Approval resumes waited for the active turn and its reply, then ran in order.');
