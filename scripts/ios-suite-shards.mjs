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
export const SUITE_SHARDS = ['fixtures', ...Object.keys(FIXTURE_LEGS), 'pairing', 'journeys'];

/** The xcodebuild selection of one fixture leg. */
export function fixtureSelectors(shard) {
  const ui = name => `NekkoNativeUITests/${name}`;
  if (shard === 'fixtures') return ['LiveRelayTests', ...Object.values(FIXTURE_LEGS).flat()].map(name => `-skip-testing:${ui(name)}`);
  if (!Object.hasOwn(FIXTURE_LEGS, shard)) throw new Error(`Not a fixture leg: ${shard}`);
  return FIXTURE_LEGS[shard].map(name => `-only-testing:${ui(name)}`);
}

export function validateShard(shard) {
  if (!SUITE_SHARDS.includes(shard)) throw new Error(`Unknown Native iOS suite shard: ${shard}`);
  return shard;
}

export const batchState = result => result === 'success' ? 'success' : result === 'cancelled' ? 'error' : 'failure';

const gh = args => execFileSync('gh', args, { encoding: 'utf8' }).trim();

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
  } else {
    throw new Error(`Usage: ios-suite-shards.mjs shard <${SUITE_SHARDS.join('|')}> | select <fixture leg> | report`);
  }
}
