import { browser, tabGroups, localStore, prepare, registerHandlers, recordError, clearError } from './adapters/chrome';
import { Repository } from './storage/repository';
import { Controller } from './services/controller';
// Register listeners synchronously, before waiting for any storage/API request.
let ready: Promise<Controller> | undefined;
function controller(): Promise<Controller> {
  ready ??= prepare().then(epoch => new Controller(new Repository(localStore), browser, epoch, tabGroups)).catch(e => { ready = undefined; throw e; });
  return ready;
}
let timer: ReturnType<typeof setTimeout> | undefined;
const report = () => { void recordError().catch(() => undefined); };
function sync() {
  if (timer) clearTimeout(timer);
  timer = setTimeout(() => { void controller().then(c => c.sync()).then(clearError).catch(report); }, 100);
}
registerHandlers({
  message: input => controller().then(c => c.execute(input)), sync,
  step: delta => { void controller().then(c => c.execute({ type: 'step', delta })).catch(report); },
  grouped: sync,
  removed: (id, closing) => { void controller().then(c => c.removed(id, closing)).then(sync).catch(report); },
  replaced: (a, r) => { void controller().then(c => c.replaced(a, r)).then(sync).catch(report); },
  active: () => { void controller().then(c => c.sync()).catch(report); },
  created: () => { void controller().then(c => c.sync()).catch(report); },
});
sync();
