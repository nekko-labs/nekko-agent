/**
 * The live editing client (#2751), by its file: the fixtures and perf builds point `@nekko-agent/shared`
 * at the package's index, which leaves a subpath of it nowhere to go. Import it only from code that loads
 * once a shared file is open, because it brings Yjs.
 */
export * from '../../../../packages/shared/src/live-share.js';
