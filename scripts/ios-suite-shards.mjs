// Native iOS's matrix and batch reporter (#2035). A matrix result is success only
// after every leg succeeds; missing, skipped or unknown results must never pass.
import { execFileSync } from 'node:child_process';
import { pathToFileURL } from 'node:url';
import { BATCH_BRANCH, BATCH_CONTEXT } from './ios-batch.mjs';

// The fixture suites, split so each leg ends well inside its 85 minutes on a hosted 3-vCPU Mac, where they
// run serially. About 15 of those minutes are setup, the build and the screenshots, so keep a
// list near 50 minutes. Minutes are for light and dark, the slowest of the December 2026 runs. A class in no
// list, so every new one, runs in `fixtures` with the unit tests. When a leg passes 75 minutes, move a class.
export const FIXTURE_LEGS = {
  'fixtures-flows': [ // 37, of which AutomationMapTests 11
    'AutomationMapTests', 'AutomationOfficeTests', 'AutomationQuestionTests', 'ChatFoldersEvidenceTests', 'CustomizeUITests',
    'StreamingStabilityTests', 'ComposerControlsTests', 'SidePanelTests', 'NewChatManyChatsTests', 'ReusableNewChatEvidenceTests',
    'StarAskUITests',
  ],
  'fixtures-heavy': [ // 50
    'MarkdownTests', 'FirstRunTests', 'AuditTrailTests', 'ThemeLanguageTests', 'PermissionChecklistUITests', 'TurnDetailsTests',
    'IconThemeEvidenceTests', 'ComputerSettingsEvidenceUITests', 'PhoneDirectCloudTests', 'NewChatChoicesTests',
  ],
  'fixtures-chat': [ // 50
    'ComposerConfigurationsEvidenceTests', 'ComposerParityEvidenceTests', 'ChatHeaderFadeEvidenceTests', 'ChatStartEvidenceTests',
    'GlowAndEffortEvidenceTests', 'ChatAnswersEvidenceTests', 'ChatRefreshTests', 'ComposerSuggestionTests', 'ComposerModeLineEvidenceTests',
    'ImageChatEvidenceTests', 'ComposerChipEvidenceTests', 'ContextBreakdownEvidenceTests', 'ComposerEvidenceTests', 'CompactPlanTests',
    'ChatSearchMessagesTests', 'ChatStrategyEvidenceTests', 'ChatStatusTests', 'LiveComposerEvidenceTests', 'KeyboardDismissEvidenceTests',
    'VoiceChatEvidenceTests', 'VoiceTurnEvidenceTests',
  ],
  'fixtures-pages': [ // 42, of which LibraryTests 18
    'LibraryTests', 'PhoneParityTests', 'PhoneParityEvidenceTests', 'PreviewsTests', 'NextUpTests', 'PasskeysEvidenceTests',
    'PendingResponsesUITests', 'NewChatEntryTests', 'PhotoPreviewTests', 'ModelServerTests', 'ModelTabsTests', 'PillTuckTests',
    'OrchestrateEvidenceTests',
  ],
};
/** Every leg, for the nightly run and a branch dispatch. */
export const FULL_SHARDS = ['fixtures', ...Object.keys(FIXTURE_LEGS), 'pairing', 'journeys'];

// Capture-only methods stay callable for local evidence, but no full fixture leg runs them (#5844).
// Keep these at method level so functional tests in the same classes still run.
const CAPTURE_ONLY = [
  'AccountMenuEvidenceUITests/testSignedOutMenuEvidence',
  'ArtifactCardsEvidenceTests/testArtifactReplyEvidence',
  'ChatStartEvidenceTests/testTheNewestTextRestsPastTheMiddle',
  'ComposerChipEvidenceTests/testChipEvidence',
  'ComposerModeLineEvidenceTests/testModeLineEvidence',
  'DuskTokensEvidenceTests/testDarkChatStatusEvidence',
  'GlowAndEffortEvidenceTests/testGlowBesideTheBox',
  'GlowAndEffortEvidenceTests/testTheGlowMoves',
  'IconThemeEvidenceTests/testStatusGlyphsEvidence',
  'IconThemeEvidenceTests/testTintAndRowIconsEvidence',
  'PlanLineEvidenceTests/testPlanFoldedOpenedAndWithTheKeyboard',
  'TranscriptPolishEvidenceTests/testSuggestedFollowUpAcceptance',
  'UsageEvidenceUITests/testMonthlyLimit100Evidence',
  'UsageEvidenceUITests/testMonthlyLimit80Evidence',
  'UsageEvidenceUITests/testPopulatedUsageEvidence',
  'VoiceMicEvidenceTests/testVoiceMicEvidence',
];

// What a PR, a batch and a daytime run on main run: the unit tests, one screen test per main flow, and (the pairing
// leg) a real pairing with a computer. Aim for under 30 minutes on two Macs. A test belongs here only when its
// flow breaking would stop people using the app, and only while it passes first time, every time. Other
// functional tests are nightly. To add one, take one out or show it still fits. The numbers are seconds.
export const MUST_PASS = {
  'FirstRunTests/testWelcomeLeadsToPairing': 39, // first open to pairing
  'FirstRunTests/testRefusesALinkWithNoHostKey': 39, // an unsafe pairing link is refused
  'SidePanelTests/testPanelReachesEveryDestination': 40, // every page can be reached
  'NewChatEntryTests/testPencilAndSlimBarOpenNewChat': 45, // New chat opens and keeps the draft
  'NewChatChoicesTests/testConcreteChoicesAndIndependentRecommendations': 28, // choosing the model and effort
  'ReusableNewChatEvidenceTests/testExplicitStartSendsFirstTurnWithSkill': 23, // sending the first message
  'ChatRefreshTests/testALateTranscriptShowsItsEndWithoutScrolling': 18, // opening a chat at its latest message
  'StopReplyTests/testStopEndsTheReplyAndOffersToContinue': 25, // stopping a reply
  'ChatAnswersEvidenceTests/testStoppedReply': 39, // carrying on after a stop
  'ChatAnswersEvidenceTests/testEditAStoppedMessage': 67, // editing a message
  'PendingResponsesUITests/testPendingApprovalEvidence': 49, // an approval given offline is sent once
  'SecurityEvidenceTests/testAlwaysAllowAndYoloWarningEvidence': 30, // No restrictions warns first
  'PhoneDirectCloudTests/testDirectTextChatWithoutComputer': 30, // a chat with no computer
  'PhoneParityTests/testTalkRunsInTheMessageBoxUntilEnd': 41, // talking
  'LibraryTests/testASharedLinkWithAChangedByteIsRefused': 17, // a tampered shared file is refused
};
export const PR_SHARDS = ['must-pass', 'pairing'];
export const SUITE_SHARDS = [...FULL_SHARDS, 'must-pass'];

/** The xcodebuild selection of one fixture leg. */
export function fixtureSelectors(shard) {
  const ui = name => `NekkoNativeUITests/${name}`;
  const skip = name => `-skip-testing:${ui(name)}`;
  const only = name => `-only-testing:${ui(name)}`;
  const inClasses = (name, classes) => classes.includes(name.split('/')[0]);
  if (shard === 'must-pass') return ['-only-testing:NekkoNativeTests', ...Object.keys(MUST_PASS).map(only)];
  if (shard === 'fixtures') {
    const assigned = Object.values(FIXTURE_LEGS).flat();
    return ['LiveRelayTests', ...assigned, ...CAPTURE_ONLY.filter(name => !inClasses(name, assigned))].map(skip);
  }
  if (!Object.hasOwn(FIXTURE_LEGS, shard)) throw new Error(`Not a fixture leg: ${shard}`);
  const classes = FIXTURE_LEGS[shard];
  return [...classes.map(only), ...CAPTURE_ONLY.filter(name => inClasses(name, classes)).map(skip)];
}

export function validateShard(shard) {
  if (!SUITE_SHARDS.includes(shard)) throw new Error(`Unknown Native iOS suite shard: ${shard}`);
  return shard;
}

export const batchState = result => result === 'success' ? 'success' : result === 'cancelled' ? 'error' : 'failure';

const gh = args => execFileSync('gh', args, { encoding: 'utf8', maxBuffer: 256 * 1024 * 1024 }).trim();

/** The UI and app tests that never passed in a job's log, retries included. */
export function failedTests(log) {
  const seen = new Map();
  for (const [, suite, name, verdict] of log.matchAll(/Test Case '-\[\w+\.(\w+) (\w+)\]' (passed|failed)/g)) {
    const test = `${suite}/${name}`;
    seen.set(test, seen.get(test) === 'passed' ? 'passed' : verdict);
  }
  return [...seen].filter(([, verdict]) => verdict === 'failed').map(([test]) => test).sort();
}

/** A finished job's log, or '' when it can't be read. Newer versions of gh print nothing for it without the flag, and older ones refuse the flag. */
function jobLog(repository, id, request) {
  const path = `repos/${repository}/actions/jobs/${id}/logs`;
  for (const args of [['api', '--allow-escape-sequences', path], ['api', path]]) {
    try { const log = request(args); if (log) return log; } catch { /* the other form */ }
  }
  return '';
}

export const NIGHTLY_LABEL = 'ios-nightly';
const NIGHTLY_TITLE = 'The iPhone tests are failing on main';

/** What counts as an iOS change on main: the same paths as the workflow's pull_request trigger. */
export const IOS_PATHS = [
  'apps/ios/', 'vendor/mermaid/', 'apps/relay-server/src/', 'crates/nekko-remote/', 'crates/nekkod/src/remote.rs',
  'packages/shared/src/phone-access.ts', 'packages/shared/src/pairing-link.ts', '.github/workflows/ios-native.yml',
];

/**
 * Whether a scheduled run has anything to test: `base` is the commit the last finished scheduled
 * run tested. The nightly run always does, and so does a re-run: someone wants that one tested again.
 */
export function dueOnMain({ repository, sha, nightly, attempt = 1 }, request = gh) {
  const runs = JSON.parse(request(['api', `repos/${repository}/actions/workflows/ios-native.yml/runs?branch=main&event=schedule&status=completed&per_page=50`])).workflow_runs;
  // A run that broke before its tests started tested nothing. A nightly compares with the last nightly: a daytime run never ran most of its tests.
  const tested = run => {
    if (!['success', 'failure'].includes(run.conclusion)) return false;
    if (!nightly && run.conclusion === 'success') return true;
    const { jobs } = JSON.parse(request(['api', `repos/${repository}/actions/runs/${run.id}/jobs?per_page=100`]));
    const legs = jobs.filter(j => j.name.startsWith('protocol-and-build ('));
    const ran = leg => leg.steps.some(s => s.name.startsWith('Simulator tests') && ['success', 'failure'].includes(s.conclusion));
    return nightly ? legs.some(leg => leg.name.includes('(fixtures)')) && legs.some(ran) : legs.length > 0 && legs.every(ran);
  };
  const base = runs.find(tested)?.head_sha ?? '';
  if (nightly || attempt > 1 || !base) return { skip: false, base };
  const files = JSON.parse(request(['api', `repos/${repository}/compare/${base}...${sha}`])).files ?? [];
  // GitHub lists at most 300 files, so a full list may be missing some.
  const changed = files.length >= 300 || files.some(f => IOS_PATHS.some(p => f.filename.startsWith(p) || f.previous_filename?.startsWith(p)));
  return { skip: !changed, base };
}

/** A red run on main opens one issue, or comments on the one already open, naming the tests that failed. */
export function reportNightly({ result, repository, sha, url, runId, base }, request = gh) {
  if (result === 'success') return { reported: false };
  const { jobs } = JSON.parse(request(['api', `repos/${repository}/actions/runs/${runId}/jobs?per_page=100`]));
  const legs = jobs.filter(j => j.name.startsWith('protocol-and-build') && j.conclusion !== 'success').map(j => {
    const leg = j.name.match(/\((.+)\)/)?.[1] ?? j.name;
    const log = jobLog(repository, j.id, request);
    const tests = failedTests(log);
    const what = !log ? 'its log could not be read' : tests.length ? tests.map(t => `\`${t}\``).join(', ') : 'no test failed: see the log';
    return `- **${leg}** (${j.conclusion}): ${what}`;
  });
  const body = [`The iPhone run on main did not pass on ${sha}: ${url}`,
    ...(base ? [`What landed since the run before it: https://github.com/${repository}/compare/${base}...${sha}`] : []), '', ...(legs.length ? legs : ['No leg reported a result.'])].join('\n');
  const open = request(['issue', 'list', '-R', repository, '--label', NIGHTLY_LABEL, '--state', 'open', '--limit', '1', '--json', 'number', '-q', '.[0].number // empty']);
  if (open) {
    request(['issue', 'comment', open, '-R', repository, '--body', body]);
    return { reported: true, issue: open };
  }
  request(['label', 'create', NIGHTLY_LABEL, '-R', repository, '--force', '--description', 'An iPhone test run on main failed']);
  request(['issue', 'create', '-R', repository, '--label', NIGHTLY_LABEL, '--title', NIGHTLY_TITLE,
    '--body', `${body}\n\nPRs run only the must-pass tests, so this is where the rest show up. Close this issue once a nightly run is green.`]);
  return { reported: true, issue: null };
}

/** Only the aggregate job calls this, never an individual matrix leg. */
export function reportBatch({ result, batch, repository, sha, url }, request = gh) {
  const prs = JSON.parse(batch);
  // Validate the entire batch before posting anything, not partway through it.
  if (!Array.isArray(prs) || !prs.length || prs.some(pr => !Number.isSafeInteger(pr?.number) || pr.number < 1 || !/^[0-9a-f]{40}$/.test(pr.sha))) {
    throw new Error('Invalid Native iOS batch');
  }
  const state = batchState(result);
  // A newer compose already gave these heads their status. Preserve that status.
  const moved = state !== 'success' && request(['api', `repos/${repository}/git/ref/heads/${BATCH_BRANCH}`, '--jq', '.object.sha']) !== sha;
  if (moved && state === 'error') return { state, reported: 0, superseded: true };
  const numbers = prs.map(pr => `#${pr.number}`).join(', ');
  let reported = 0;
  for (const pr of prs) {
    // An older run (a re-run) must not turn a newer batch's green into red.
    if (moved) {
      const [newest, newestUrl] = request(['api', `repos/${repository}/commits/${pr.sha}/statuses`, '--jq',
        `[.[] | select(.context == "${BATCH_CONTEXT}")][0] | "\\(.state) \\(.target_url)"`]).split(' ');
      if (newest === 'success' && newestUrl !== url) continue;
    }
    reported++;
    request(['api', '-X', 'POST', `repos/${repository}/statuses/${pr.sha}`,
      '-f', `state=${state}`, '-f', `context=${BATCH_CONTEXT}`, '-f', `target_url=${url}`,
      '-f', `description=Native iOS ${state === 'error' ? 'cancelled or timed out' : state} on the batch ${numbers}`]);
  }
  return { state, reported, superseded: moved && !reported };
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  const [command, ...args] = process.argv.slice(2);
  if (command === 'shard' && args.length === 1) {
    console.log(validateShard(args[0]));
  } else if (command === 'select' && args.length === 1) {
    console.log(fixtureSelectors(args[0]).join(' '));
  } else if (command === 'report' && !args.length) {
    const { RESULT: result, BATCH: batch, GITHUB_REPOSITORY: repository, GITHUB_SHA: sha, URL: url } = process.env;
    const outcome = reportBatch({ result, batch, repository, sha, url });
    console.log(JSON.stringify(outcome));
    if (outcome.state !== 'success' && !outcome.superseded) process.exitCode = 1;
  } else if (command === 'due' && !args.length) {
    const { GITHUB_REPOSITORY: repository, GITHUB_SHA: sha, GITHUB_RUN_ATTEMPT: attempt, NIGHTLY } = process.env;
    const { skip, base } = dueOnMain({ repository, sha, nightly: NIGHTLY === 'true', attempt: Number(attempt) });
    console.log(`skip=${skip}\nbase=${base}`);
  } else if (command === 'nightly' && !args.length) {
    const { BASE: base, RESULT: result, GITHUB_REPOSITORY: repository, GITHUB_SHA: sha, URL: url, GITHUB_RUN_ID: runId } = process.env;
    console.log(JSON.stringify(reportNightly({ result, repository, sha, url, runId, base })));
  } else {
    throw new Error(`Usage: ios-suite-shards.mjs shard <${SUITE_SHARDS.join('|')}> | select <fixture leg> | report | due | nightly`);
  }
}
