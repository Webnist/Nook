import { browser, tabGroups, localStore, prepare, registerHandlers, recordError, clearError } from './adapters/chrome';
import { Repository } from './storage/repository';
import { Controller } from './services/controller';
import { createSyncScheduler } from './services/scheduler';
// Register listeners synchronously, before waiting for any storage/API request.
let ready: Promise<Controller> | undefined;
function controller(): Promise<Controller> {
  ready ??= prepare().then(epoch => new Controller(new Repository(localStore), browser, epoch, tabGroups)).catch(e => { ready = undefined; throw e; });
  return ready;
}
const report = () => { void recordError().catch(() => undefined); };
// One scheduler for every browser event: a tab switch used to run an immediate sync and a delayed one.
const schedule = createSyncScheduler(async () => { await (await controller()).sync(); await clearError(); }, report);
const sync = () => schedule(100);
/** Activation and new tabs should reflect quickly (Space follow, grouping); still coalesced with the rest. */
const soon = () => schedule(0);
registerHandlers({
  message: input => controller().then(c => c.execute(input)), sync,
  step: delta => { void controller().then(c => c.execute({ type: 'step', delta })).catch(report); },
  grouped: sync,
  removed: (id, closing) => { void controller().then(c => c.removed(id, closing)).then(sync).catch(report); },
  replaced: (a, r) => { void controller().then(c => c.replaced(a, r)).then(sync).catch(report); },
  active: soon,
  created: soon,
  discardIdle: () => { void controller().then(c => c.discardIdle()).catch(report); },
});
sync();
